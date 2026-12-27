# Current-to-future-state gap analysis

## Executive summary

**Target-state assumption: complete Odoo retirement.** This assessment covers lead capture through the quotation handoff. Salesforce would own CRM and customer identity, make conversion one-way and simplify assignment by dropping capacity weighting, merge and conversion effects. Sellers would quote in Salesforce; only eligible committed Orders would go to replacement finance. Named successors would own fulfilment, projects and required channel functions; unused functions would be formally retired. No final capability, data ownership, workflow or integration would depend on Odoo. Optional coexistence ends by [GATE-05](target-state-architecture.md#gate-05).

The [CSV assessment](current-to-future-state-gap-analysis.csv) traces 730 legacy rules across 843 decisions. Disposition: 12 Keep, 202 Change, 75 Retire, 554 Pending review. Delivery fit: 36 Standard, 226 Configure, 8 Custom, 0 Product, 0 Retain/Integrate, 573 Pending review. Status: 226 Proposed, 617 Pending. 463 rows identify shutdown work. The evidence describes shipped behavior and documented products, not customer deployment, entitlements or approvals.

## Material differences and business impacts

A gap is material unless it is both Keep and Standard. The final-state consequences below are separate from the effects of any coexistence wave.

| Decision | Consequence and alternative |
| --- | --- |
| Conversion and minimum data ([GAP-CONV-02](#gap-conv-02), [GAP-LEAD-072](#gap-lead-072)) | Salesforce conversion would be one-way, with explicit Account and Contact checks. Attachment to an existing Opportunity remains a separate decision ([GAP-PLAT-12](#gap-plat-12)). Lead triage may accept `Not provided` for missing last name or prospect Company, not Selling company; conversion requires real values. Opportunities need name, stage and close date. |
| Ownership and assignment ([GAP-LEAD-020](#gap-lead-020), [GAP-ASGN-09](#gap-asgn-09), [GAP-ASGN-10](#gap-asgn-10), [GAP-ASGN-36](#gap-asgn-36)) | Leads could queue; Opportunities need user owners. Queue assignment and round robin would neither merge nor convert records and would not weight by capacity. Custom weighting costs more; legacy scheduling ships off. |
| Opportunity merge and Lost ([GAP-DUPE-03](#gap-dupe-03), [GAP-DUPE-15](#gap-dupe-15), [GAP-OUTC-07](#gap-outc-07)) | Sellers would close and link duplicate deals rather than merge them. Closed Lost would stay visible with a reason rather than archive; Leads would be Disqualified. |
| Company isolation ([GAP-VIS-002](#gap-vis-002), [GAP-PLAT-04](#gap-plat-04)) | A Selling company field does not prevent additive grants. Prove access controls or record explicit residual-risk acceptance per path; without that, separate orgs duplicate setup and reporting. |
| Customer interface ([GAP-CUST-02](#gap-cust-02), [GAP-QUOTE-13](#gap-quote-13), [GAP-PLAT-18](#gap-plat-18)) | Salesforce would own Accounts and Contacts; sellers confirm the buyer, not merely view a suggestion ([GAP-QUOTE-20](#gap-quote-20)). Only coexistence would copy identity to Odoo ([GAP-CUST-75](#gap-cust-75)). Under [DEC-17](target-state-architecture.md#dec-17), the replacement finance system would own billing profiles, tax and settlement. [INT-37](target-integration-architecture.md#int-37) would send eligible committed Order lines and billing references, not Draft Orders; missing billing data or rejection holds only the handoff for reconciliation by Order ID. |
| Quotation status and timing ([GAP-QUOTE-01](#gap-quote-01), [GAP-PLAT-10](#gap-plat-10)) | [DEC-04](target-state-architecture.md#dec-04) proposes Salesforce Quotes, Orders, Products and Price Books. Sales would maintain prices by company and currency and approve exceptions before acceptance. Sellers would see committed commercial status directly; drafts leave deal stage and outcome unchanged. Finance status would return via [INT-38](target-integration-architecture.md#int-38) if selected; otherwise authorized users would look it up in finance ([GAP-PLAT-56](#gap-plat-56)). Odoo status polling and recovery lag apply only in coexistence ([GAP-QUOTE-29](#gap-quote-29)). |
| Expected amount ([GAP-QUOTE-05](#gap-quote-05), [GAP-PLAT-17](#gap-plat-17)) | New-deal conversion would seed `Amount` and **Business expected amount**; attachment preserves both. Each confirmation path needs [DEC-13](target-state-architecture.md#dec-13) policy approval and [DEC-14 readership clearance](target-integration-architecture.md#confirmation-amount-readership). Final confirmation would raise only the business value once for a higher untaxed same-company/currency total. During coexistence, [INT-17](target-integration-architecture.md#amount-at-application) would compare each immutable snapshot once against each field’s own then-current value, raising only if higher; intervening seller edits can change either result. Raising standard `Amount` also requires separate approval and proof of editability without products or Quote sync ([GAP-QUOTE-28](#gap-quote-28)). Neither path writes `ExpectedRevenue`, which weights `Amount`; [INP-12](target-state-architecture.md#inp-12) would decide whether to add [Weighted business expected amount](#gap-score-04). |
| Project and order links ([GAP-QUOTE-03](#gap-quote-03), [GAP-QUOTE-06](#gap-quote-06), [GAP-QUOTE-07](#gap-quote-07), [GAP-QUOTE-17](#gap-quote-17), [GAP-PLAT-19](#gap-plat-19)) | Salesforce would link Orders; the replacement project system would own projects and rebill associations. Separate options under [DEC-16](target-state-architecture.md#dec-16) and [DEC-18](target-state-architecture.md#dec-18): Project–Opportunity links, automated defaults, automated rebill links, Order–Project links ([GAP-PLAT-105](#gap-plat-105)), project status ([GAP-PLAT-106](#gap-plat-106)) and approved rebill intake ([GAP-PLAT-107](#gap-plat-107)). [INT-39](target-integration-architecture.md#int-39) would be optional; staff could select projects or link rebills manually. None would hold drafting. Odoo project links and defaults would be transitional only. |
| Website ([GAP-PLAT-24](#gap-plat-24), [GAP-PLAT-25](#gap-plat-25)) | The replacement site would own forms, files and visits. Salesforce Web-to-Lead, its website form for creating Leads, cannot carry files; preserve required uploads through an approved intake path. Only permitted known visits would link to CRM. |
| Chat ([GAP-PLAT-26](#gap-plat-26)) | The replacement chat platform would send eligible context to Salesforce; operators would enter other Leads manually. Origin and participant access need separate approval. |
| Events ([GAP-PLAT-27](#gap-plat-27)) | Intake would create one Lead per eligible registration, not per booking or rule. Decide seller [booking](#gap-lead-033) and [buyer correction](#gap-cust-16), and settled-checkout [booking](#gap-plat-118) and [correction](#gap-plat-127), separately. |
| Surveys ([GAP-PLAT-28](#gap-plat-28)) | The replacement survey platform would send qualifying responses for Leads, not Opportunities. |
| Email marketing ([GAP-PLAT-29](#gap-plat-29)) | The replacement email marketing platform would manage consent and delivery; Salesforce would own attribution and CRM counts. If selected, a Recall successor would route replies to the team inbox. |
| Mailbox and replies ([RET-26](target-state-architecture.md#ret-26), [INT-02](target-integration-architecture.md#int-02), [INT-03](target-integration-architecture.md#int-03)) | Enterprise mail would route inboxes and thread authorized replies in Salesforce. Mailbox search, contact matching and Lead/file actions depend on add-in entitlement and approval. |
| SMS ([GAP-PLAT-30](#gap-plat-30), [INT-23](target-integration-architecture.md#int-23)) | Marketing SMS would enforce opt-outs and reconcile receipts; decide [single](#gap-act-09) and [bulk](#gap-act-87) CRM texting and [site-only SMS](#gap-act-88) separately. |
| Channel exits | Legacy CRM bridges would stop. Prove non-use and record data disposition before retiring any unused operation ([R5](target-state-architecture.md#r5)). Odoo polling lag or missed transitions apply only during coexistence. |
| Reporting and legacy write-backs ([GAP-ACT-11](#gap-act-11), [GAP-ACT-76](#gap-act-76), [GAP-ACT-95](#gap-act-95), [GAP-ACT-80](#gap-act-80)) | Salesforce would own CRM counts and reader-managed subscriptions. Digest measures ([GAP-LEAD-095](#gap-lead-095)) and [seller-goal measures and targets](high-level-design.md#reporting-policy) await [INP-12](target-state-architecture.md#inp-12); subscriptions do not carry them over. Campaign variant comparison (A/B testing) would no longer use CRM counts to pick winners; other criteria or manual selection remain candidates. Visitor fallback, chat backlink and Contacts count/drill-down would end separately ([GAP-CUST-47](#gap-cust-47), [GAP-ACT-16](#gap-act-16), [GAP-CUST-70](#gap-cust-70)). |

## Decisions needed before implementation

[GATE-01 to GATE-04](target-state-architecture.md#outstanding-inputs-approvals-and-gates) hold only named work. Separately, [GATE-05](target-state-architecture.md#gate-05) authorizes shutdown when every [dependency](target-state-architecture.md#dependency-register) is ready and every [blocker](target-state-architecture.md#blocker-register) cleared. Per tenant, accept each required successor and approve each retirement and its data disposition. Record removal, supplier closure and eligible copy destruction afterward ([R10](target-state-architecture.md#r10)). Use the [shutdown worklist](#shutdown-worklist) for all flagged decisions.

| Approver | Implementation holds by scope | [GATE-05](target-state-architecture.md#gate-05) closure |
| --- | --- | --- |
| Enterprise Architect | Org, edition and capacity ([DEC-01](target-state-architecture.md#dec-01), [DEC-02](target-state-architecture.md#dec-02), [GAP-PLAT-04](#gap-plat-04)); affected reference mappings ([DEC-20](target-state-architecture.md#dec-20), [GAP-PLAT-31](#gap-plat-31)); coexistence investment only if needed ([DEC-22](target-state-architecture.md#dec-22)). | Assign an owner and disposition per app ([DEC-23](target-state-architecture.md#dec-23), [GAP-PLAT-55](#gap-plat-55)); approve direct or phased exit ([GAP-PLAT-57](#gap-plat-57)); record final sign-off with owners. Estate inventory and exit sequencing do not hold core CRM. |
| Security and Access Owner | Company isolation and scoped actor, service, commercial, calendar and chat-origin access ([DEC-10](target-state-architecture.md#dec-10), [DEC-14](target-state-architecture.md#dec-14), [GAP-PLAT-01](#gap-plat-01)). | Prove revocation, privacy and archive access controls ([DEC-21](target-state-architecture.md#dec-21), [GAP-PLAT-38](#gap-plat-38), [GAP-PLAT-45](#gap-plat-45)). |
| Sales Operations Manager | Lifecycle and conversion ([DEC-03](target-state-architecture.md#dec-03), [GAP-CONV-02](#gap-conv-02)); assignment ([DEC-07](target-state-architecture.md#dec-07)); scoring ([DEC-08](target-state-architecture.md#dec-08)); affected partner operations ([DEC-11](target-state-architecture.md#dec-11), [GAP-PLAT-34](#gap-plat-34)), intake, add-in, files ([GAP-LEAD-128](#gap-lead-128)), CRM SMS and reports only as needed. | Accept CRM replacement and close legacy schedules and signed actions ([DEC-27](target-state-architecture.md#dec-27), [GAP-OUTC-09](#gap-outc-09)). |
| Customer Data Steward | Identity, buyer confirmation, enrichment and duplicate/conversion matching ([DEC-05](target-state-architecture.md#dec-05), [DEC-09](target-state-architecture.md#dec-09), [GAP-QUOTE-20](#gap-quote-20)). | Reconcile identities and billing keys; close Contacts counts ([GAP-CUST-70](#gap-cust-70)). |
| Sales Order Process Owner | Quote, pricing and Order fit, including Closed Won eligibility ([DEC-04](target-state-architecture.md#dec-04), [GAP-PLAT-16](#gap-plat-16), [GAP-QUOTE-18](#gap-quote-18)); separate amount and order/project options ([DEC-13](target-state-architecture.md#dec-13), [DEC-16](target-state-architecture.md#dec-16), [GAP-PLAT-17](#gap-plat-17)). | Reconcile open Quotes and Orders; close any temporary draft commands ([GAP-QUOTE-27](#gap-quote-27)). |
| Finance Process Owner | Quote-time tax policy ([GAP-PLAT-122](#gap-plat-122)); billing, settlement, ledger, eligible Order release and status ([DEC-17](target-state-architecture.md#dec-17), [GAP-PLAT-18](#gap-plat-18), [GAP-PLAT-56](#gap-plat-56)); co-approve required rate publication ([DEC-20](target-state-architecture.md#dec-20)). | Reconcile open invoices, balances and holds; prove independent history ([GAP-PLAT-61](#gap-plat-61)). |
| Project Delivery Owner | Project-system adoption ([GAP-PLAT-19](#gap-plat-19)) and eligible rebill inputs ([GAP-PLAT-107](#gap-plat-107)) under [DEC-18](target-state-architecture.md#dec-18). Sales Order Process Owner approves quotation-link policy. | Accept transferred open work and rebill evidence. |
| Integration Owner | Affected exchange transport, replay, identities, retries and inboxes ([DEC-06](target-state-architecture.md#dec-06), [DEC-15](target-state-architecture.md#dec-15)); bridge contracts only if needed ([GAP-PLAT-07](#gap-plat-07)). | Reconcile callers and queues; prove endpoints and jobs stop ([DEC-26](target-state-architecture.md#dec-26), [GAP-PLAT-39](#gap-plat-39), [GAP-PLAT-60](#gap-plat-60)). |
| Marketing Operations Manager | Website/directories ([DEC-19](target-state-architecture.md#dec-19), [GAP-PLAT-24](#gap-plat-24), [GAP-PLAT-35](#gap-plat-35)); chat, event, survey, marketing email/SMS and provider paths separately ([DEC-12](target-state-architecture.md#dec-12), [GAP-PLAT-43](#gap-plat-43)). | Verify redirects, consent and record disposition; sign off unused channels. |
| Enterprise Architect with fulfilment and procurement process owners | Only affected fulfilment or purchasing operations ([DEC-24](target-state-architecture.md#dec-24)). | Accept inventory/delivery and vendor commitments or evidenced retirement. |
| Sales Order Process Owner with retail/eCommerce process owner | Only affected storefront, loyalty and retail point of sale (POS) operations ([DEC-25](target-state-architecture.md#dec-25)). | Accept checkout, tender and retail disposition. |
| Enterprise Architect with HR, expense, recruiting and facilities process owners | Only affected workforce and facilities operations ([DEC-28](target-state-architecture.md#dec-28)). | Sign off each deployed function’s replacement or retirement. |
| Enterprise Architect with learning process and workplace service owners | Only affected learning and workplace operations ([DEC-29](target-state-architecture.md#dec-29)). | Sign off training history, personal work and collaboration disposition. |

**Open but nonblocking for core CRM.** Existing-Opportunity attachment holds only that conversion branch. Optional conversion history, [kiosk routing (GAP-ASGN-33)](#gap-asgn-33) and quote buyer suggestions do not hold core paths. For kiosk shutdown under [RET-36](target-state-architecture.md#ret-36), [DEC-25](target-state-architecture.md#dec-25) and [BLK-04](target-state-architecture.md#blk-04), prove the required same-company team route from replacement commerce or document non-use and approve retirement. The [input register](target-state-architecture.md#input-register) and [interface decisions](target-integration-architecture.md#pending-interface-decisions) detail separate inputs and approvals. No product is selected.

## Assessment by capability

Full assessments and rule/design traces are in the appendix. Filter the CSV by capability or `decision_owner` (the row owner); use `dependency_or_risk` for implementation scope and decommissioning blockers. Find approvers in that field and in the linked [decision register](target-state-architecture.md#key-decisions).

| Capability | Active rules | Gap rows | Direct fits | Appendix detail |
| --- | --- | --- | --- | --- |
| Lead and opportunity creation | 121 | 129 | 0 | [Assessment](#assessment-lead); [trace](#trace-lead) |
| Stage transitions | 21 | 22 | 1 | [Assessment](#assessment-stage); [trace](#trace-stage) |
| Won and lost outcomes | 25 | 21 | 0 | [Assessment](#assessment-outc); [trace](#trace-outc) |
| Assignment and reassignment | 80 | 66 | 0 | [Assessment](#assessment-asgn); [trace](#trace-asgn) |
| Scoring and probability | 45 | 45 | 1 | [Assessment](#assessment-score); [trace](#trace-score) |
| Duplicate detection and merge | 41 | 40 | 1 | [Assessment](#assessment-dupe); [trace](#trace-dupe) |
| Conversion | 25 | 24 | 0 | [Assessment](#assessment-conv); [trace](#trace-conv) |
| Customer linkage | 74 | 77 | 0 | [Assessment](#assessment-cust); [trace](#trace-cust) |
| Record visibility | 184 | 188 | 0 | [Assessment](#assessment-vis); [trace](#trace-vis) |
| Quotation handoff | 23 | 35 | 0 | [Assessment](#assessment-quote); [trace](#trace-quote) |
| Mail, activities and meetings | 91 | 94 | 1 | [Assessment](#assessment-act); [trace](#trace-act) |
| Platform and uncataloged | 0 | 102 | 0 | [Assessment](#assessment-plat); [trace](#trace-plat) |

## Evidence appendix

The appendix pairs the full assessment with design references and catalog evidence, explains the counts and assumptions, and points to open decisions and the companion CSV.

### Scoped approval routing

Evidence suppliers do not approve decisions. [GATE-01 to GATE-04](target-state-architecture.md#outstanding-inputs-approvals-and-gates) hold only the named work; Odoo coexistence, if selected, is temporary. [GATE-05](target-state-architecture.md#gate-05) separately authorizes shutdown only after every RET dependency meets its readiness criteria and every BLK blocker is cleared.

| Decision and status | Who approves what | Scope of hold |
| --- | --- | --- |
| [DEC-04](target-state-architecture.md#dec-04) — Proposed | **Sales Order Process Owner:** seller-led quotation, pricing and Order process fit. **Enterprise Architect:** edition and product fit. | [GATE-03](target-state-architecture.md#gate-03): affected quotation and Order work only. |
| [DEC-13](target-state-architecture.md#dec-13) — Proposed | **Sales Operations Manager:** conversion and forecast basis. **Sales Order Process Owner:** confirmation amount policy, with separate approval for the optional transitional write to standard `Amount`. **Security and Access Owner:** derived-data access under [DEC-14](target-state-architecture.md#dec-14). | [GATE-02](target-state-architecture.md#gate-02): affected new-deal amount seeding and forecast work. [GATE-03](target-state-architecture.md#gate-03): confirmation amount effects, with the transitional standard `Amount` write held separately. |
| [DEC-14](target-state-architecture.md#dec-14) — Proposed | **Security and Access Owner:** scoped commercial and service access, and confirmation readership. For both confirmation paths, prove that readers without source Order access cannot see or infer exact totals, or sign a written, purpose-limited disclosure exception covering the current company, Orders, audience and outputs. The exception does not grant source Order access. | Affected Quote, Order and catalog access and both confirmation amount paths; transitional grants only for selected operations. |
| [Original checkout settlement proof](#gap-plat-117) — Pending | **Finance Process Owner:** approve the original match and evidence path under [DEC-17](target-state-architecture.md#dec-17), independently of [seller display](#gap-plat-56) and [billing correction](#gap-plat-104). **Sales Order Process Owner and retail/eCommerce process owner:** approve the separate [checkout and dispatch policy](#gap-plat-22). | Hold affected checkout reconciliation or release without verified proof, not seller status. For [GATE-05](target-state-architecture.md#gate-05), reconcile original tender, amounts and scoped checkout and Order keys and prove the chosen evidence route without Odoo. |
| Settled storefront [booking](#gap-plat-118) and [correction](#gap-plat-127) — separately Pending | **Marketing Operations Manager:** choose native/automated, controlled manual or retirement for each under [DEC-12](target-state-architecture.md#dec-12). **Sales Order Process Owner and retail/eCommerce process owner:** approve source and dispatcher under [DEC-25](target-state-architecture.md#dec-25). **Finance Process Owner:** approve original proof under [DEC-17](target-state-architecture.md#dec-17), not registration writes. **Customer Data Steward:** approve [buyer linkage](#gap-cust-77) separately from the exchange. | [GATE-04](target-state-architecture.md#gate-04): hold only the affected operation. [GATE-05](target-state-architecture.md#gate-05): reconcile checkout, booking, line and registration keys and close each legacy route or record evidenced retirement under [RET-09](target-state-architecture.md#ret-09) and [RET-14](target-state-architecture.md#ret-14). |
| [DEC-21](target-state-architecture.md#dec-21) — Pending | **Security and Access Owner:** cross-system data disposition, erasure and portability. **Legal and Records Management:** lawful exceptions, including retention and legal holds. **Finance Process Owner:** financial records. | Implementation: affected data loads and privacy handling for the affected stores and processors. Shutdown: prove copy disposition, archive controls and legal holds. |
| [DEC-26](target-state-architecture.md#dec-26) — Pending | **Enterprise Architect:** shared-service replacement and contractual exit. **Security and Access Owner:** access transfer and revocation. **Integration Owner:** endpoint and job cutover. | Implementation: work that needs the affected services. Shutdown: prove access revocation, stopped legacy routes and jobs, and readiness for contractual exit; record runtime removal and actual contract closure after authorization. |
| [DEC-27](target-state-architecture.md#dec-27) — Pending | **Marketing Operations Manager:** channels. **Customer Data Steward:** enrichment. **Sales Operations Manager:** CRM effects. | Only the affected operation. For shutdown, record sign-off, evidence of non-use or an accepted replacement, and data disposition. |

### Shutdown worklist

Use this index for the 463 decisions whose [CSV](current-to-future-state-gap-analysis.csv) marks `Blocks decommissioning:`. Start with the row owner for the assessment or the authority for the particular sign-off. A gap can appear in several routes; each role decides only its named scope. The CSV records the exact operation, condition and prospective acceptance check. The worklist records no approval or shutdown date.

Planning and delivery holds stay under [GATE-01 to GATE-04](target-state-architecture.md#outstanding-inputs-approvals-and-gates). For [GATE-05](target-state-architecture.md#gate-05), accept each required successor or sign each evidenced retirement and its data disposition by tenant and company. Close every RET and clear every BLK; record owner-signed non-applicability with inventory evidence where a blocker does not apply. The Enterprise Architect records authorization with accountable owners. Authorization is not [R10 completion evidence](target-state-architecture.md#r10): record actual runtime removal, supplier termination or expiry, final settlement and verified destruction of eligible shutdown-dependent copies afterward. Continue to protect and track lawful retained or held copies.

| Find work by | Use this part of the index |
| --- | --- |
| Catalog/CSV owner | [Row-owner index](#shutdown-row-owners): the owner named in `decision_owner`, not a list of co-approvers. |
| Lead approval and evidence clearance | [Decision groups](#shutdown-decisions), [dependency groups](#shutdown-dependencies), [blocker groups](#shutdown-blockers) and [retirement records](#shutdown-retirements): each group links to its architecture authority and scoped assessment rows. |
| Operation-specific approval | [Scoped leads and co-approvers](#shutdown-operations): named approval slices that cross row ownership. |
| Evidence supply | [Input register](target-state-architecture.md#input-register) and [input routing](target-state-architecture.md#input-routing) distinguish evidence from approval. The CRM System Administrator supplies deployed settings, inventories and control totals; process, provider, processor and vendor evidence does not by itself grant approval authority. Roles that supply evidence and also decide a named scope appear as approvers only in that scope. |

<a id="shutdown-row-owners"></a>
#### Row-owner index

Every flagged gap appears once here under its CSV `decision_owner`, including catalog owners whose rows require another role’s decision.

##### Customer Data Steward (60)

- [GAP-CUST-02][], [GAP-CUST-04][], [GAP-CUST-05][], [GAP-CUST-06][], [GAP-CUST-07][], [GAP-CUST-08][], [GAP-CUST-09][], [GAP-CUST-10][], [GAP-CUST-12][], [GAP-CUST-14][], [GAP-CUST-16][], [GAP-CUST-17][]
- [GAP-CUST-26][], [GAP-CUST-27][], [GAP-CUST-29][], [GAP-CUST-31][], [GAP-CUST-35][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-52][]
- [GAP-CUST-53][], [GAP-CUST-54][], [GAP-CUST-55][], [GAP-CUST-56][], [GAP-CUST-57][], [GAP-CUST-58][], [GAP-CUST-59][], [GAP-CUST-60][], [GAP-CUST-61][], [GAP-CUST-62][], [GAP-CUST-63][], [GAP-CUST-64][]
- [GAP-CUST-70][], [GAP-CUST-71][], [GAP-CUST-72][], [GAP-CUST-73][], [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-DUPE-03][], [GAP-DUPE-07][], [GAP-DUPE-08][], [GAP-DUPE-09][], [GAP-DUPE-10][]
- [GAP-DUPE-19][], [GAP-DUPE-25][], [GAP-DUPE-27][], [GAP-DUPE-31][], [GAP-DUPE-32][], [GAP-DUPE-33][], [GAP-DUPE-34][], [GAP-DUPE-35][], [GAP-DUPE-36][], [GAP-DUPE-37][], [GAP-DUPE-38][], [GAP-DUPE-39][]

##### Enterprise Architect (27)

- [GAP-PLAT-11][], [GAP-PLAT-20][], [GAP-PLAT-21][], [GAP-PLAT-31][], [GAP-PLAT-32][], [GAP-PLAT-33][], [GAP-PLAT-36][], [GAP-PLAT-42][], [GAP-PLAT-44][], [GAP-PLAT-46][], [GAP-PLAT-48][], [GAP-PLAT-49][]
- [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-53][], [GAP-PLAT-54][], [GAP-PLAT-55][], [GAP-PLAT-57][], [GAP-PLAT-62][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][]
- [GAP-PLAT-69][], [GAP-PLAT-71][], [GAP-SCORE-44][]

##### Finance Process Owner (14)

- [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-107][], [GAP-PLAT-111][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-116][], [GAP-PLAT-117][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-18][], [GAP-PLAT-56][]
- [GAP-PLAT-61][], [GAP-PLAT-70][]

##### Integration Owner (9)

- [GAP-PLAT-02][], [GAP-PLAT-08][], [GAP-PLAT-100][], [GAP-PLAT-102][], [GAP-PLAT-15][], [GAP-PLAT-37][], [GAP-PLAT-39][], [GAP-PLAT-60][], [GAP-PLAT-75][]

##### Marketing Operations Manager (80)

- [GAP-LEAD-008][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-017][], [GAP-LEAD-018][], [GAP-LEAD-021][], [GAP-LEAD-024][]
- [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][]
- [GAP-LEAD-037][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-040][], [GAP-LEAD-042][], [GAP-LEAD-043][], [GAP-LEAD-044][], [GAP-LEAD-045][], [GAP-LEAD-046][], [GAP-LEAD-047][], [GAP-LEAD-048][], [GAP-LEAD-049][]
- [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][], [GAP-LEAD-058][], [GAP-LEAD-089][], [GAP-LEAD-120][], [GAP-LEAD-121][]
- [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-124][], [GAP-LEAD-125][], [GAP-LEAD-126][], [GAP-LEAD-127][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][]
- [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-PLAT-118][], [GAP-PLAT-24][], [GAP-PLAT-25][], [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][]
- [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-35][], [GAP-PLAT-43][], [GAP-PLAT-52][], [GAP-PLAT-73][], [GAP-PLAT-74][], [GAP-PLAT-127][]

##### Procurement process owner (1)

- [GAP-PLAT-115][]

##### Project Delivery Owner (3)

- [GAP-PLAT-19][], [GAP-PLAT-106][], [GAP-PLAT-112][]

##### Sales Operations Manager (117)

- [GAP-ACT-02][], [GAP-ACT-08][], [GAP-ACT-09][], [GAP-ACT-10][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-21][], [GAP-ACT-28][], [GAP-ACT-42][], [GAP-ACT-49][], [GAP-ACT-50][]
- [GAP-ACT-52][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][], [GAP-ACT-74][], [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-80][], [GAP-ACT-81][]
- [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-89][], [GAP-ACT-95][], [GAP-ACT-96][], [GAP-ACT-97][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-08][], [GAP-ASGN-13][], [GAP-ASGN-14][], [GAP-ASGN-30][]
- [GAP-ASGN-31][], [GAP-ASGN-32][], [GAP-ASGN-33][], [GAP-ASGN-36][], [GAP-ASGN-45][], [GAP-ASGN-47][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-ASGN-51][], [GAP-ASGN-52][], [GAP-ASGN-53][]
- [GAP-ASGN-54][], [GAP-ASGN-55][], [GAP-ASGN-56][], [GAP-ASGN-58][], [GAP-ASGN-59][], [GAP-ASGN-64][], [GAP-ASGN-66][], [GAP-CONV-02][], [GAP-CONV-05][], [GAP-CONV-07][], [GAP-CONV-08][], [GAP-CONV-09][]
- [GAP-CONV-10][], [GAP-CONV-11][], [GAP-CONV-13][], [GAP-CONV-14][], [GAP-CONV-24][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-019][], [GAP-LEAD-022][], [GAP-LEAD-041][], [GAP-LEAD-061][], [GAP-LEAD-062][]
- [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-067][], [GAP-LEAD-070][], [GAP-LEAD-077][], [GAP-LEAD-078][], [GAP-LEAD-079][], [GAP-LEAD-087][], [GAP-LEAD-088][], [GAP-LEAD-091][], [GAP-LEAD-092][], [GAP-LEAD-093][]
- [GAP-LEAD-095][], [GAP-LEAD-096][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-099][], [GAP-LEAD-100][], [GAP-LEAD-102][], [GAP-LEAD-103][], [GAP-LEAD-104][], [GAP-LEAD-105][], [GAP-LEAD-128][], [GAP-LEAD-132][]
- [GAP-LEAD-133][], [GAP-OUTC-08][], [GAP-OUTC-09][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-OUTC-13][], [GAP-OUTC-19][], [GAP-PLAT-01][], [GAP-PLAT-14][], [GAP-PLAT-34][], [GAP-SCORE-19][], [GAP-SCORE-20][]
- [GAP-SCORE-21][], [GAP-SCORE-22][], [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-SCORE-45][], [GAP-STAGE-07][], [GAP-STAGE-08][], [GAP-STAGE-20][], [GAP-STAGE-21][]

##### Sales Order Process Owner (49)

- [GAP-PLAT-10][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-22][], [GAP-PLAT-23][], [GAP-PLAT-47][], [GAP-PLAT-63][], [GAP-PLAT-72][], [GAP-PLAT-105][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-110][]
- [GAP-PLAT-120][], [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][]
- [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][], [GAP-QUOTE-17][], [GAP-QUOTE-18][], [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][]
- [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][], [GAP-QUOTE-34][], [GAP-QUOTE-35][]
- [GAP-PLAT-128][]

##### Security and Access Owner (103)

- [GAP-PLAT-09][], [GAP-PLAT-38][], [GAP-PLAT-40][], [GAP-PLAT-41][], [GAP-PLAT-45][], [GAP-PLAT-58][], [GAP-PLAT-59][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-VIS-004][], [GAP-VIS-005][]
- [GAP-VIS-006][], [GAP-VIS-010][], [GAP-VIS-012][], [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-022][], [GAP-VIS-023][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][]
- [GAP-VIS-029][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-036][], [GAP-VIS-037][], [GAP-VIS-038][], [GAP-VIS-039][], [GAP-VIS-040][]
- [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-051][], [GAP-VIS-055][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-058][], [GAP-VIS-059][]
- [GAP-VIS-060][], [GAP-VIS-070][], [GAP-VIS-072][], [GAP-VIS-073][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-076][], [GAP-VIS-078][], [GAP-VIS-080][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][]
- [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-090][], [GAP-VIS-091][], [GAP-VIS-094][], [GAP-VIS-101][], [GAP-VIS-102][], [GAP-VIS-105][]
- [GAP-VIS-106][], [GAP-VIS-110][], [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][], [GAP-VIS-121][], [GAP-VIS-124][], [GAP-VIS-125][], [GAP-VIS-126][], [GAP-VIS-146][], [GAP-VIS-147][], [GAP-VIS-154][]
- [GAP-VIS-167][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][], [GAP-VIS-184][], [GAP-VIS-185][]
- [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-VIS-191][], [GAP-VIS-192][]

<a id="shutdown-operations"></a>
#### Scoped leads and co-approvers

Use these routes in addition to the authority groups below. Each row links the related shutdown decisions, including those owned by another role. The named roles apply only to the specified operation or condition in the linked assessment and CSV; do not propagate one operation’s approvals to another. For successors, apply the separate [security approval by purpose and tenant/company](target-state-architecture.md#successor-security-approval); a process owner’s acceptance does not approve grants or storage, and a route approval does not approve the business use.

| Named role | Scoped operation groups |
| --- | --- |
| Customer Data Steward | [Site visits](#shutdown-operation-03); [Final chat and legacy shortcut closure](#shutdown-operation-04); [Bridge collection grants](#shutdown-operation-05); [Event source and intake](#shutdown-operation-07); [Event bookings and buyer corrections](#shutdown-operation-09); [Enrichment recovery and scheduling](#shutdown-operation-10); [Buyer and billing binding](#shutdown-operation-16); [Merge and Task handoff](#shutdown-operation-18); [Ledger, billing and invoice service](#shutdown-operation-25); [Partner operations](#shutdown-operation-35); [Contacts and channel retirements](#shutdown-operation-37); [Learning](#shutdown-operation-44) |
| Enterprise Architect | [Bridge collection grants](#shutdown-operation-05); [Transitional chat reads and writes](#shutdown-operation-06); [Shortage notice](#shutdown-operation-12); [Buyer and billing binding](#shutdown-operation-16); [Commercial fit and activity types](#shutdown-operation-17); [Selected bridge and sequence](#shutdown-operation-21); [Commercial amount and reconfirmation](#shutdown-operation-23); [Fulfilment and invoice basis](#shutdown-operation-27); [Procurement and outsourced work](#shutdown-operation-28); [Rates and gross authority](#shutdown-operation-29); [Sales references and campaign attribution](#shutdown-operation-30); [Calendar use and closure](#shutdown-operation-33); [Mail gateway and endpoint retirement](#shutdown-operation-38); [Digest, goals and reporting](#shutdown-operation-39); [Collaboration and workplace](#shutdown-operation-40); [Workforce and facilities](#shutdown-operation-43); [Learning](#shutdown-operation-44); [Estate and discovery](#shutdown-operation-45); [Contractual and physical exit](#shutdown-operation-47) |
| Finance Process Owner | [Event source and intake](#shutdown-operation-07); [Event bookings and buyer corrections](#shutdown-operation-09); [Buyer and billing binding](#shutdown-operation-16); [Project and Order delivery](#shutdown-operation-22); [Commercial amount and reconfirmation](#shutdown-operation-23); [Quote-time fiscal, signature and prepayment](#shutdown-operation-24); [Ledger, billing and invoice service](#shutdown-operation-25); [Commerce, checkout and retail](#shutdown-operation-26); [Fulfilment and invoice basis](#shutdown-operation-27); [Procurement and outsourced work](#shutdown-operation-28); [Rates and gross authority](#shutdown-operation-29); [Workforce and facilities](#shutdown-operation-43); [Data disposition and rights](#shutdown-operation-46) |
| Integration Owner | [Inbox and reply routing](#shutdown-operation-01); [Website and form intake](#shutdown-operation-02); [Site visits](#shutdown-operation-03); [Final chat and legacy shortcut closure](#shutdown-operation-04); [Bridge collection grants](#shutdown-operation-05); [Transitional chat reads and writes](#shutdown-operation-06); [Event source and intake](#shutdown-operation-07); [Survey operations](#shutdown-operation-08); [Event bookings and buyer corrections](#shutdown-operation-09); [Enrichment recovery and scheduling](#shutdown-operation-10); [Prospect and reveal providers](#shutdown-operation-11); [Shortage notice](#shutdown-operation-12); [Partner grades, portal and directories](#shutdown-operation-13); [Legacy Order-side creation and signed actions](#shutdown-operation-14); [Links and amount readership](#shutdown-operation-15); [Buyer and billing binding](#shutdown-operation-16); [Selected bridge and sequence](#shutdown-operation-21); [Project and Order delivery](#shutdown-operation-22); [Quote-time fiscal, signature and prepayment](#shutdown-operation-24); [Ledger, billing and invoice service](#shutdown-operation-25); [Commerce, checkout and retail](#shutdown-operation-26); [Fulfilment and invoice basis](#shutdown-operation-27); [Procurement and outsourced work](#shutdown-operation-28); [Rates and gross authority](#shutdown-operation-29); [Sales references and campaign attribution](#shutdown-operation-30); [Senders and suppression](#shutdown-operation-31); [Campaigns and Recall](#shutdown-operation-32); [Automation and webhook closure](#shutdown-operation-34); [Partner operations](#shutdown-operation-35); [Mail gateway and endpoint retirement](#shutdown-operation-38); [Digest, goals and reporting](#shutdown-operation-39); [Collaboration and workplace](#shutdown-operation-40); [Tracked cards](#shutdown-operation-41); [Contractual and physical exit](#shutdown-operation-47) |
| Legal and Records Management | [Data disposition and rights](#shutdown-operation-46) |
| Marketing Operations Manager | [Inbox and reply routing](#shutdown-operation-01); [Website and form intake](#shutdown-operation-02); [Site visits](#shutdown-operation-03); [Final chat and legacy shortcut closure](#shutdown-operation-04); [Bridge collection grants](#shutdown-operation-05); [Transitional chat reads and writes](#shutdown-operation-06); [Event source and intake](#shutdown-operation-07); [Survey operations](#shutdown-operation-08); [Event bookings and buyer corrections](#shutdown-operation-09); [Prospect and reveal providers](#shutdown-operation-11); [Partner grades, portal and directories](#shutdown-operation-13); [Sales references and campaign attribution](#shutdown-operation-30); [Senders and suppression](#shutdown-operation-31); [Campaigns and Recall](#shutdown-operation-32); [Contacts and channel retirements](#shutdown-operation-37); [Tracked cards](#shutdown-operation-41) |
| Procurement and Vendor Management | [Contractual and physical exit](#shutdown-operation-47) |
| Project Delivery Owner | [Project and Order delivery](#shutdown-operation-22) |
| Sales Operations Manager | [Inbox and reply routing](#shutdown-operation-01); [Website and form intake](#shutdown-operation-02); [Bridge collection grants](#shutdown-operation-05); [Enrichment recovery and scheduling](#shutdown-operation-10); [Shortage notice](#shutdown-operation-12); [Partner grades, portal and directories](#shutdown-operation-13); [Legacy Order-side creation and signed actions](#shutdown-operation-14); [Links and amount readership](#shutdown-operation-15); [Merge and Task handoff](#shutdown-operation-18); [Scoring and diagnostics](#shutdown-operation-19); [Commercial amount and reconfirmation](#shutdown-operation-23); [Commerce, checkout and retail](#shutdown-operation-26); [Sales references and campaign attribution](#shutdown-operation-30); [Senders and suppression](#shutdown-operation-31); [Campaigns and Recall](#shutdown-operation-32); [Calendar use and closure](#shutdown-operation-33); [Automation and webhook closure](#shutdown-operation-34); [Partner operations](#shutdown-operation-35); [File transfer and access](#shutdown-operation-36); [Contacts and channel retirements](#shutdown-operation-37); [Digest, goals and reporting](#shutdown-operation-39); [Collaboration and workplace](#shutdown-operation-40); [CRM lifecycle controls](#shutdown-operation-42) |
| Sales Order Process Owner | [Bridge collection grants](#shutdown-operation-05); [Event source and intake](#shutdown-operation-07); [Event bookings and buyer corrections](#shutdown-operation-09); [Partner grades, portal and directories](#shutdown-operation-13); [Legacy Order-side creation and signed actions](#shutdown-operation-14); [Links and amount readership](#shutdown-operation-15); [Buyer and billing binding](#shutdown-operation-16); [Commercial fit and activity types](#shutdown-operation-17); [Quote and Order reader access](#shutdown-operation-20); [Selected bridge and sequence](#shutdown-operation-21); [Project and Order delivery](#shutdown-operation-22); [Commercial amount and reconfirmation](#shutdown-operation-23); [Quote-time fiscal, signature and prepayment](#shutdown-operation-24); [Ledger, billing and invoice service](#shutdown-operation-25); [Commerce, checkout and retail](#shutdown-operation-26); [Fulfilment and invoice basis](#shutdown-operation-27); [Procurement and outsourced work](#shutdown-operation-28); [Rates and gross authority](#shutdown-operation-29) |
| Security and Access Owner | [Inbox and reply routing](#shutdown-operation-01); [Website and form intake](#shutdown-operation-02); [Site visits](#shutdown-operation-03); [Final chat and legacy shortcut closure](#shutdown-operation-04); [Bridge collection grants](#shutdown-operation-05); [Transitional chat reads and writes](#shutdown-operation-06); [Event source and intake](#shutdown-operation-07); [Survey operations](#shutdown-operation-08); [Event bookings and buyer corrections](#shutdown-operation-09); [Enrichment recovery and scheduling](#shutdown-operation-10); [Prospect and reveal providers](#shutdown-operation-11); [Shortage notice](#shutdown-operation-12); [Partner grades, portal and directories](#shutdown-operation-13); [Legacy Order-side creation and signed actions](#shutdown-operation-14); [Links and amount readership](#shutdown-operation-15); [Buyer and billing binding](#shutdown-operation-16); [Commercial fit and activity types](#shutdown-operation-17); [Merge and Task handoff](#shutdown-operation-18); [Scoring and diagnostics](#shutdown-operation-19); [Quote and Order reader access](#shutdown-operation-20); [Selected bridge and sequence](#shutdown-operation-21); [Project and Order delivery](#shutdown-operation-22); [Commercial amount and reconfirmation](#shutdown-operation-23); [Quote-time fiscal, signature and prepayment](#shutdown-operation-24); [Ledger, billing and invoice service](#shutdown-operation-25); [Commerce, checkout and retail](#shutdown-operation-26); [Fulfilment and invoice basis](#shutdown-operation-27); [Procurement and outsourced work](#shutdown-operation-28); [Rates and gross authority](#shutdown-operation-29); [Sales references and campaign attribution](#shutdown-operation-30); [Senders and suppression](#shutdown-operation-31); [Campaigns and Recall](#shutdown-operation-32); [Calendar use and closure](#shutdown-operation-33); [Automation and webhook closure](#shutdown-operation-34); [Partner operations](#shutdown-operation-35); [File transfer and access](#shutdown-operation-36); [Contacts and channel retirements](#shutdown-operation-37); [Mail gateway and endpoint retirement](#shutdown-operation-38); [Digest, goals and reporting](#shutdown-operation-39); [Collaboration and workplace](#shutdown-operation-40); [Tracked cards](#shutdown-operation-41); [CRM lifecycle controls](#shutdown-operation-42); [Workforce and facilities](#shutdown-operation-43); [Learning](#shutdown-operation-44); [Estate and discovery](#shutdown-operation-45); [Data disposition and rights](#shutdown-operation-46); [Contractual and physical exit](#shutdown-operation-47) |
| Process and service owners | Find the affected domain in the [dependency groups](#shutdown-dependencies) and the operation below; [INP-13](target-state-architecture.md#inp-13) identifies the deployed owner. Approve only your own process or service. |

<a id="shutdown-operation-01"></a>
**[Inbox and reply routing](target-state-architecture.md#gate-inbox-defaults):** Marketing Operations Manager: separate chat intake only; Sales Operations Manager: new-message assignment only; Security and Access Owner: company and access for applicable admission, routing and replies; Integration Owner: inbox contract, persisted route, recovery and exit.

- [GAP-ACT-02][], [GAP-ACT-28][], [GAP-ACT-89][], [GAP-ASGN-07][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-077][]

<a id="shutdown-operation-02"></a>
**[Website and form intake](target-state-architecture.md#website-intake-options):** Marketing Operations Manager: site/form branch and any approved attribution; Security and Access Owner: trusted route, consent and scoped fields; Integration Owner: server binding, keys, capacity and recovery when applicable; Sales Operations Manager: eligible seller/queue routing when used.

- [GAP-ASGN-59][], [GAP-CUST-07][], [GAP-CUST-46][], [GAP-LEAD-008][], [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][], [GAP-LEAD-037][], [GAP-LEAD-067][], [GAP-LEAD-124][], [GAP-LEAD-125][], [GAP-LEAD-126][]
- [GAP-PLAT-24][]

<a id="shutdown-operation-03"></a>
**[Site visits](target-state-architecture.md#ret-12):** Marketing Operations Manager: continued visits and attribution; Security and Access Owner: scoped visit data, readership and retention; Customer Data Steward: CRM match, survivor or indicator policy where the row calls for it; Integration Owner: selected join or collection, not site adoption.

- [GAP-CUST-49][], [GAP-CUST-51][], [GAP-CUST-73][], [GAP-CUST-76][], [GAP-DUPE-08][], [GAP-PLAT-25][], [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][]

<a id="shutdown-operation-04"></a>
**[Final chat and legacy shortcut closure](target-state-architecture.md#gate-interface-access):** Marketing Operations Manager: chat/channel choice or the named shortcut/backlink retirement; Security and Access Owner: selected operation, actor, company, data and retention separately; Customer Data Steward: for Contact linking, identity and fill-only policy; Integration Owner: contract or route where selected, not operation grants.

- [GAP-ACT-16][], [GAP-CUST-17][], [GAP-DUPE-31][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-127][], [GAP-PLAT-26][], [GAP-PLAT-59][], [GAP-VIS-012][]
- [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-188][]

<a id="shutdown-operation-05"></a>
**[Bridge collection grants](target-state-architecture.md#gate-channel-grants):** Enterprise Architect: bounded coexistence only; Security and Access Owner: read-only grants separately per feed; Integration Owner: projection, delivery and reconciliation; Marketing Operations Manager: business collection scope where named; Sales Operations Manager: transitional partner grade policy; Customer Data Steward and Sales Order Process Owner: only the Contact or Order-buyer policy assigned in the listed operations.

- [GAP-ACT-96][], [GAP-CUST-76][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-132][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][]
- [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-PLAT-15][]

<a id="shutdown-operation-06"></a>
**[Transitional chat reads and writes](target-state-architecture.md#gate-interface-access):** Enterprise Architect: bounded wave only; Marketing Operations Manager: separate business need; Security and Access Owner: each individual temporary operation and effective grants; Integration Owner: keys, operation contract and exit.

- [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-189][]

<a id="shutdown-operation-07"></a>
**[Event source and intake](target-state-architecture.md#ret-14):** Marketing Operations Manager: event intake, event source and each selected operation; Security and Access Owner: field, consent, company and source grants; Integration Owner: retained delivery, correlation and recovery; Customer Data Steward: attendee Contact matching/reuse where assigned; event process owner: event adoption and source business disposition; Finance Process Owner: monetary refunds only; Sales Order Process Owner: priced registration guard where applicable.

- [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][]
- [GAP-LEAD-032][], [GAP-LEAD-089][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-142][], [GAP-PLAT-27][], [GAP-PLAT-73][], [GAP-PLAT-77][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][]
- [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][]

<a id="shutdown-operation-08"></a>
**[Survey operations](target-state-architecture.md#ret-15):** Marketing Operations Manager: survey use, eligible responses and channel disposition; Security and Access Owner: scoped source access, publication, privacy and retention; Integration Owner: retained trigger, route and replay; survey process owner: survey adoption/source business disposition.

- [GAP-LEAD-012][], [GAP-LEAD-024][], [GAP-LEAD-120][], [GAP-PLAT-28][], [GAP-PLAT-74][], [GAP-PLAT-78][], [GAP-VIS-023][], [GAP-VIS-175][]

<a id="shutdown-operation-09"></a>
**[Event bookings and buyer corrections](target-state-architecture.md#ret-14):** Marketing Operations Manager: event coverage, booking or correction operation; Sales Order Process Owner: corresponding commitment, trigger and eligible lines; Customer Data Steward: buyer identity and conflict handling for corrections; retail/eCommerce process owner: storefront-origin booking and correction only; Finance Process Owner: original settlement in storefront booking and correction, not Events write policy; Security and Access Owner and Integration Owner: scoped grants and selected contracts respectively.

- [GAP-CUST-16][], [GAP-LEAD-033][], [GAP-PLAT-118][], [GAP-CUST-77][], [GAP-QUOTE-08][], [GAP-PLAT-127][]

<a id="shutdown-operation-10"></a>
**[Enrichment recovery and scheduling](target-state-architecture.md#gate-enrichment-scheduling):** Customer Data Steward: enrichment provider, data use and contact policy; Sales Operations Manager: optional automatic scheduling with Customer Data Steward; Security and Access Owner: permitted data and retention; Integration Owner: recovery only if selected; provider availability, credits and response samples are evidence, not sign-off.

- [GAP-ACT-21][], [GAP-CUST-10][], [GAP-CUST-64][], [GAP-LEAD-105][]

<a id="shutdown-operation-11"></a>
**[Prospect and reveal providers](target-state-architecture.md#ret-32):** Marketing Operations Manager: prospect/reveal provider or channel retirement; Security and Access Owner: applicable data/access and retention; Integration Owner: retained contract and operational exit only (not provider credit/response evidence alone).

- [GAP-DUPE-09][], [GAP-DUPE-10][], [GAP-DUPE-34][], [GAP-DUPE-35][], [GAP-LEAD-017][], [GAP-LEAD-018][], [GAP-LEAD-021][], [GAP-LEAD-042][], [GAP-LEAD-043][], [GAP-LEAD-044][], [GAP-LEAD-045][], [GAP-LEAD-046][]
- [GAP-LEAD-047][], [GAP-LEAD-048][], [GAP-LEAD-049][], [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][], [GAP-LEAD-058][]
- [GAP-LEAD-134][], [GAP-PLAT-43][], [GAP-VIS-036][], [GAP-VIS-037][], [GAP-VIS-038][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][]
- [GAP-VIS-046][]

<a id="shutdown-operation-12"></a>
**[Shortage notice](target-state-architecture.md#r5):** Sales Operations Manager: shortage-notice need, recipients and last-send cutoff only if temporary reveal is selected; Integration Owner: delivery, repeat control and exit; Security and Access Owner: disclosure; Enterprise Architect: bounded wave, not notice policy.

- [GAP-ACT-98][]

<a id="shutdown-operation-13"></a>
**[Partner grades, portal and directories](target-state-architecture.md#r7):** Sales Operations Manager: partner portal or grade policy separately; Sales Order Process Owner: qualifying Order and grade trigger for GAP-LEAD-104 only; Security and Access Owner: retained or revoked access; Marketing Operations Manager: public directory alone; Integration Owner: retained contract or technical exit, not partner policy.

- [GAP-LEAD-104][], [GAP-LEAD-132][], [GAP-PLAT-34][], [GAP-PLAT-35][], [GAP-VIS-124][]

<a id="shutdown-operation-14"></a>
**[Legacy Order-side creation and signed actions](target-state-architecture.md#r2):** Sales Order Process Owner: retirement of Order-side opportunity creation; Sales Operations Manager: signed CRM action disposition; Security and Access Owner: revocation and denial proof; Integration Owner: signed-action route and endpoint cutoff.

- [GAP-CONV-08][], [GAP-LEAD-100][], [GAP-OUTC-09][], [GAP-PLAT-38][], [GAP-PLAT-60][]

<a id="shutdown-operation-15"></a>
**[Links and amount readership](target-state-architecture.md#gate-quotation-access):** Sales Order Process Owner: Order link or confirmation amount by operation; Sales Operations Manager: affected conversion/forecast basis; Security and Access Owner: scoped link access or derived-data clearance; Integration Owner: approved replay/technical exit for the selected bridge only.

- [GAP-PLAT-17][], [GAP-QUOTE-03][], [GAP-QUOTE-05][], [GAP-QUOTE-28][], [GAP-QUOTE-30][]

<a id="shutdown-operation-16"></a>
**[Buyer and billing binding](target-state-architecture.md#billing-key-binding):** Customer Data Steward: buyer policy and identity binding, separately from billing; Enterprise Architect: company-to-legal-entity mapping and any selected coexistence; Finance Process Owner: billing profile, fiscal authority or repair where assigned; Sales Order Process Owner: affected draft/buyer behavior; Security and Access Owner: buyer/actor access; Integration Owner: selected mapping or delivery route only.

- [GAP-CUST-08][], [GAP-CUST-29][], [GAP-CUST-75][], [GAP-PLAT-10][], [GAP-PLAT-103][], [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-20][], [GAP-QUOTE-25][]
- [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-VIS-080][]

<a id="shutdown-operation-17"></a>
**[Commercial fit and activity types](target-state-architecture.md#dec-04-platform-evidence):** Sales Order Process Owner: commercial and per-object activity-type decision; Enterprise Architect: edition/product fit and reference alignment, not commercial policy; Security and Access Owner: setup, picker, record and catalog grants separately.

- [GAP-ASGN-30][], [GAP-PLAT-16][], [GAP-PLAT-58][], [GAP-PLAT-100][], [GAP-QUOTE-01][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-VIS-070][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][]
- [GAP-VIS-085][], [GAP-VIS-091][], [GAP-VIS-191][], [GAP-VIS-192][]

<a id="shutdown-operation-18"></a>
**[Merge and Task handoff](target-state-architecture.md#dec-09):** Customer Data Steward: survivor, audit-note or duplicate handling; Sales Operations Manager: open Task handoff only; Security and Access Owner: company readership, Order-read scope and disposition where assigned.

- [GAP-DUPE-25][], [GAP-DUPE-33][], [GAP-VIS-112][]

<a id="shutdown-operation-19"></a>
**[Scoring and diagnostics](target-state-architecture.md#dec-08):** Sales Operations Manager: advisory scoring and diagnostics; Security and Access Owner: manual/read role, run identity or restricted diagnostics as assigned.

- [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-VIS-106][], [GAP-VIS-115][]

<a id="shutdown-operation-20"></a>
**[Quote and Order reader access](target-state-architecture.md#dec-14):** Security and Access Owner: viewer, inheritance and confirmation actor grants; Sales Order Process Owner: independently counts, shortcuts and confirmation-state mapping.

- [GAP-QUOTE-10][], [GAP-QUOTE-16][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-26][]

<a id="shutdown-operation-21"></a>
**[Selected bridge and sequence](target-state-architecture.md#dec-22):** Enterprise Architect: direct or bounded coexistence and sequence only; Integration Owner: selected replay, status snapshots and operation binding; Security and Access Owner: selected grants and revocation; Sales Order Process Owner: affected temporary draft, link or amount policy; the linked final-state operations do not require approval to coexist.

- [GAP-ACT-97][], [GAP-ACT-98][], [GAP-CUST-75][], [GAP-PLAT-08][], [GAP-PLAT-09][], [GAP-PLAT-10][], [GAP-PLAT-15][], [GAP-PLAT-57][], [GAP-PLAT-100][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][]
- [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][]

<a id="shutdown-operation-22"></a>
**[Project and Order delivery](target-state-architecture.md#dec-16):** Sales Order Process Owner: quotation links, seller-facing use or confirmed-Order trigger as assigned; Project Delivery Owner: project adoption, own records, association and work evidence; Finance Process Owner: rebill inputs, balances and acceptance when assigned; Security and Access Owner: scoped access; Integration Owner: any separately selected exchange.

- [GAP-DUPE-03][], [GAP-DUPE-07][], [GAP-PLAT-19][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-112][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-17][], [GAP-QUOTE-31][], [GAP-QUOTE-32][]
- [GAP-QUOTE-33][]

<a id="shutdown-operation-23"></a>
**[Commercial amount and reconfirmation](target-state-architecture.md#commercial-amount-proof):** Sales Order Process Owner: commercial confirmation or report choice; Sales Operations Manager: conversion or forecast basis when affected; Security and Access Owner: derived field/report readers; Finance Process Owner: financial consequences of reconfirmation, or gross/rate authority only; Enterprise Architect with affected fulfilment process owner: no repeat fulfilment for reconfirmation.

- [GAP-LEAD-070][], [GAP-PLAT-17][], [GAP-PLAT-111][], [GAP-QUOTE-05][], [GAP-QUOTE-28][], [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-SCORE-45][]

<a id="shutdown-operation-24"></a>
**[Quote-time fiscal, signature and prepayment](target-state-architecture.md#quote-fiscal-authority):** Sales Order Process Owner: commercial issue/acceptance, signature or deposit-related hold; Finance Process Owner: entity/type fiscal policy independently of the manual result, and prepayment scope including outstanding signed quotes; Security and Access Owner: signer/payer and evidence scope; Integration Owner: the selected manual result or delivery/callback contract and issued-link cutoff where applicable. For GAP-PLAT-128, the Sales Order Process Owner decides buyer views and actions; the Enterprise Architect checks product fit, the Security and Access Owner approves buyer scope, and the Integration Owner closes issued routes.

- [GAP-PLAT-102][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-128][]

<a id="shutdown-operation-25"></a>
**[Ledger, billing and invoice service](target-state-architecture.md#dec-17-invoice-self-service):** Finance Process Owner: ledger, release, correction, status, invoice access and online payment independently; Customer Data Steward: ledger identity boundary only; Sales Order Process Owner: commercial Order eligibility and corrections only; retail/eCommerce process owner: storefront release eligibility only; Security and Access Owner: grants, fields and retention; Integration Owner: named contract, links and callbacks, not billing policy.

- [GAP-PLAT-18][], [GAP-PLAT-56][], [GAP-PLAT-70][], [GAP-PLAT-104][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-VIS-088][], [GAP-VIS-089][]

<a id="shutdown-operation-26"></a>
**[Commerce, checkout and retail](target-state-architecture.md#storefront-order-artifact):** Sales Order Process Owner with relevant retail/eCommerce or restaurant process owner: checkout, retail/POS, independent buyer line/header and staff reads, or loyalty by operation; Sales Operations Manager: separate kiosk routing; Finance Process Owner: settlement match or financial treatment only; Security and Access Owner: data, grant and company scope; Integration Owner: selected exchange and cutoff; fulfilment process owner: release eligibility, not settlement.

- [GAP-ASGN-33][], [GAP-PLAT-22][], [GAP-PLAT-23][], [GAP-PLAT-47][], [GAP-PLAT-63][], [GAP-PLAT-72][], [GAP-PLAT-110][], [GAP-PLAT-117][], [GAP-VIS-004][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-090][]

<a id="shutdown-operation-27"></a>
**[Fulfilment and invoice basis](target-state-architecture.md#dec-24):** Enterprise Architect: affected fulfilment or estate adoption/fit; fulfilment, manufacturing or repair process owner: own operation; Finance Process Owner with fulfilment process owner: delivered-quantity billing rule separately from adoption and any storefront settlement proof assigned to Finance; Sales Order Process Owner: seller commitment when applicable; Security and Access Owner: permitted data; Integration Owner: separately selected feed, correlation and evidence.

- [GAP-PLAT-20][], [GAP-PLAT-46][], [GAP-PLAT-62][], [GAP-PLAT-71][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-116][], [GAP-QUOTE-35][]

<a id="shutdown-operation-28"></a>
**[Procurement and outsourced work](target-state-architecture.md#dec-24-outsourced-purchase):** Enterprise Architect with procurement process owner: procurement adoption; procurement process owner with Sales Order Process Owner: Order-to-purchase eligibility and handoff only; Finance Process Owner: supplier commitments/invoice reconciliation; Security and Access Owner: purpose, access and evidence; Integration Owner: selected exchange only.

- [GAP-PLAT-21][], [GAP-PLAT-115][]

<a id="shutdown-operation-29"></a>
**[Rates and gross authority](target-state-architecture.md#entity-rate-proof):** Enterprise Architect: company/currency mapping or rate projection; Finance Process Owner: ledger currency and rates, effective date and rounding; Security and Access Owner: scoped access; Integration Owner: selected projection only; Sales Order Process Owner: affected sales use or report variant.

- [GAP-PLAT-31][], [GAP-PLAT-32][], [GAP-PLAT-111][], [GAP-QUOTE-34][], [GAP-SCORE-19][], [GAP-SCORE-44][]

<a id="shutdown-operation-30"></a>
**[Sales references and campaign attribution](target-state-architecture.md#ret-21):** Enterprise Architect: sales reference authority and mapping; Marketing Operations Manager: attribution stewardship as assigned, not every tag or team field; Sales Operations Manager: assignment design for company-less teams only; Security and Access Owner and Integration Owner: each temporary grant and complete-read contract separately if selected.

- [GAP-ACT-81][], [GAP-ACT-97][], [GAP-ASGN-31][], [GAP-ASGN-58][], [GAP-DUPE-19][], [GAP-LEAD-022][], [GAP-LEAD-040][], [GAP-LEAD-041][], [GAP-LEAD-067][], [GAP-PLAT-08][], [GAP-PLAT-33][], [GAP-QUOTE-19][]
- [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-094][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][]

<a id="shutdown-operation-31"></a>
**[Senders and suppression](target-state-architecture.md#sender-authority):** Sales Operations Manager: CRM single and bulk or CRM recipient policy, not channel adoption; Marketing Operations Manager: email/SMS marketing and Website-only sends, and shared blocks only where senders are shared; Security and Access Owner: privacy, purpose, grants and authorized suppression; Integration Owner: contract where selected; sender/queue/receipt evidence alone does not confer approval.

- [GAP-ACT-09][], [GAP-ACT-10][], [GAP-ACT-20][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-95][], [GAP-PLAT-29][], [GAP-PLAT-30][]
- [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-190][]

<a id="shutdown-operation-32"></a>
**[Campaigns and Recall](target-state-architecture.md#ret-16):** Marketing Operations Manager: campaign operation, Recall or channel attribution; Sales Operations Manager: Salesforce result or follow-up policy; Security and Access Owner: recipient and reader scope; Integration Owner: retained correlation, reply route and recovery, not campaign policy.

- [GAP-ACT-11][], [GAP-ACT-67][], [GAP-ACT-96][], [GAP-LEAD-096][], [GAP-LEAD-133][], [GAP-PLAT-75][], [GAP-VIS-076][], [GAP-VIS-078][], [GAP-VIS-182][], [GAP-VIS-183][]

<a id="shutdown-operation-33"></a>
**[Calendar use and closure](target-state-architecture.md#r8):** Security and Access Owner: privacy, scopes and connector exit; Sales Operations Manager and affected calendar owner: organizer, invites and non-CRM scheduling as applicable; Enterprise Architect licence entitlement is evidence, not calendar authorization.

- [GAP-ACT-42][], [GAP-ACT-52][], [GAP-DUPE-27][], [GAP-PLAT-01][], [GAP-VIS-101][], [GAP-VIS-102][], [GAP-VIS-146][], [GAP-VIS-147][]

<a id="shutdown-operation-34"></a>
**[Automation and webhook closure](target-state-architecture.md#gate-webhook-access):** Integration Owner: webhook contract, route and job exit; Security and Access Owner: retained inbound caller and target authorization, access and revocation; Sales Operations Manager: CRM effect choice under DEC-27, not technical contract.

- [GAP-LEAD-103][], [GAP-PLAT-02][], [GAP-PLAT-39][], [GAP-STAGE-21][], [GAP-VIS-010][], [GAP-VIS-154][]

<a id="shutdown-operation-35"></a>
**[Partner operations](target-state-architecture.md#gate-partner-policy):** Sales Operations Manager: partner policy, distinct partner operations and geocoding only if needed; Security and Access Owner: role, partner assignment, company and operation grant; Customer Data Steward: specific allowed Contact fields; Integration Owner: selected contracts and technical exit, not geocoder availability evidence alone.

- [GAP-ACT-08][], [GAP-ACT-49][], [GAP-ACT-50][], [GAP-ASGN-13][], [GAP-ASGN-14][], [GAP-ASGN-47][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-ASGN-51][], [GAP-ASGN-52][], [GAP-ASGN-53][]
- [GAP-ASGN-54][], [GAP-ASGN-55][], [GAP-ASGN-56][], [GAP-ASGN-66][], [GAP-CONV-07][], [GAP-CONV-09][], [GAP-CONV-13][], [GAP-CONV-14][], [GAP-CONV-24][], [GAP-CUST-05][], [GAP-CUST-14][], [GAP-CUST-52][]
- [GAP-CUST-53][], [GAP-CUST-72][], [GAP-LEAD-019][], [GAP-LEAD-091][], [GAP-LEAD-092][], [GAP-LEAD-093][], [GAP-STAGE-07][], [GAP-STAGE-08][], [GAP-STAGE-20][], [GAP-VIS-005][], [GAP-VIS-006][], [GAP-VIS-022][]
- [GAP-VIS-121][], [GAP-VIS-125][], [GAP-VIS-126][]

<a id="shutdown-operation-36"></a>
**[File transfer and access](target-state-architecture.md#gate-file-upload):** Sales Operations Manager: file policy or accepted substitute/retirement; Security and Access Owner: approved upload, evidence access and retention, not successor file policy.

- [GAP-LEAD-087][], [GAP-LEAD-088][], [GAP-LEAD-128][]

<a id="shutdown-operation-37"></a>
**[Contacts and channel retirements](target-state-architecture.md#r1):** Customer Data Steward: Contacts count/lookup retirement; Marketing Operations Manager: website/channel shortcuts, write-backs and use; Sales Operations Manager: CRM recipient policy where assigned; Security and Access Owner: privacy and access.

- [GAP-ACT-16][], [GAP-ACT-75][], [GAP-CUST-09][], [GAP-CUST-31][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-50][], [GAP-CUST-70][]

<a id="shutdown-operation-38"></a>
**[Mail gateway and endpoint retirement](target-state-architecture.md#ret-26):** Enterprise Architect: shared mail service selection only; Integration Owner with mail service owner: approved aliases, queue and gateway exit; Security and Access Owner: permitted recipient and alias grants only.

- [GAP-PLAT-37][], [GAP-PLAT-60][]

<a id="shutdown-operation-39"></a>
**[Digest, goals and reporting](target-state-architecture.md#r6):** Sales Operations Manager: CRM reporting, measures and recipients where assigned; Security and Access Owner: recipient and administrator scope; Enterprise Architect with report owners: enterprise reports and exports; Integration Owner: old delivery and schedule shutdown, not measure approval.

- [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][], [GAP-ACT-74][], [GAP-ACT-80][], [GAP-CONV-10][], [GAP-LEAD-095][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-099][], [GAP-OUTC-10][], [GAP-OUTC-11][]
- [GAP-PLAT-42][], [GAP-VIS-055][], [GAP-VIS-072][], [GAP-VIS-073][]

<a id="shutdown-operation-40"></a>
**[Collaboration and workplace](target-state-architecture.md#ret-25-activity-setup):** Enterprise Architect with workplace service and affected domain owners: collaboration, non-CRM types or personal work by operation; Sales Operations Manager: CRM type policy; Security and Access Owner: scoped type grants or retention; Integration Owner: existing mail only if there is an actual dependency.

- [GAP-PLAT-14][], [GAP-PLAT-36][], [GAP-PLAT-53][], [GAP-VIS-105][]

<a id="shutdown-operation-41"></a>
**[Tracked cards](target-state-architecture.md#ret-41):** Marketing Operations Manager: tracked-card publishing or retirement; Security and Access Owner: consent and retention; Integration Owner: old route closure if applicable.

- [GAP-PLAT-52][]

<a id="shutdown-operation-42"></a>
**[CRM lifecycle controls](target-state-architecture.md#dec-03):** Sales Operations Manager: lifecycle and optional batch operation; Security and Access Owner: source-operation grant only.

- [GAP-VIS-110][], [GAP-VIS-111][]

<a id="shutdown-operation-43"></a>
**[Workforce and facilities](target-state-architecture.md#dec-28):** Enterprise Architect with each HR, expense, recruiting (and web), fleet, maintenance or meal-service owner for its own operation; Finance Process Owner: expense settlement only; Security and Access Owner: data access and retention, not adoption.

- [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][]

<a id="shutdown-operation-44"></a>
**[Learning](target-state-architecture.md#dec-29):** Enterprise Architect with learning process owner: learning replacement or retirement; Customer Data Steward: only Contact survivor/merge policy; Security and Access Owner: learning-data grants and history.

- [GAP-CUST-35][], [GAP-PLAT-54][]

<a id="shutdown-operation-45"></a>
**[Estate and discovery](target-state-architecture.md#r11):** Enterprise Architect: routing, estate completeness and sequence; each affected process owner: disposition and acceptance of own operation; Security and Access Owner: data disposition and readiness controls, not each replacement choice.

- [GAP-PLAT-11][], [GAP-PLAT-55][], [GAP-PLAT-57][]

<a id="shutdown-operation-46"></a>
**[Data disposition and rights](target-state-architecture.md#dec-21):** Security and Access Owner: per-copy or rights policy; Legal and Records Management: lawful exceptions or retention/hold decisions only; Finance Process Owner: financial records only; domain owners: reconciliation and disposition for their data; processors and supplier attestations: execution evidence, not approval.

- [GAP-PLAT-40][], [GAP-PLAT-41][], [GAP-PLAT-45][], [GAP-PLAT-61][], [GAP-PLAT-79][], [GAP-QUOTE-24][]

<a id="shutdown-operation-47"></a>
**[Contractual and physical exit](target-state-architecture.md#r10):** Enterprise Architect with Procurement and Vendor Management: terms and contract closure under R10; Security and Access Owner: data disposition; Integration Owner: endpoint/job evidence; verifying supplier attestations does not make Procurement and Vendor Management the data approver.

- [GAP-PLAT-44][], [GAP-PLAT-45][], [GAP-PLAT-57][], [GAP-PLAT-60][]

The following groups index IDs explicitly referenced on flagged rows. **Shutdown** means the ID appears in the `Blocks decommissioning:` segment. **Related only** means the ID appears elsewhere in the row’s risk text; it is useful for routing, but is not a further shutdown condition or an additional implementation hold. The [architecture closure register](target-state-architecture.md#transition-and-closure-evidence) also applies BLK-01, BLK-02 and BLK-13 to every RET whether or not the row repeats them. Use it for evidence and any inherited route.

<a id="shutdown-decisions"></a>
#### Decision groups

Use the [owning architecture register](target-state-architecture.md#replacement-decisions) for the decision, closure evidence and named scope.

<a id="shutdown-dec-01"></a>
##### [DEC-01](target-state-architecture.md#dec-01) — Enterprise Architect

Org-boundary decision; evidence for an affected company scope does not approve the org.

- **Related only:** [GAP-SCORE-44][]

<a id="shutdown-dec-02"></a>
##### [DEC-02](target-state-architecture.md#dec-02) — Enterprise Architect

Edition and entitlement decision only.

- **Shutdown:** [GAP-PLAT-11][]

- **Related only:** [GAP-SCORE-44][]

<a id="shutdown-dec-03"></a>
##### [DEC-03](target-state-architecture.md#dec-03) — Sales Operations Manager

Lead/Opportunity lifecycle and conversion eligibility, not identity matching or grant approval.

- **Shutdown:** [GAP-CONV-02][], [GAP-CONV-08][], [GAP-VIS-105][], [GAP-VIS-110][], [GAP-VIS-111][]

- **Related only:** [GAP-ASGN-30][], [GAP-ASGN-36][], [GAP-CONV-05][], [GAP-CONV-07][], [GAP-CONV-09][], [GAP-CONV-11][], [GAP-LEAD-061][], [GAP-LEAD-062][], [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-079][], [GAP-LEAD-102][]
- [GAP-OUTC-08][], [GAP-OUTC-13][], [GAP-OUTC-19][], [GAP-PLAT-14][], [GAP-SCORE-45][], [GAP-STAGE-08][]

<a id="shutdown-dec-04"></a>
##### [DEC-04](target-state-architecture.md#dec-04) — Sales Order Process Owner with Enterprise Architect for edition and product fit

Seller-led quotation, pricing and Order fit; Enterprise Architect only for edition and product fit.

- **Shutdown:** [GAP-ASGN-30][], [GAP-CUST-16][], [GAP-LEAD-033][], [GAP-OUTC-08][], [GAP-PLAT-10][], [GAP-PLAT-102][], [GAP-PLAT-104][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-110][], [GAP-PLAT-120][], [GAP-PLAT-121][]
- [GAP-PLAT-122][], [GAP-PLAT-16][], [GAP-PLAT-18][], [GAP-QUOTE-01][], [GAP-QUOTE-04][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][]
- [GAP-QUOTE-18][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-29][], [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-VIS-070][], [GAP-VIS-081][]
- [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-091][], [GAP-VIS-191][], [GAP-VIS-192][], [GAP-PLAT-128][]

- **Related only:** [GAP-PLAT-100][], [GAP-PLAT-112][], [GAP-PLAT-20][], [GAP-QUOTE-05][], [GAP-QUOTE-19][], [GAP-QUOTE-25][], [GAP-VIS-080][]

<a id="shutdown-dec-05"></a>
##### [DEC-05](target-state-architecture.md#dec-05) — Customer Data Steward

Identity, buyer matching and binding; Finance owns billing profile policy under DEC-17.

- **Shutdown:** [GAP-CUST-02][], [GAP-CUST-04][], [GAP-CUST-08][], [GAP-CUST-09][], [GAP-CUST-16][], [GAP-CUST-26][], [GAP-CUST-27][], [GAP-CUST-29][], [GAP-CUST-31][], [GAP-CUST-52][], [GAP-CUST-70][], [GAP-CUST-71][]
- [GAP-CUST-75][], [GAP-CUST-77][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-122][], [GAP-PLAT-18][], [GAP-PLAT-70][], [GAP-QUOTE-02][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-20][]
- [GAP-QUOTE-25][], [GAP-QUOTE-27][], [GAP-VIS-051][], [GAP-VIS-080][], [GAP-PLAT-127][]

- **Related only:** [GAP-CUST-06][], [GAP-CUST-17][], [GAP-DUPE-38][], [GAP-LEAD-089][], [GAP-LEAD-105][], [GAP-LEAD-127][], [GAP-LEAD-136][], [GAP-PLAT-10][], [GAP-QUOTE-01][], [GAP-QUOTE-28][]

<a id="shutdown-dec-06"></a>
##### [DEC-06](target-state-architecture.md#dec-06) — Integration Owner

Selected final contracts; Odoo extension only if a bounded DEC-22 wave needs it.

- **Shutdown:** [GAP-PLAT-100][], [GAP-PLAT-102][]

- **Related only:** [GAP-ACT-96][], [GAP-ACT-97][], [GAP-CUST-02][], [GAP-CUST-16][], [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-LEAD-033][], [GAP-LEAD-089][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][]
- [GAP-LEAD-132][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-PLAT-09][], [GAP-PLAT-10][]
- [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-110][], [GAP-PLAT-111][], [GAP-PLAT-112][], [GAP-PLAT-113][], [GAP-PLAT-114][]
- [GAP-PLAT-115][], [GAP-PLAT-116][], [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-127][], [GAP-PLAT-128][]
- [GAP-PLAT-15][], [GAP-PLAT-18][], [GAP-PLAT-20][], [GAP-PLAT-22][], [GAP-PLAT-25][], [GAP-PLAT-26][]
- [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-32][], [GAP-PLAT-43][], [GAP-PLAT-56][], [GAP-PLAT-59][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-11][], [GAP-QUOTE-12][]
- [GAP-QUOTE-17][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][]
- [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-090][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][]

<a id="shutdown-dec-07"></a>
##### [DEC-07](target-state-architecture.md#dec-07) — Sales Operations Manager

Lead routing, ownership and assignment policy; not access grants.

- **Related only:** [GAP-ASGN-07][], [GAP-ASGN-08][], [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-ASGN-32][], [GAP-ASGN-33][], [GAP-ASGN-36][], [GAP-ASGN-45][], [GAP-ASGN-58][], [GAP-ASGN-59][], [GAP-ASGN-64][], [GAP-CONV-11][]
- [GAP-DUPE-31][], [GAP-DUPE-32][], [GAP-LEAD-006][], [GAP-LEAD-037][], [GAP-LEAD-061][], [GAP-LEAD-062][], [GAP-VIS-094][]

<a id="shutdown-dec-08"></a>
##### [DEC-08](target-state-architecture.md#dec-08) — Sales Operations Manager

Scoring, stage probability and diagnostics scope; not report/diagnostic access.

- **Shutdown:** [GAP-VIS-106][], [GAP-VIS-115][]

- **Related only:** [GAP-OUTC-08][], [GAP-OUTC-19][], [GAP-SCORE-20][], [GAP-SCORE-21][], [GAP-SCORE-22][], [GAP-SCORE-27][], [GAP-SCORE-29][]

<a id="shutdown-dec-09"></a>
##### [DEC-09](target-state-architecture.md#dec-09) — Customer Data Steward

Duplicate detection, match and merge policy; not related Order/project or access policy.

- **Shutdown:** [GAP-DUPE-03][], [GAP-DUPE-25][], [GAP-DUPE-31][], [GAP-DUPE-33][], [GAP-VIS-112][]

- **Related only:** [GAP-CUST-08][], [GAP-CUST-35][], [GAP-DUPE-08][], [GAP-DUPE-09][], [GAP-DUPE-19][], [GAP-DUPE-27][], [GAP-DUPE-34][], [GAP-DUPE-35][], [GAP-DUPE-36][], [GAP-DUPE-37][], [GAP-DUPE-38][], [GAP-DUPE-39][]

<a id="shutdown-dec-10"></a>
##### [DEC-10](target-state-architecture.md#dec-10) — Security and Access Owner

Company isolation and the applicable operation grant; not process adoption.

- **Shutdown:** [GAP-ACT-98][], [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-CONV-07][], [GAP-CUST-05][], [GAP-CUST-16][], [GAP-CUST-75][], [GAP-DUPE-07][], [GAP-DUPE-33][], [GAP-DUPE-36][], [GAP-LEAD-033][], [GAP-LEAD-070][]
- [GAP-LEAD-088][], [GAP-LEAD-100][], [GAP-LEAD-128][], [GAP-OUTC-08][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-27][], [GAP-PLAT-34][], [GAP-PLAT-36][]
- [GAP-PLAT-38][], [GAP-PLAT-41][], [GAP-PLAT-45][], [GAP-PLAT-58][], [GAP-PLAT-59][], [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-03][]
- [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][], [GAP-QUOTE-18][]
- [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][]
- [GAP-QUOTE-32][], [GAP-QUOTE-33][], [GAP-SCORE-45][], [GAP-VIS-012][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-056][], [GAP-VIS-057][]
- [GAP-VIS-070][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-090][], [GAP-VIS-091][]
- [GAP-VIS-094][], [GAP-VIS-105][], [GAP-VIS-110][], [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][]
- [GAP-VIS-191][], [GAP-VIS-192][]

- **Related only:** [GAP-ACT-02][], [GAP-ACT-08][], [GAP-ACT-09][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-42][], [GAP-ACT-49][], [GAP-ACT-50][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-71][]
- [GAP-ACT-72][], [GAP-ACT-74][], [GAP-ACT-87][], [GAP-ACT-89][], [GAP-ACT-96][], [GAP-ASGN-07][], [GAP-ASGN-13][], [GAP-ASGN-14][], [GAP-ASGN-33][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-51][]
- [GAP-ASGN-52][], [GAP-ASGN-53][], [GAP-ASGN-54][], [GAP-ASGN-55][], [GAP-ASGN-56][], [GAP-ASGN-59][], [GAP-ASGN-66][], [GAP-CONV-09][], [GAP-CONV-13][], [GAP-CONV-14][], [GAP-CONV-24][], [GAP-CUST-04][]
- [GAP-CUST-06][], [GAP-CUST-07][], [GAP-CUST-08][], [GAP-CUST-09][], [GAP-CUST-10][], [GAP-CUST-14][], [GAP-CUST-17][], [GAP-CUST-26][], [GAP-CUST-27][], [GAP-CUST-31][], [GAP-CUST-46][], [GAP-CUST-51][]
- [GAP-CUST-52][], [GAP-CUST-53][], [GAP-CUST-70][], [GAP-CUST-71][], [GAP-CUST-73][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-DUPE-08][], [GAP-DUPE-25][], [GAP-DUPE-27][], [GAP-DUPE-31][], [GAP-LEAD-006][]
- [GAP-LEAD-007][], [GAP-LEAD-008][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-019][], [GAP-LEAD-024][], [GAP-LEAD-025][]
- [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][], [GAP-LEAD-037][], [GAP-LEAD-039][]
- [GAP-LEAD-067][], [GAP-LEAD-079][], [GAP-LEAD-089][], [GAP-LEAD-091][], [GAP-LEAD-092][], [GAP-LEAD-093][], [GAP-LEAD-095][], [GAP-LEAD-096][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-104][], [GAP-LEAD-120][]
- [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-124][], [GAP-LEAD-125][], [GAP-LEAD-126][], [GAP-LEAD-127][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-132][], [GAP-LEAD-133][]
- [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-PLAT-01][], [GAP-PLAT-09][], [GAP-PLAT-117][], [GAP-PLAT-118][]
- [GAP-PLAT-127][], [GAP-PLAT-26][], [GAP-PLAT-31][], [GAP-PLAT-56][]
- [GAP-SCORE-19][], [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-SCORE-44][], [GAP-STAGE-07][], [GAP-STAGE-08][], [GAP-STAGE-20][], [GAP-VIS-004][], [GAP-VIS-005][]
- [GAP-VIS-006][], [GAP-VIS-010][], [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-022][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-039][]
- [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-051][], [GAP-VIS-055][], [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][]
- [GAP-VIS-072][], [GAP-VIS-073][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-076][], [GAP-VIS-078][], [GAP-VIS-101][], [GAP-VIS-102][], [GAP-VIS-121][], [GAP-VIS-124][], [GAP-VIS-125][], [GAP-VIS-126][]
- [GAP-VIS-146][], [GAP-VIS-147][], [GAP-VIS-154][], [GAP-VIS-167][]

<a id="shutdown-dec-11"></a>
##### [DEC-11](target-state-architecture.md#dec-11) — Sales Operations Manager

Partner portal, routing and grade policy separately, with Order owner for the order-driven grade trigger.

- **Shutdown:** [GAP-ACT-08][], [GAP-ACT-49][], [GAP-ACT-50][], [GAP-ASGN-13][], [GAP-ASGN-14][], [GAP-ASGN-47][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-ASGN-51][], [GAP-ASGN-52][], [GAP-ASGN-53][]
- [GAP-ASGN-54][], [GAP-ASGN-55][], [GAP-ASGN-56][], [GAP-ASGN-66][], [GAP-CONV-07][], [GAP-CONV-09][], [GAP-CONV-13][], [GAP-CONV-14][], [GAP-CONV-24][], [GAP-CUST-05][], [GAP-CUST-14][], [GAP-CUST-53][]
- [GAP-CUST-72][], [GAP-DUPE-36][], [GAP-LEAD-019][], [GAP-LEAD-091][], [GAP-LEAD-092][], [GAP-LEAD-093][], [GAP-LEAD-104][], [GAP-LEAD-132][], [GAP-PLAT-34][], [GAP-PLAT-38][], [GAP-QUOTE-28][], [GAP-STAGE-07][]
- [GAP-STAGE-08][], [GAP-STAGE-20][], [GAP-VIS-005][], [GAP-VIS-006][], [GAP-VIS-022][], [GAP-VIS-121][], [GAP-VIS-124][], [GAP-VIS-125][], [GAP-VIS-126][]

- **Related only:** [GAP-CUST-52][]

<a id="shutdown-dec-12"></a>
##### [DEC-12](target-state-architecture.md#dec-12) — Marketing Operations Manager

Independent channel and campaign choices; CRM seller and Website-only operations keep their scoped owners.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-95][]
- [GAP-ACT-96][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-77][], [GAP-DUPE-31][], [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][]
- [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][]
- [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-089][], [GAP-LEAD-096][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-126][], [GAP-LEAD-127][]
- [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-133][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][]
- [GAP-PLAT-118][], [GAP-PLAT-15][], [GAP-PLAT-24][], [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-35][], [GAP-PLAT-52][], [GAP-PLAT-59][], [GAP-PLAT-73][]
- [GAP-PLAT-74][], [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-QUOTE-08][], [GAP-VIS-012][], [GAP-VIS-023][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][]
- [GAP-VIS-029][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][]
- [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-076][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][]
- [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-PLAT-127][]

- **Related only:** [GAP-ACT-10][], [GAP-CUST-07][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-73][], [GAP-CUST-76][], [GAP-DUPE-08][], [GAP-DUPE-09][], [GAP-DUPE-10][]
- [GAP-DUPE-35][], [GAP-LEAD-008][], [GAP-LEAD-018][], [GAP-LEAD-021][], [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][], [GAP-LEAD-037][], [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][]
- [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][], [GAP-LEAD-058][], [GAP-LEAD-065][], [GAP-LEAD-067][], [GAP-LEAD-124][], [GAP-LEAD-125][], [GAP-LEAD-134][], [GAP-PLAT-25][], [GAP-PLAT-43][]
- [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][], [GAP-VIS-078][]

<a id="shutdown-dec-13"></a>
##### [DEC-13](target-state-architecture.md#dec-13) — Sales Order Process Owner; Sales Operations Manager for conversion and forecast basis; Security and Access Owner for derived-data access

Confirmation policy and amount effect; Sales Operations Manager for conversion/forecast and Security and Access Owner for derived-data access, not commercial approval.

- **Shutdown:** [GAP-LEAD-070][], [GAP-PLAT-17][], [GAP-QUOTE-05][], [GAP-QUOTE-22][], [GAP-QUOTE-28][], [GAP-QUOTE-35][], [GAP-SCORE-45][]

- **Related only:** [GAP-LEAD-104][]

<a id="shutdown-dec-14"></a>
##### [DEC-14](target-state-architecture.md#dec-14) — Security and Access Owner

Commercial, channel and service identity/grant scope and derived-data access; temporary rights only where selected.

- **Shutdown:** [GAP-ACT-97][], [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-75][], [GAP-DUPE-07][], [GAP-DUPE-33][], [GAP-LEAD-033][], [GAP-LEAD-070][], [GAP-LEAD-088][], [GAP-LEAD-100][]
- [GAP-LEAD-128][], [GAP-OUTC-08][], [GAP-OUTC-09][], [GAP-PLAT-01][], [GAP-PLAT-08][], [GAP-PLAT-09][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-111][]
- [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-15][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][]
- [GAP-PLAT-31][], [GAP-PLAT-34][], [GAP-PLAT-38][], [GAP-PLAT-41][], [GAP-PLAT-45][], [GAP-PLAT-56][], [GAP-PLAT-58][], [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-QUOTE-01][]
- [GAP-QUOTE-02][], [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][]
- [GAP-QUOTE-16][], [GAP-QUOTE-18][], [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-28][]
- [GAP-QUOTE-29][], [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][], [GAP-QUOTE-34][], [GAP-SCORE-45][], [GAP-VIS-070][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][]
- [GAP-VIS-085][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-090][], [GAP-VIS-091][], [GAP-VIS-191][], [GAP-VIS-192][]

- **Related only:** [GAP-ACT-96][], [GAP-CUST-02][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][]
- [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-110][], [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-127][], [GAP-PLAT-128][]
- [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-17][], [GAP-QUOTE-35][]
- [GAP-SCORE-44][], [GAP-VIS-010][], [GAP-VIS-012][], [GAP-VIS-024][], [GAP-VIS-026][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-080][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][]
- [GAP-VIS-189][]

<a id="shutdown-dec-15"></a>
##### [DEC-15](target-state-architecture.md#dec-15) — Integration Owner

Key, replay, mapping, retry and reconciliation contract for each selected exchange; evidence supply alone is not approval.

- **Shutdown:** [GAP-ACT-02][], [GAP-ACT-28][], [GAP-ACT-89][], [GAP-ACT-97][], [GAP-ASGN-07][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-077][], [GAP-LEAD-078][], [GAP-LEAD-096][], [GAP-LEAD-126][], [GAP-LEAD-133][]
- [GAP-PLAT-02][], [GAP-PLAT-08][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-117][], [GAP-PLAT-18][], [GAP-PLAT-20][], [GAP-PLAT-22][], [GAP-PLAT-27][]
- [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-32][], [GAP-PLAT-37][], [GAP-PLAT-56][], [GAP-PLAT-60][], [GAP-PLAT-75][], [GAP-QUOTE-19][], [GAP-QUOTE-25][], [GAP-QUOTE-30][]

- **Related only:** [GAP-ACT-11][], [GAP-ACT-96][], [GAP-ASGN-31][], [GAP-ASGN-58][], [GAP-CUST-02][], [GAP-CUST-16][], [GAP-CUST-46][], [GAP-CUST-51][], [GAP-CUST-64][], [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][]
- [GAP-DUPE-08][], [GAP-DUPE-10][], [GAP-LEAD-008][], [GAP-LEAD-009][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-022][], [GAP-LEAD-024][], [GAP-LEAD-025][]
- [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][], [GAP-LEAD-037][]
- [GAP-LEAD-039][], [GAP-LEAD-040][], [GAP-LEAD-041][], [GAP-LEAD-067][], [GAP-LEAD-089][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-124][], [GAP-LEAD-125][], [GAP-LEAD-127][]
- [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-132][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][]
- [GAP-LEAD-142][], [GAP-PLAT-09][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-110][], [GAP-PLAT-111][], [GAP-PLAT-112][], [GAP-PLAT-113][], [GAP-PLAT-114][]
- [GAP-PLAT-115][], [GAP-PLAT-116][], [GAP-PLAT-118][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-127][], [GAP-PLAT-128][]
- [GAP-PLAT-15][], [GAP-PLAT-24][], [GAP-PLAT-25][], [GAP-PLAT-26][], [GAP-PLAT-43][], [GAP-PLAT-59][], [GAP-QUOTE-06][]
- [GAP-QUOTE-07][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-17][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][]
- [GAP-QUOTE-35][], [GAP-SCORE-19][], [GAP-SCORE-44][], [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-027][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-086][], [GAP-VIS-087][]
- [GAP-VIS-090][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][]

<a id="shutdown-dec-16"></a>
##### [DEC-16](target-state-architecture.md#dec-16) — Sales Order Process Owner

Order linkage and individual sales-side project choices, with Project Delivery Owner on project scope as assigned.

- **Shutdown:** [GAP-DUPE-07][], [GAP-LEAD-100][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-QUOTE-03][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-17][], [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][]

- **Related only:** [GAP-DUPE-03][]

<a id="shutdown-dec-17"></a>
##### [DEC-17](target-state-architecture.md#dec-17) — Finance Process Owner

Finance authority and per-operation billing, settlement, ledger and fiscal decisions; not checkout, fulfilment or event policy.

- **Shutdown:** [GAP-CUST-08][], [GAP-CUST-29][], [GAP-CUST-77][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-107][], [GAP-PLAT-111][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-115][], [GAP-PLAT-116][]
- [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-18][], [GAP-PLAT-19][], [GAP-PLAT-22][], [GAP-PLAT-32][], [GAP-PLAT-56][], [GAP-PLAT-61][], [GAP-PLAT-70][]
- [GAP-PLAT-72][], [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-PLAT-127][]

- **Related only:** [GAP-PLAT-20][], [GAP-QUOTE-08][], [GAP-QUOTE-22][]

<a id="shutdown-dec-18"></a>
##### [DEC-18](target-state-architecture.md#dec-18) — Project Delivery Owner

Project authority and delivery-side fit or approved inputs by operation; Order and Finance owners retain their own decisions.

- **Shutdown:** [GAP-DUPE-03][], [GAP-DUPE-07][], [GAP-PLAT-19][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-112][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-17][], [GAP-QUOTE-31][], [GAP-QUOTE-32][]
- [GAP-QUOTE-33][]

<a id="shutdown-dec-19"></a>
##### [DEC-19](target-state-architecture.md#dec-19) — Marketing Operations Manager

Site, form, visit and directory disposition by operation; not authority for access grants.

- **Shutdown:** [GAP-ACT-10][], [GAP-ACT-20][], [GAP-ACT-75][], [GAP-ACT-88][], [GAP-ACT-98][], [GAP-ASGN-59][], [GAP-CUST-07][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-49][], [GAP-CUST-50][]
- [GAP-CUST-51][], [GAP-CUST-73][], [GAP-CUST-76][], [GAP-DUPE-08][], [GAP-DUPE-10][], [GAP-LEAD-008][], [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][], [GAP-LEAD-037][], [GAP-LEAD-067][], [GAP-LEAD-124][]
- [GAP-LEAD-125][], [GAP-LEAD-126][], [GAP-LEAD-134][], [GAP-PLAT-15][], [GAP-PLAT-24][], [GAP-PLAT-25][], [GAP-PLAT-35][], [GAP-PLAT-52][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][]
- [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][]

<a id="shutdown-dec-20"></a>
##### [DEC-20](target-state-architecture.md#dec-20) — Enterprise Architect with Finance Process Owner for rate policy

Reference and mapping authority; Finance Process Owner for ledger/rate policy and Marketing Operations Manager for attributed campaign scope where assigned.

- **Shutdown:** [GAP-ACT-81][], [GAP-ACT-97][], [GAP-ASGN-31][], [GAP-ASGN-58][], [GAP-DUPE-19][], [GAP-LEAD-022][], [GAP-LEAD-040][], [GAP-LEAD-041][], [GAP-PLAT-08][], [GAP-PLAT-18][], [GAP-PLAT-31][], [GAP-PLAT-32][]
- [GAP-PLAT-33][], [GAP-PLAT-103][], [GAP-PLAT-111][], [GAP-QUOTE-01][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-19][], [GAP-QUOTE-34][], [GAP-SCORE-19][], [GAP-SCORE-44][], [GAP-VIS-017][], [GAP-VIS-018][]
- [GAP-VIS-076][], [GAP-VIS-078][], [GAP-VIS-094][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][]

- **Related only:** [GAP-LEAD-067][]

<a id="shutdown-dec-21"></a>
##### [DEC-21](target-state-architecture.md#dec-21) — Security and Access Owner owns the cross-system decision, with Legal and Records Management for lawful exceptions and Finance Process Owner for financial records

Cross-system data disposition and privacy; Legal and Records Management only for lawful exceptions/holds, Finance Process Owner only for financial records, and domain owners only for their own records and reconciliation. This decision does not select or retire business operations.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-10][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][], [GAP-ACT-74][]
- [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-80][], [GAP-ACT-81][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-95][], [GAP-ACT-96][], [GAP-ACT-97][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-30][]
- [GAP-ASGN-33][], [GAP-ASGN-59][], [GAP-CONV-07][], [GAP-CONV-08][], [GAP-CONV-10][], [GAP-CUST-05][], [GAP-CUST-08][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-26][], [GAP-CUST-27][], [GAP-CUST-29][]
- [GAP-CUST-31][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-73][], [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-DUPE-03][]
- [GAP-DUPE-07][], [GAP-DUPE-08][], [GAP-DUPE-10][], [GAP-DUPE-25][], [GAP-DUPE-31][], [GAP-DUPE-33][], [GAP-DUPE-36][], [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][]
- [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][]
- [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-035][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-087][], [GAP-LEAD-088][], [GAP-LEAD-089][], [GAP-LEAD-095][], [GAP-LEAD-096][], [GAP-LEAD-097][], [GAP-LEAD-098][]
- [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-126][], [GAP-LEAD-127][], [GAP-LEAD-128][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-132][], [GAP-LEAD-133][]
- [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-OUTC-09][], [GAP-OUTC-10][], [GAP-OUTC-11][]
- [GAP-PLAT-02][], [GAP-PLAT-102][], [GAP-PLAT-104][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-110][], [GAP-PLAT-111][], [GAP-PLAT-112][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-115][]
- [GAP-PLAT-116][], [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-14][], [GAP-PLAT-15][], [GAP-PLAT-19][], [GAP-PLAT-21][], [GAP-PLAT-22][], [GAP-PLAT-23][]
- [GAP-PLAT-25][], [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-34][], [GAP-PLAT-35][], [GAP-PLAT-36][], [GAP-PLAT-37][], [GAP-PLAT-40][], [GAP-PLAT-41][]
- [GAP-PLAT-45][], [GAP-PLAT-46][], [GAP-PLAT-47][], [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-53][], [GAP-PLAT-54][], [GAP-PLAT-56][], [GAP-PLAT-59][], [GAP-PLAT-61][]
- [GAP-PLAT-62][], [GAP-PLAT-63][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][], [GAP-PLAT-70][], [GAP-PLAT-71][], [GAP-PLAT-72][], [GAP-PLAT-73][]
- [GAP-PLAT-74][], [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-08][], [GAP-QUOTE-13][], [GAP-QUOTE-17][], [GAP-QUOTE-24][], [GAP-QUOTE-25][]
- [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-SCORE-21][], [GAP-SCORE-22][], [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-VIS-004][], [GAP-VIS-010][], [GAP-VIS-012][], [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-023][]
- [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][]
- [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-055][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-058][]
- [GAP-VIS-059][], [GAP-VIS-060][], [GAP-VIS-070][], [GAP-VIS-072][], [GAP-VIS-073][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-076][], [GAP-VIS-078][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-090][]
- [GAP-VIS-094][], [GAP-VIS-105][], [GAP-VIS-106][], [GAP-VIS-110][], [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][], [GAP-VIS-124][], [GAP-VIS-167][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][]
- [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][]
- [GAP-VIS-190][], [GAP-VIS-191][], [GAP-VIS-192][], [GAP-PLAT-127][], [GAP-PLAT-128][]

- **Related only:** [GAP-VIS-085][]

<a id="shutdown-dec-22"></a>
##### [DEC-22](target-state-architecture.md#dec-22) — Enterprise Architect

Direct cutover versus a justified bounded wave and estate shutdown sequencing. Approve a temporary operation only if the wave needs it; a final replacement with a predecessor reference does not require a bridge or a separate wave decision.

- **Shutdown:** [GAP-ACT-16][], [GAP-ACT-96][], [GAP-ACT-97][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-30][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-46][], [GAP-CUST-51][], [GAP-CUST-75][], [GAP-CUST-76][]
- [GAP-DUPE-08][], [GAP-DUPE-10][], [GAP-DUPE-31][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-024][], [GAP-LEAD-033][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-120][]
- [GAP-LEAD-126][], [GAP-LEAD-127][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-132][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][]
- [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-PLAT-08][], [GAP-PLAT-09][], [GAP-PLAT-10][], [GAP-PLAT-15][], [GAP-PLAT-22][], [GAP-PLAT-26][], [GAP-PLAT-28][], [GAP-PLAT-57][]
- [GAP-PLAT-59][], [GAP-PLAT-72][], [GAP-PLAT-74][], [GAP-PLAT-78][], [GAP-PLAT-100][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][]
- [GAP-SCORE-44][], [GAP-VIS-012][], [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-023][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-030][]
- [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][]
- [GAP-VIS-046][], [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-175][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][]
- [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][]

- **Related only:** [GAP-ASGN-31][], [GAP-ASGN-58][], [GAP-CUST-08][], [GAP-CUST-49][], [GAP-CUST-73][], [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-018][], [GAP-LEAD-022][], [GAP-LEAD-035][], [GAP-LEAD-040][], [GAP-LEAD-041][]
- [GAP-LEAD-067][], [GAP-LEAD-104][], [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][], [GAP-QUOTE-12][]
- [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][], [GAP-QUOTE-18][], [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-25][]
- [GAP-QUOTE-26][], [GAP-QUOTE-35][], [GAP-VIS-080][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-091][], [GAP-VIS-124][]

<a id="shutdown-dec-23"></a>
##### [DEC-23](target-state-architecture.md#dec-23) — Enterprise Architect with accountable process owner per app

Inventory and assignment of the estate; each accountable process owner approves only the use or retirement of their app.

- **Shutdown:** [GAP-PLAT-11][], [GAP-PLAT-19][], [GAP-PLAT-21][], [GAP-PLAT-23][], [GAP-PLAT-46][], [GAP-PLAT-47][], [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-52][], [GAP-PLAT-53][]
- [GAP-PLAT-54][], [GAP-PLAT-55][], [GAP-PLAT-62][], [GAP-PLAT-63][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][], [GAP-PLAT-70][], [GAP-PLAT-71][]
- [GAP-PLAT-72][], [GAP-PLAT-73][], [GAP-PLAT-74][], [GAP-VIS-070][], [GAP-VIS-191][], [GAP-VIS-192][]

<a id="shutdown-dec-24"></a>
##### [DEC-24](target-state-architecture.md#dec-24) — Enterprise Architect with fulfilment and procurement process owners identified in INP-13

Fulfilment and procurement adoption by affected domain; route the delivered-quantity rule and the Order-to-purchase trigger separately.

- **Shutdown:** [GAP-PLAT-20][], [GAP-PLAT-21][], [GAP-PLAT-46][], [GAP-PLAT-62][], [GAP-PLAT-71][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-115][], [GAP-PLAT-116][], [GAP-QUOTE-35][]

<a id="shutdown-dec-25"></a>
##### [DEC-25](target-state-architecture.md#dec-25) — Sales Order Process Owner with retail/eCommerce process owner identified in INP-13

Commerce by affected function with the retail/eCommerce or retail process owner; Finance owns settlement, Security owns grants and Integration owns each selected contract.

- **Shutdown:** [GAP-ASGN-32][], [GAP-ASGN-33][], [GAP-CUST-77][], [GAP-PLAT-110][], [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-18][], [GAP-PLAT-22][], [GAP-PLAT-23][], [GAP-PLAT-47][], [GAP-PLAT-63][], [GAP-PLAT-72][]
- [GAP-VIS-004][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-090][], [GAP-PLAT-127][]

- **Related only:** [GAP-PLAT-20][]

<a id="shutdown-dec-26"></a>
##### [DEC-26](target-state-architecture.md#dec-26) — Enterprise Architect; Security and Access Owner for access; Integration Owner for endpoints and jobs

Shared-service replacement and contractual exit; Security and Access Owner for access; Integration Owner only for endpoints, jobs and affected contracts.

- **Shutdown:** [GAP-ACT-02][], [GAP-ACT-28][], [GAP-ACT-42][], [GAP-ACT-52][], [GAP-ACT-89][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-DUPE-10][], [GAP-DUPE-27][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-012][]
- [GAP-LEAD-024][], [GAP-LEAD-077][], [GAP-LEAD-078][], [GAP-LEAD-096][], [GAP-LEAD-120][], [GAP-LEAD-131][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-OUTC-09][], [GAP-PLAT-01][], [GAP-PLAT-02][], [GAP-PLAT-09][]
- [GAP-PLAT-15][], [GAP-PLAT-28][], [GAP-PLAT-37][], [GAP-PLAT-38][], [GAP-PLAT-39][], [GAP-PLAT-40][], [GAP-PLAT-42][], [GAP-PLAT-43][], [GAP-PLAT-44][], [GAP-PLAT-45][], [GAP-PLAT-60][], [GAP-PLAT-74][]
- [GAP-PLAT-75][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-VIS-023][], [GAP-VIS-101][], [GAP-VIS-102][], [GAP-VIS-146][], [GAP-VIS-147][], [GAP-VIS-175][]

<a id="shutdown-dec-27"></a>
##### [DEC-27](target-state-architecture.md#dec-27) — Sales Operations Manager for CRM effects; Marketing Operations Manager for channels; Customer Data Steward for enrichment

Operation-specific retirement or successor choice; see split routes below. Citation alone does not require all three approvers.

**Customer Data Steward — enrichment behavior.**

- **Shutdown:** [GAP-ACT-21][], [GAP-CUST-10][], [GAP-CUST-12][], [GAP-CUST-54][], [GAP-CUST-55][], [GAP-CUST-56][], [GAP-CUST-57][], [GAP-CUST-58][], [GAP-CUST-59][], [GAP-CUST-60][], [GAP-CUST-61][], [GAP-CUST-62][]
- [GAP-CUST-63][], [GAP-CUST-64][], [GAP-DUPE-38][], [GAP-LEAD-105][]

**Marketing Operations Manager — channel, prospect and reveal choices; Sales Operations Manager separately for CRM-recipient or reporting policy where named.**

- **Shutdown:** [GAP-ACT-10][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-88][], [GAP-ACT-95][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-50][], [GAP-CUST-51][]
- [GAP-DUPE-09][], [GAP-DUPE-10][], [GAP-DUPE-31][], [GAP-DUPE-34][], [GAP-DUPE-35][], [GAP-LEAD-017][], [GAP-LEAD-018][], [GAP-LEAD-021][], [GAP-LEAD-042][], [GAP-LEAD-043][], [GAP-LEAD-044][], [GAP-LEAD-045][]
- [GAP-LEAD-046][], [GAP-LEAD-047][], [GAP-LEAD-048][], [GAP-LEAD-049][], [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][]
- [GAP-LEAD-058][], [GAP-LEAD-065][], [GAP-LEAD-096][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-43][], [GAP-PLAT-75][], [GAP-VIS-023][], [GAP-VIS-036][], [GAP-VIS-037][]
- [GAP-VIS-038][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-078][], [GAP-VIS-175][], [GAP-VIS-176][]
- [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][]

- **Related only:** [GAP-VIS-030][], [GAP-VIS-031][]

**Related operation only — preserve the separate duplicate, Order/project or Integration Owner contract decision; DEC-27 does not approve it.**

- **Shutdown:** [GAP-DUPE-03][], [GAP-PLAT-02][], [GAP-VIS-154][]

**Sales Operations Manager — CRM effects, reporting, seller texting, signed actions and shortage notices only; specialist access and contract decisions remain separate.**

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][], [GAP-ACT-74][], [GAP-ACT-80][], [GAP-ACT-87][], [GAP-ACT-98][], [GAP-ASGN-08][], [GAP-ASGN-36][], [GAP-ASGN-45][], [GAP-ASGN-64][]
- [GAP-CONV-05][], [GAP-CONV-08][], [GAP-CONV-10][], [GAP-CONV-11][], [GAP-CUST-06][], [GAP-CUST-26][], [GAP-CUST-27][], [GAP-CUST-31][], [GAP-DUPE-32][], [GAP-LEAD-061][], [GAP-LEAD-062][], [GAP-LEAD-066][]
- [GAP-LEAD-079][], [GAP-LEAD-087][], [GAP-LEAD-095][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-099][], [GAP-LEAD-102][], [GAP-LEAD-103][], [GAP-OUTC-09][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-OUTC-13][]
- [GAP-OUTC-19][], [GAP-PLAT-38][], [GAP-SCORE-20][], [GAP-SCORE-21][], [GAP-SCORE-22][], [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-STAGE-21][], [GAP-VIS-010][], [GAP-VIS-055][], [GAP-VIS-056][], [GAP-VIS-057][]
- [GAP-VIS-072][], [GAP-VIS-073][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-106][], [GAP-VIS-110][], [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][], [GAP-VIS-190][]

- **Related only:** [GAP-PLAT-42][]

<a id="shutdown-dec-28"></a>
##### [DEC-28](target-state-architecture.md#dec-28) — Enterprise Architect with HR and facilities process owners identified in INP-13

Workforce and facilities by affected function with its identified HR, expense, recruiting or facilities owner.

- **Shutdown:** [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][]

<a id="shutdown-dec-29"></a>
##### [DEC-29](target-state-architecture.md#dec-29) — Enterprise Architect with learning and workplace service owners identified in INP-13

Learning/personal work/collaboration by affected service with its learning or workplace service owner.

- **Shutdown:** [GAP-CUST-35][], [GAP-PLAT-14][], [GAP-PLAT-36][], [GAP-PLAT-53][], [GAP-PLAT-54][]

<a id="shutdown-dependencies"></a>
#### Dependency groups

Use the [owning architecture register](target-state-architecture.md#dependency-register) for the decision, closure evidence and named scope.

<a id="shutdown-ret-01"></a>
##### [RET-01](target-state-architecture.md#ret-01) — Sales Operations Manager

CRM lifecycle and activities.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-87][], [GAP-ASGN-08][], [GAP-ASGN-36][], [GAP-ASGN-45][], [GAP-ASGN-64][], [GAP-CONV-02][], [GAP-CONV-05][], [GAP-CONV-08][], [GAP-CONV-11][], [GAP-CUST-31][], [GAP-DUPE-03][]
- [GAP-DUPE-25][], [GAP-DUPE-31][], [GAP-DUPE-32][], [GAP-DUPE-33][], [GAP-LEAD-061][], [GAP-LEAD-062][], [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-079][], [GAP-LEAD-087][], [GAP-LEAD-102][], [GAP-OUTC-09][]
- [GAP-OUTC-13][], [GAP-OUTC-19][], [GAP-PLAT-57][], [GAP-SCORE-20][], [GAP-VIS-055][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-105][], [GAP-VIS-106][], [GAP-VIS-110][]
- [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][], [GAP-VIS-190][]

<a id="shutdown-ret-02"></a>
##### [RET-02](target-state-architecture.md#ret-02) — Customer Data Steward

Customer identity and Contacts.

- **Shutdown:** [GAP-CUST-02][], [GAP-CUST-04][], [GAP-CUST-06][], [GAP-CUST-08][], [GAP-CUST-09][], [GAP-CUST-26][], [GAP-CUST-27][], [GAP-CUST-29][], [GAP-CUST-31][], [GAP-CUST-35][], [GAP-CUST-48][], [GAP-CUST-52][]
- [GAP-CUST-70][], [GAP-CUST-71][], [GAP-CUST-75][], [GAP-PLAT-18][], [GAP-PLAT-103][], [GAP-QUOTE-02][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-20][], [GAP-QUOTE-25][], [GAP-VIS-051][]
- [GAP-VIS-080][]

<a id="shutdown-ret-03"></a>
##### [RET-03](target-state-architecture.md#ret-03) — Sales Order Process Owner

Quotations and Orders.

- **Shutdown:** [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-CUST-16][], [GAP-DUPE-07][], [GAP-DUPE-33][], [GAP-LEAD-033][], [GAP-LEAD-070][], [GAP-LEAD-100][], [GAP-OUTC-08][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-102][]
- [GAP-PLAT-104][], [GAP-PLAT-111][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-56][], [GAP-PLAT-58][], [GAP-QUOTE-01][], [GAP-QUOTE-02][]
- [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][]
- [GAP-QUOTE-18][], [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][]
- [GAP-QUOTE-30][], [GAP-QUOTE-32][], [GAP-QUOTE-33][], [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-SCORE-45][], [GAP-VIS-070][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][], [GAP-VIS-085][]
- [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-090][], [GAP-VIS-091][], [GAP-VIS-191][], [GAP-PLAT-128][]

<a id="shutdown-ret-04"></a>
##### [RET-04](target-state-architecture.md#ret-04) — Sales Order Process Owner

Product catalog and pricing.

- **Shutdown:** [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-122][], [GAP-PLAT-16][], [GAP-PLAT-58][], [GAP-QUOTE-01][], [GAP-QUOTE-27][], [GAP-VIS-192][]

<a id="shutdown-ret-05"></a>
##### [RET-05](target-state-architecture.md#ret-05) — Finance Process Owner

Finance, invoices and payments.

- **Shutdown:** [GAP-CUST-04][], [GAP-CUST-08][], [GAP-CUST-29][], [GAP-CUST-71][], [GAP-CUST-75][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-111][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-117][]
- [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-18][], [GAP-PLAT-56][], [GAP-PLAT-61][], [GAP-PLAT-70][], [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-VIS-088][], [GAP-VIS-089][]

<a id="shutdown-ret-06"></a>
##### [RET-06](target-state-architecture.md#ret-06) — Project Delivery Owner; Sales Order Process Owner for quotation link policy

Project work and rebilling. Sales Order Process Owner only for quotation/link and separately assigned Order-trigger policy.

- **Shutdown:** [GAP-DUPE-03][], [GAP-DUPE-07][], [GAP-PLAT-19][], [GAP-PLAT-100][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-112][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-17][], [GAP-QUOTE-31][]
- [GAP-QUOTE-32][], [GAP-QUOTE-33][]

<a id="shutdown-ret-07"></a>
##### [RET-07](target-state-architecture.md#ret-07) — Enterprise Architect with fulfilment process owner

Fulfilment, stock and carriers.

- **Shutdown:** [GAP-PLAT-20][], [GAP-PLAT-71][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-116][], [GAP-QUOTE-35][]

<a id="shutdown-ret-08"></a>
##### [RET-08](target-state-architecture.md#ret-08) — Enterprise Architect with procurement process owner

Procurement and commitments.

- **Shutdown:** [GAP-PLAT-21][], [GAP-PLAT-115][]

<a id="shutdown-ret-09"></a>
##### [RET-09](target-state-architecture.md#ret-09) — Sales Order Process Owner

Storefront, tender and dispatch.

- **Shutdown:** [GAP-CUST-77][], [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-22][], [GAP-PLAT-72][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-PLAT-127][]

- **Related only:** [GAP-PLAT-20][], [GAP-PLAT-71][]

<a id="shutdown-ret-10"></a>
##### [RET-10](target-state-architecture.md#ret-10) — Sales Order Process Owner

Loyalty obligations.

- **Shutdown:** [GAP-PLAT-23][], [GAP-PLAT-110][]

<a id="shutdown-ret-11"></a>
##### [RET-11](target-state-architecture.md#ret-11) — Marketing Operations Manager

Website forms and files.

- **Shutdown:** [GAP-ASGN-59][], [GAP-CUST-07][], [GAP-CUST-76][], [GAP-LEAD-008][], [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][], [GAP-LEAD-037][], [GAP-LEAD-067][], [GAP-LEAD-124][], [GAP-LEAD-125][], [GAP-LEAD-126][]
- [GAP-PLAT-24][]

<a id="shutdown-ret-12"></a>
##### [RET-12](target-state-architecture.md#ret-12) — Marketing Operations Manager

Website visits.

- **Shutdown:** [GAP-ACT-10][], [GAP-ACT-20][], [GAP-ACT-75][], [GAP-ACT-88][], [GAP-ACT-98][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-73][]
- [GAP-CUST-76][], [GAP-DUPE-08][], [GAP-DUPE-10][], [GAP-LEAD-035][], [GAP-LEAD-126][], [GAP-LEAD-134][], [GAP-PLAT-15][], [GAP-PLAT-25][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][]
- [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][]

<a id="shutdown-ret-13"></a>
##### [RET-13](target-state-architecture.md#ret-13) — Marketing Operations Manager; Security and Access Owner for participant access

Chat and participants. Security and Access Owner only for the affected access/participant operation, not channel adoption.

- **Shutdown:** [GAP-ACT-16][], [GAP-ASGN-07][], [GAP-CUST-17][], [GAP-DUPE-31][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-127][], [GAP-LEAD-129][], [GAP-LEAD-135][]
- [GAP-LEAD-136][], [GAP-PLAT-15][], [GAP-PLAT-26][], [GAP-PLAT-59][], [GAP-VIS-012][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-180][]
- [GAP-VIS-181][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][]

<a id="shutdown-ret-14"></a>
##### [RET-14](target-state-architecture.md#ret-14) — Marketing Operations Manager

Events and registrations.

- **Shutdown:** [GAP-CUST-16][], [GAP-CUST-77][], [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][]
- [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-089][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-130][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][]
- [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-PLAT-118][], [GAP-PLAT-15][], [GAP-PLAT-27][], [GAP-PLAT-73][], [GAP-PLAT-77][], [GAP-QUOTE-08][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][]
- [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-PLAT-127][]

<a id="shutdown-ret-15"></a>
##### [RET-15](target-state-architecture.md#ret-15) — Marketing Operations Manager

Surveys.

- **Shutdown:** [GAP-LEAD-012][], [GAP-LEAD-024][], [GAP-LEAD-120][], [GAP-LEAD-131][], [GAP-PLAT-15][], [GAP-PLAT-28][], [GAP-PLAT-74][], [GAP-PLAT-78][], [GAP-VIS-023][], [GAP-VIS-175][]

<a id="shutdown-ret-16"></a>
##### [RET-16](target-state-architecture.md#ret-16) — Marketing Operations Manager

Campaign email and replies.

- **Shutdown:** [GAP-ACT-11][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-76][], [GAP-ACT-96][], [GAP-LEAD-096][], [GAP-LEAD-133][], [GAP-PLAT-15][], [GAP-PLAT-29][], [GAP-PLAT-75][], [GAP-VIS-076][], [GAP-VIS-182][]
- [GAP-VIS-183][]

<a id="shutdown-ret-17"></a>
##### [RET-17](target-state-architecture.md#ret-17) — Marketing Operations Manager

SMS and Website messaging. Marketing leads marketing and Website-only sends; Sales Operations Manager decides CRM sends and CRM recipient policy; Security owns consent/access approvals.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-20][], [GAP-ACT-70][], [GAP-ACT-75][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-95][], [GAP-ACT-96][], [GAP-PLAT-15][], [GAP-PLAT-30][], [GAP-VIS-056][], [GAP-VIS-057][]
- [GAP-VIS-190][]

<a id="shutdown-ret-18"></a>
##### [RET-18](target-state-architecture.md#ret-18) — Sales Operations Manager

Digests and goals.

- **Shutdown:** [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][], [GAP-ACT-74][], [GAP-ACT-80][], [GAP-CONV-10][], [GAP-LEAD-095][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-099][], [GAP-OUTC-10][], [GAP-OUTC-11][]
- [GAP-VIS-072][], [GAP-VIS-073][]

<a id="shutdown-ret-19"></a>
##### [RET-19](target-state-architecture.md#ret-19) — Enterprise Architect with Security and Access Owner for access

Company, seller, team and currency codes. Security and Access Owner approves access, not reference authority.

- **Shutdown:** [GAP-ACT-97][], [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-ASGN-58][], [GAP-PLAT-08][], [GAP-PLAT-15][], [GAP-PLAT-31][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-SCORE-19][], [GAP-SCORE-44][], [GAP-VIS-094][]

<a id="shutdown-ret-20"></a>
##### [RET-20](target-state-architecture.md#ret-20) — Finance Process Owner with Enterprise Architect

Financial exchange rates.

- **Shutdown:** [GAP-ACT-97][], [GAP-PLAT-08][], [GAP-PLAT-15][], [GAP-PLAT-32][], [GAP-PLAT-111][], [GAP-QUOTE-34][], [GAP-SCORE-19][], [GAP-SCORE-44][]

<a id="shutdown-ret-21"></a>
##### [RET-21](target-state-architecture.md#ret-21) — Enterprise Architect with Marketing Operations Manager

Tags and attribution.

- **Shutdown:** [GAP-ACT-81][], [GAP-ACT-97][], [GAP-DUPE-19][], [GAP-LEAD-022][], [GAP-LEAD-040][], [GAP-LEAD-041][], [GAP-PLAT-08][], [GAP-PLAT-15][], [GAP-PLAT-33][], [GAP-QUOTE-19][], [GAP-VIS-017][], [GAP-VIS-018][]
- [GAP-VIS-076][], [GAP-VIS-078][]

<a id="shutdown-ret-22"></a>
##### [RET-22](target-state-architecture.md#ret-22) — Sales Operations Manager

Partner CRM access and grade.

- **Shutdown:** [GAP-ACT-08][], [GAP-ACT-49][], [GAP-ACT-50][], [GAP-ASGN-13][], [GAP-ASGN-14][], [GAP-ASGN-47][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-ASGN-51][], [GAP-ASGN-52][], [GAP-ASGN-53][]
- [GAP-ASGN-54][], [GAP-ASGN-55][], [GAP-ASGN-56][], [GAP-ASGN-66][], [GAP-CONV-07][], [GAP-CONV-09][], [GAP-CONV-13][], [GAP-CONV-14][], [GAP-CONV-24][], [GAP-CUST-05][], [GAP-CUST-14][], [GAP-CUST-53][]
- [GAP-CUST-72][], [GAP-DUPE-36][], [GAP-LEAD-019][], [GAP-LEAD-091][], [GAP-LEAD-092][], [GAP-LEAD-093][], [GAP-LEAD-104][], [GAP-LEAD-132][], [GAP-PLAT-34][], [GAP-PLAT-38][], [GAP-QUOTE-28][], [GAP-STAGE-07][]
- [GAP-STAGE-08][], [GAP-STAGE-20][], [GAP-VIS-005][], [GAP-VIS-006][], [GAP-VIS-022][], [GAP-VIS-121][], [GAP-VIS-124][], [GAP-VIS-125][], [GAP-VIS-126][]

<a id="shutdown-ret-23"></a>
##### [RET-23](target-state-architecture.md#ret-23) — Marketing Operations Manager

Public directories.

- **Shutdown:** [GAP-PLAT-35][]

<a id="shutdown-ret-24"></a>
##### [RET-24](target-state-architecture.md#ret-24) — Security and Access Owner with Sales Operations Manager

Calendars and connectors. Calendar owners and Sales Operations Manager decide scheduling behavior; Security owns privacy and revocation.

- **Shutdown:** [GAP-ACT-42][], [GAP-ACT-52][], [GAP-DUPE-27][], [GAP-PLAT-01][], [GAP-VIS-101][], [GAP-VIS-102][], [GAP-VIS-146][], [GAP-VIS-147][]

<a id="shutdown-ret-25"></a>
##### [RET-25](target-state-architecture.md#ret-25) — Enterprise Architect with workplace service owner

Collaboration and Mail activity types.

- **Shutdown:** [GAP-CUST-31][], [GAP-LEAD-087][], [GAP-PLAT-14][], [GAP-PLAT-36][]

<a id="shutdown-ret-26"></a>
##### [RET-26](target-state-architecture.md#ret-26) — Integration Owner

Mail gateway and aliases.

- **Shutdown:** [GAP-ACT-02][], [GAP-ACT-28][], [GAP-ACT-89][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-077][], [GAP-LEAD-078][], [GAP-LEAD-096][], [GAP-LEAD-133][], [GAP-PLAT-37][]
- [GAP-PLAT-60][], [GAP-PLAT-75][]

<a id="shutdown-ret-27"></a>
##### [RET-27](target-state-architecture.md#ret-27) — Security and Access Owner

Accounts, portal and service grants.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-87][], [GAP-CUST-75][], [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-102][], [GAP-OUTC-09][], [GAP-PLAT-02][], [GAP-PLAT-09][], [GAP-PLAT-15][], [GAP-PLAT-38][], [GAP-PLAT-59][]
- [GAP-PLAT-100][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-QUOTE-29][], [GAP-VIS-012][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-056][]
- [GAP-VIS-057][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][]

<a id="shutdown-ret-28"></a>
##### [RET-28](target-state-architecture.md#ret-28) — Integration Owner with Security and Access Owner

Jobs, actions and webhooks.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-87][], [GAP-ACT-98][], [GAP-ASGN-08][], [GAP-ASGN-45][], [GAP-ASGN-64][], [GAP-CONV-08][], [GAP-LEAD-103][], [GAP-LEAD-134][], [GAP-OUTC-09][], [GAP-PLAT-02][], [GAP-PLAT-38][]
- [GAP-PLAT-39][], [GAP-PLAT-60][], [GAP-SCORE-21][], [GAP-SCORE-22][], [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-STAGE-21][], [GAP-VIS-010][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-106][], [GAP-VIS-115][]
- [GAP-VIS-154][]

<a id="shutdown-ret-29"></a>
##### [RET-29](target-state-architecture.md#ret-29) — Security and Access Owner

Recycle, retention and purge.

- **Shutdown:** [GAP-PLAT-40][], [GAP-PLAT-45][], [GAP-PLAT-79][], [GAP-VIS-167][]

<a id="shutdown-ret-30"></a>
##### [RET-30](target-state-architecture.md#ret-30) — Security and Access Owner with domain owners

Files, documents and links.

- **Shutdown:** [GAP-LEAD-088][], [GAP-LEAD-128][], [GAP-PLAT-41][], [GAP-PLAT-45][], [GAP-PLAT-79][]

<a id="shutdown-ret-31"></a>
##### [RET-31](target-state-architecture.md#ret-31) — Enterprise Architect with report owners

Reports, schedules and exports.

- **Shutdown:** [GAP-ACT-74][], [GAP-LEAD-095][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-PLAT-42][]

<a id="shutdown-ret-32"></a>
##### [RET-32](target-state-architecture.md#ret-32) — Marketing Operations Manager for prospect/reveal; Customer Data Steward for enrichment; Sales Operations Manager for geocoding

Providers and credits. Apply the owner by provider operation; Integration exit and credits/usage evidence are not business approval.

- **Shutdown:** [GAP-ACT-21][], [GAP-ACT-98][], [GAP-ASGN-47][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-CUST-10][], [GAP-CUST-12][], [GAP-CUST-14][], [GAP-CUST-54][], [GAP-CUST-55][], [GAP-CUST-56][]
- [GAP-CUST-57][], [GAP-CUST-58][], [GAP-CUST-59][], [GAP-CUST-60][], [GAP-CUST-61][], [GAP-CUST-62][], [GAP-CUST-63][], [GAP-CUST-64][], [GAP-CUST-72][], [GAP-DUPE-09][], [GAP-DUPE-10][], [GAP-DUPE-34][]
- [GAP-DUPE-35][], [GAP-DUPE-38][], [GAP-LEAD-017][], [GAP-LEAD-018][], [GAP-LEAD-021][], [GAP-LEAD-042][], [GAP-LEAD-043][], [GAP-LEAD-044][], [GAP-LEAD-045][], [GAP-LEAD-046][], [GAP-LEAD-047][], [GAP-LEAD-048][]
- [GAP-LEAD-049][], [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][], [GAP-LEAD-058][], [GAP-LEAD-105][], [GAP-LEAD-134][]
- [GAP-PLAT-43][], [GAP-VIS-036][], [GAP-VIS-037][], [GAP-VIS-038][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][]

<a id="shutdown-ret-33"></a>
##### [RET-33](target-state-architecture.md#ret-33) — Enterprise Architect

Hosting, backups and supplier exit.

- **Shutdown:** [GAP-PLAT-44][], [GAP-PLAT-45][], [GAP-PLAT-57][], [GAP-PLAT-79][]

<a id="shutdown-ret-34"></a>
##### [RET-34](target-state-architecture.md#ret-34) — Security and Access Owner with Finance Process Owner

Records and copies. Finance scope is limited to financial records.

- **Shutdown:** [GAP-LEAD-087][], [GAP-PLAT-45][], [GAP-PLAT-61][], [GAP-PLAT-79][], [GAP-QUOTE-24][], [GAP-QUOTE-25][]

<a id="shutdown-ret-35"></a>
##### [RET-35](target-state-architecture.md#ret-35) — Enterprise Architect with manufacturing and repair process owners

Manufacturing and repair.

- **Shutdown:** [GAP-PLAT-46][], [GAP-PLAT-62][]

<a id="shutdown-ret-36"></a>
##### [RET-36](target-state-architecture.md#ret-36) — Sales Order Process Owner with retail process owner

Retail/restaurant POS and kiosk.

- **Shutdown:** [GAP-ASGN-32][], [GAP-ASGN-33][], [GAP-PLAT-47][], [GAP-PLAT-63][], [GAP-VIS-004][], [GAP-VIS-090][]

<a id="shutdown-ret-37"></a>
##### [RET-37](target-state-architecture.md#ret-37) — Enterprise Architect with HR process owner

Workforce data.

- **Shutdown:** [GAP-PLAT-48][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][]

<a id="shutdown-ret-38"></a>
##### [RET-38](target-state-architecture.md#ret-38) — Enterprise Architect with expense process owner

Expenses.

- **Shutdown:** [GAP-PLAT-49][]

<a id="shutdown-ret-39"></a>
##### [RET-39](target-state-architecture.md#ret-39) — Enterprise Architect with recruiting process owner

Recruiting.

- **Shutdown:** [GAP-PLAT-50][], [GAP-PLAT-67][]

<a id="shutdown-ret-40"></a>
##### [RET-40](target-state-architecture.md#ret-40) — Enterprise Architect with facilities process owner

Facilities and services.

- **Shutdown:** [GAP-PLAT-51][], [GAP-PLAT-68][], [GAP-PLAT-69][]

<a id="shutdown-ret-41"></a>
##### [RET-41](target-state-architecture.md#ret-41) — Marketing Operations Manager

Tracked cards.

- **Shutdown:** [GAP-PLAT-52][]

<a id="shutdown-ret-42"></a>
##### [RET-42](target-state-architecture.md#ret-42) — Enterprise Architect with workplace service owner

Personal work.

- **Shutdown:** [GAP-PLAT-53][]

<a id="shutdown-ret-43"></a>
##### [RET-43](target-state-architecture.md#ret-43) — Enterprise Architect with learning process owner

Learning.

- **Shutdown:** [GAP-CUST-35][], [GAP-PLAT-54][]

<a id="shutdown-ret-44"></a>
##### [RET-44](target-state-architecture.md#ret-44) — Enterprise Architect routes each to accountable process owner

Unconfirmed deployments and extensions.

- **Shutdown:** [GAP-PLAT-11][], [GAP-PLAT-55][], [GAP-PLAT-57][]

<a id="shutdown-blockers"></a>
#### Blocker groups

Use the [owning architecture register](target-state-architecture.md#blocker-register) for the decision, closure evidence and named scope.

<a id="shutdown-blk-01"></a>
##### [BLK-01](target-state-architecture.md#blk-01) — Enterprise Architect with domain owners

Estate inventory and ownership.

- **Shutdown:** [GAP-PLAT-11][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-19][], [GAP-PLAT-20][], [GAP-PLAT-21][], [GAP-PLAT-22][], [GAP-PLAT-23][], [GAP-PLAT-24][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][]
- [GAP-PLAT-30][], [GAP-PLAT-31][], [GAP-PLAT-32][], [GAP-PLAT-34][], [GAP-PLAT-35][], [GAP-PLAT-36][], [GAP-PLAT-37][], [GAP-PLAT-38][], [GAP-PLAT-40][], [GAP-PLAT-45][], [GAP-PLAT-46][], [GAP-PLAT-47][]
- [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-52][], [GAP-PLAT-54][], [GAP-PLAT-55][], [GAP-PLAT-57][], [GAP-PLAT-58][], [GAP-PLAT-61][], [GAP-PLAT-62][], [GAP-PLAT-63][]
- [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][], [GAP-PLAT-70][], [GAP-PLAT-71][], [GAP-PLAT-72][], [GAP-PLAT-73][], [GAP-PLAT-74][], [GAP-PLAT-75][]
- [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][]

<a id="shutdown-blk-02"></a>
##### [BLK-02](target-state-architecture.md#blk-02) — Enterprise Architect with each accountable process owner

Acceptance per successor or evidenced retirement.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-20][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-96][], [GAP-CUST-16][], [GAP-CUST-76][], [GAP-LEAD-033][], [GAP-LEAD-096][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][]
- [GAP-LEAD-132][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-PLAT-102][]
- [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-11][], [GAP-PLAT-110][], [GAP-PLAT-112][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-115][], [GAP-PLAT-116][], [GAP-PLAT-120][]
- [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-19][], [GAP-PLAT-20][], [GAP-PLAT-21][], [GAP-PLAT-22][], [GAP-PLAT-23][], [GAP-PLAT-24][], [GAP-PLAT-27][], [GAP-PLAT-28][]
- [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-31][], [GAP-PLAT-32][], [GAP-PLAT-34][], [GAP-PLAT-35][], [GAP-PLAT-36][], [GAP-PLAT-37][], [GAP-PLAT-38][], [GAP-PLAT-40][], [GAP-PLAT-45][], [GAP-PLAT-46][]
- [GAP-PLAT-47][], [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-52][], [GAP-PLAT-54][], [GAP-PLAT-55][], [GAP-PLAT-57][], [GAP-PLAT-58][], [GAP-PLAT-61][], [GAP-PLAT-62][]
- [GAP-PLAT-63][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][], [GAP-PLAT-70][], [GAP-PLAT-71][], [GAP-PLAT-72][], [GAP-PLAT-73][], [GAP-PLAT-74][]
- [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-QUOTE-35][], [GAP-VIS-070][], [GAP-VIS-190][], [GAP-VIS-191][], [GAP-VIS-192][], [GAP-PLAT-127][], [GAP-PLAT-128][]

<a id="shutdown-blk-03"></a>
##### [BLK-03](target-state-architecture.md#blk-03) — Integration Owner

Transitional routes, queues and replay. Reconcile and stop the selected legacy routes; assess an unused route with evidence, not by assuming a bridge was built.

- **Shutdown:** [GAP-ACT-02][], [GAP-ACT-08][], [GAP-ACT-09][], [GAP-ACT-10][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-21][], [GAP-ACT-28][], [GAP-ACT-42][], [GAP-ACT-49][], [GAP-ACT-50][]
- [GAP-ACT-52][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-81][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-89][], [GAP-ACT-95][], [GAP-ACT-96][]
- [GAP-ACT-97][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-08][], [GAP-ASGN-13][], [GAP-ASGN-14][], [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-ASGN-36][], [GAP-ASGN-45][], [GAP-ASGN-47][], [GAP-ASGN-48][]
- [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-ASGN-51][], [GAP-ASGN-52][], [GAP-ASGN-53][], [GAP-ASGN-54][], [GAP-ASGN-55][], [GAP-ASGN-56][], [GAP-ASGN-58][], [GAP-ASGN-59][], [GAP-ASGN-64][], [GAP-ASGN-66][]
- [GAP-CONV-02][], [GAP-CONV-05][], [GAP-CONV-07][], [GAP-CONV-08][], [GAP-CONV-09][], [GAP-CONV-11][], [GAP-CONV-13][], [GAP-CONV-14][], [GAP-CONV-24][], [GAP-CUST-02][], [GAP-CUST-04][], [GAP-CUST-05][]
- [GAP-CUST-06][], [GAP-CUST-07][], [GAP-CUST-08][], [GAP-CUST-09][], [GAP-CUST-10][], [GAP-CUST-12][], [GAP-CUST-14][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-26][], [GAP-CUST-27][], [GAP-CUST-29][]
- [GAP-CUST-31][], [GAP-CUST-35][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-52][], [GAP-CUST-53][], [GAP-CUST-54][], [GAP-CUST-55][]
- [GAP-CUST-56][], [GAP-CUST-57][], [GAP-CUST-58][], [GAP-CUST-59][], [GAP-CUST-60][], [GAP-CUST-61][], [GAP-CUST-62][], [GAP-CUST-63][], [GAP-CUST-64][], [GAP-CUST-70][], [GAP-CUST-71][], [GAP-CUST-72][]
- [GAP-CUST-73][], [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-DUPE-03][], [GAP-DUPE-07][], [GAP-DUPE-08][], [GAP-DUPE-09][], [GAP-DUPE-10][], [GAP-DUPE-19][], [GAP-DUPE-25][], [GAP-DUPE-27][]
- [GAP-DUPE-31][], [GAP-DUPE-32][], [GAP-DUPE-33][], [GAP-DUPE-34][], [GAP-DUPE-35][], [GAP-DUPE-36][], [GAP-DUPE-37][], [GAP-DUPE-38][], [GAP-DUPE-39][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-008][]
- [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-017][], [GAP-LEAD-018][], [GAP-LEAD-019][], [GAP-LEAD-021][], [GAP-LEAD-022][]
- [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-034][], [GAP-LEAD-035][]
- [GAP-LEAD-036][], [GAP-LEAD-037][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-040][], [GAP-LEAD-041][], [GAP-LEAD-042][], [GAP-LEAD-043][], [GAP-LEAD-044][], [GAP-LEAD-045][], [GAP-LEAD-046][], [GAP-LEAD-047][]
- [GAP-LEAD-048][], [GAP-LEAD-049][], [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][], [GAP-LEAD-058][], [GAP-LEAD-061][]
- [GAP-LEAD-062][], [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-067][], [GAP-LEAD-070][], [GAP-LEAD-077][], [GAP-LEAD-078][], [GAP-LEAD-079][], [GAP-LEAD-087][], [GAP-LEAD-089][], [GAP-LEAD-091][], [GAP-LEAD-092][]
- [GAP-LEAD-093][], [GAP-LEAD-096][], [GAP-LEAD-100][], [GAP-LEAD-102][], [GAP-LEAD-103][], [GAP-LEAD-104][], [GAP-LEAD-105][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-124][]
- [GAP-LEAD-125][], [GAP-LEAD-126][], [GAP-LEAD-127][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-132][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][]
- [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-OUTC-08][], [GAP-OUTC-09][], [GAP-OUTC-13][], [GAP-OUTC-19][], [GAP-PLAT-01][], [GAP-PLAT-02][], [GAP-PLAT-08][]
- [GAP-PLAT-09][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-111][], [GAP-PLAT-112][], [GAP-PLAT-113][]
- [GAP-PLAT-114][], [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-15][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-19][], [GAP-PLAT-22][], [GAP-PLAT-24][]
- [GAP-PLAT-25][], [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-31][], [GAP-PLAT-32][], [GAP-PLAT-33][], [GAP-PLAT-34][], [GAP-PLAT-37][], [GAP-PLAT-38][]
- [GAP-PLAT-39][], [GAP-PLAT-43][], [GAP-PLAT-56][], [GAP-PLAT-57][], [GAP-PLAT-58][], [GAP-PLAT-59][], [GAP-PLAT-60][], [GAP-PLAT-61][], [GAP-PLAT-70][], [GAP-PLAT-72][], [GAP-PLAT-73][], [GAP-PLAT-74][]
- [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-08][], [GAP-QUOTE-09][]
- [GAP-QUOTE-10][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][], [GAP-QUOTE-17][], [GAP-QUOTE-18][], [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][]
- [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][]
- [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-SCORE-19][], [GAP-SCORE-20][], [GAP-SCORE-21][], [GAP-SCORE-22][], [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-SCORE-44][], [GAP-SCORE-45][], [GAP-STAGE-07][], [GAP-STAGE-08][]
- [GAP-STAGE-20][], [GAP-STAGE-21][], [GAP-VIS-005][], [GAP-VIS-006][], [GAP-VIS-010][], [GAP-VIS-012][], [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-022][], [GAP-VIS-023][], [GAP-VIS-024][], [GAP-VIS-025][]
- [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-036][], [GAP-VIS-037][]
- [GAP-VIS-038][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-051][], [GAP-VIS-055][], [GAP-VIS-056][]
- [GAP-VIS-057][], [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][], [GAP-VIS-070][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-076][], [GAP-VIS-078][], [GAP-VIS-080][], [GAP-VIS-081][], [GAP-VIS-082][]
- [GAP-VIS-083][], [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-090][], [GAP-VIS-091][], [GAP-VIS-094][], [GAP-VIS-101][], [GAP-VIS-102][]
- [GAP-VIS-105][], [GAP-VIS-106][], [GAP-VIS-110][], [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][], [GAP-VIS-121][], [GAP-VIS-124][], [GAP-VIS-125][], [GAP-VIS-126][], [GAP-VIS-146][], [GAP-VIS-147][]
- [GAP-VIS-154][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][], [GAP-VIS-184][], [GAP-VIS-185][]
- [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-VIS-191][], [GAP-VIS-192][], [GAP-PLAT-127][], [GAP-PLAT-128][]

<a id="shutdown-blk-04"></a>
##### [BLK-04](target-state-architecture.md#blk-04) — Enterprise Architect with each affected process approver

Capability fit and release dependencies.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-10][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-74][], [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-81][]
- [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-95][], [GAP-ACT-96][], [GAP-ACT-97][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-ASGN-32][], [GAP-ASGN-33][], [GAP-ASGN-58][]
- [GAP-ASGN-59][], [GAP-CUST-04][], [GAP-CUST-07][], [GAP-CUST-08][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-29][], [GAP-CUST-31][], [GAP-CUST-35][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-48][]
- [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-71][], [GAP-CUST-73][], [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-DUPE-03][], [GAP-DUPE-07][], [GAP-DUPE-08][], [GAP-DUPE-10][]
- [GAP-DUPE-19][], [GAP-DUPE-31][], [GAP-DUPE-33][], [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-008][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][]
- [GAP-LEAD-015][], [GAP-LEAD-022][], [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][]
- [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][], [GAP-LEAD-037][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-040][], [GAP-LEAD-041][], [GAP-LEAD-067][], [GAP-LEAD-070][], [GAP-LEAD-087][], [GAP-LEAD-089][]
- [GAP-LEAD-095][], [GAP-LEAD-096][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-100][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-124][], [GAP-LEAD-125][], [GAP-LEAD-126][]
- [GAP-LEAD-127][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][]
- [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-OUTC-08][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-PLAT-08][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-105][], [GAP-PLAT-106][]
- [GAP-PLAT-107][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-11][], [GAP-PLAT-110][], [GAP-PLAT-111][], [GAP-PLAT-112][], [GAP-PLAT-115][], [GAP-PLAT-116][], [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-122][]
- [GAP-PLAT-14][], [GAP-PLAT-15][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-19][], [GAP-PLAT-20][], [GAP-PLAT-21][], [GAP-PLAT-22][], [GAP-PLAT-23][], [GAP-PLAT-24][], [GAP-PLAT-25][]
- [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-31][], [GAP-PLAT-32][], [GAP-PLAT-33][], [GAP-PLAT-35][], [GAP-PLAT-36][], [GAP-PLAT-42][], [GAP-PLAT-46][]
- [GAP-PLAT-47][], [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-52][], [GAP-PLAT-53][], [GAP-PLAT-54][], [GAP-PLAT-55][], [GAP-PLAT-56][], [GAP-PLAT-57][], [GAP-PLAT-58][]
- [GAP-PLAT-59][], [GAP-PLAT-61][], [GAP-PLAT-62][], [GAP-PLAT-63][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][], [GAP-PLAT-70][], [GAP-PLAT-71][]
- [GAP-PLAT-72][], [GAP-PLAT-73][], [GAP-PLAT-74][], [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-06][]
- [GAP-QUOTE-07][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][], [GAP-QUOTE-17][], [GAP-QUOTE-18][]
- [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][]
- [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][], [GAP-QUOTE-34][], [GAP-SCORE-19][], [GAP-SCORE-44][], [GAP-SCORE-45][], [GAP-VIS-004][], [GAP-VIS-012][], [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-023][]
- [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][]
- [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-058][], [GAP-VIS-059][]
- [GAP-VIS-060][], [GAP-VIS-070][], [GAP-VIS-076][], [GAP-VIS-078][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][]
- [GAP-VIS-089][], [GAP-VIS-090][], [GAP-VIS-091][], [GAP-VIS-094][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][]
- [GAP-VIS-183][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-VIS-191][], [GAP-VIS-192][]

<a id="shutdown-blk-05"></a>
##### [BLK-05](target-state-architecture.md#blk-05) — Sales Order Process Owner with Finance, Project Delivery, Marketing and other affected process owners

Open work and reconciliation. Sales Order Process Owner coordinates; Finance, Project Delivery, Marketing and other owners sign only open work in their own domain.

- **Shutdown:** [GAP-ACT-02][], [GAP-ACT-09][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-28][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][]
- [GAP-ACT-74][], [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-80][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-89][], [GAP-ACT-95][], [GAP-ACT-96][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-08][]
- [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-ASGN-32][], [GAP-ASGN-33][], [GAP-ASGN-36][], [GAP-ASGN-45][], [GAP-ASGN-64][], [GAP-CONV-02][], [GAP-CONV-05][], [GAP-CONV-08][], [GAP-CONV-10][], [GAP-CONV-11][]
- [GAP-CUST-04][], [GAP-CUST-08][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-29][], [GAP-CUST-31][], [GAP-CUST-71][], [GAP-CUST-75][], [GAP-CUST-77][], [GAP-DUPE-03][], [GAP-DUPE-07][], [GAP-DUPE-25][]
- [GAP-DUPE-31][], [GAP-DUPE-32][], [GAP-DUPE-33][], [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][]
- [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][]
- [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-061][], [GAP-LEAD-062][], [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-070][], [GAP-LEAD-077][], [GAP-LEAD-078][], [GAP-LEAD-079][], [GAP-LEAD-087][], [GAP-LEAD-089][]
- [GAP-LEAD-095][], [GAP-LEAD-096][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-099][], [GAP-LEAD-100][], [GAP-LEAD-102][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-127][]
- [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-133][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][]
- [GAP-OUTC-08][], [GAP-OUTC-09][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-OUTC-13][], [GAP-OUTC-19][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-105][]
- [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-110][], [GAP-PLAT-111][], [GAP-PLAT-112][], [GAP-PLAT-114][], [GAP-PLAT-115][], [GAP-PLAT-116][], [GAP-PLAT-117][], [GAP-PLAT-118][]
- [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-15][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-19][], [GAP-PLAT-20][], [GAP-PLAT-21][], [GAP-PLAT-22][], [GAP-PLAT-23][]
- [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-37][], [GAP-PLAT-45][], [GAP-PLAT-46][], [GAP-PLAT-47][], [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][]
- [GAP-PLAT-51][], [GAP-PLAT-53][], [GAP-PLAT-56][], [GAP-PLAT-57][], [GAP-PLAT-58][], [GAP-PLAT-59][], [GAP-PLAT-60][], [GAP-PLAT-61][], [GAP-PLAT-62][], [GAP-PLAT-63][], [GAP-PLAT-64][], [GAP-PLAT-65][]
- [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][], [GAP-PLAT-70][], [GAP-PLAT-71][], [GAP-PLAT-72][], [GAP-PLAT-73][], [GAP-PLAT-74][], [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][]
- [GAP-PLAT-79][], [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][]
- [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][], [GAP-QUOTE-17][], [GAP-QUOTE-18][], [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][]
- [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][], [GAP-QUOTE-33][], [GAP-QUOTE-34][], [GAP-QUOTE-35][]
- [GAP-SCORE-20][], [GAP-SCORE-45][], [GAP-VIS-004][], [GAP-VIS-012][], [GAP-VIS-023][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-030][]
- [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-055][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-070][], [GAP-VIS-072][], [GAP-VIS-073][], [GAP-VIS-074][]
- [GAP-VIS-075][], [GAP-VIS-076][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-090][]
- [GAP-VIS-091][], [GAP-VIS-105][], [GAP-VIS-106][], [GAP-VIS-110][], [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][]
- [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-VIS-191][]
- [GAP-VIS-192][], [GAP-PLAT-127][], [GAP-PLAT-128][]

<a id="shutdown-blk-06"></a>
##### [BLK-06](target-state-architecture.md#blk-06) — Security and Access Owner with Finance Process Owner and domain owners

History, records, files and balances. Security and domain owners sign reconciliation; Finance signs financial balances and records only.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-10][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-70][], [GAP-ACT-74][], [GAP-ACT-75][], [GAP-ACT-81][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-95][], [GAP-ACT-96][]
- [GAP-ACT-97][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-08][], [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-ASGN-32][], [GAP-ASGN-33][], [GAP-ASGN-36][], [GAP-ASGN-45][], [GAP-ASGN-58][], [GAP-ASGN-64][]
- [GAP-CONV-02][], [GAP-CONV-05][], [GAP-CONV-08][], [GAP-CONV-11][], [GAP-CUST-02][], [GAP-CUST-04][], [GAP-CUST-06][], [GAP-CUST-08][], [GAP-CUST-09][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-26][]
- [GAP-CUST-27][], [GAP-CUST-29][], [GAP-CUST-31][], [GAP-CUST-35][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-52][], [GAP-CUST-70][]
- [GAP-CUST-71][], [GAP-CUST-73][], [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-DUPE-03][], [GAP-DUPE-07][], [GAP-DUPE-08][], [GAP-DUPE-10][], [GAP-DUPE-19][], [GAP-DUPE-25][], [GAP-DUPE-31][]
- [GAP-DUPE-32][], [GAP-DUPE-33][], [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-022][]
- [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-035][], [GAP-LEAD-038][]
- [GAP-LEAD-039][], [GAP-LEAD-040][], [GAP-LEAD-041][], [GAP-LEAD-061][], [GAP-LEAD-062][], [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-070][], [GAP-LEAD-079][], [GAP-LEAD-087][], [GAP-LEAD-088][], [GAP-LEAD-089][]
- [GAP-LEAD-095][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-100][], [GAP-LEAD-102][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-126][], [GAP-LEAD-127][], [GAP-LEAD-128][]
- [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][]
- [GAP-OUTC-08][], [GAP-OUTC-09][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-OUTC-13][], [GAP-OUTC-19][], [GAP-PLAT-08][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-104][]
- [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-108][], [GAP-PLAT-109][], [GAP-PLAT-110][], [GAP-PLAT-111][], [GAP-PLAT-112][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-115][], [GAP-PLAT-116][]
- [GAP-PLAT-117][], [GAP-PLAT-118][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-14][], [GAP-PLAT-15][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-19][], [GAP-PLAT-20][]
- [GAP-PLAT-21][], [GAP-PLAT-22][], [GAP-PLAT-23][], [GAP-PLAT-25][], [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-30][], [GAP-PLAT-31][], [GAP-PLAT-32][], [GAP-PLAT-33][], [GAP-PLAT-36][]
- [GAP-PLAT-40][], [GAP-PLAT-41][], [GAP-PLAT-42][], [GAP-PLAT-44][], [GAP-PLAT-45][], [GAP-PLAT-46][], [GAP-PLAT-47][], [GAP-PLAT-49][], [GAP-PLAT-51][], [GAP-PLAT-53][], [GAP-PLAT-54][], [GAP-PLAT-56][]
- [GAP-PLAT-57][], [GAP-PLAT-58][], [GAP-PLAT-59][], [GAP-PLAT-61][], [GAP-PLAT-62][], [GAP-PLAT-63][], [GAP-PLAT-68][], [GAP-PLAT-69][], [GAP-PLAT-70][], [GAP-PLAT-71][], [GAP-PLAT-72][], [GAP-PLAT-73][]
- [GAP-PLAT-74][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-08][]
- [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][], [GAP-QUOTE-15][], [GAP-QUOTE-16][], [GAP-QUOTE-17][], [GAP-QUOTE-18][], [GAP-QUOTE-19][], [GAP-QUOTE-20][]
- [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][], [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][], [GAP-QUOTE-31][], [GAP-QUOTE-32][]
- [GAP-QUOTE-33][], [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-SCORE-19][], [GAP-SCORE-20][], [GAP-SCORE-44][], [GAP-SCORE-45][], [GAP-VIS-004][], [GAP-VIS-012][], [GAP-VIS-017][], [GAP-VIS-018][], [GAP-VIS-023][]
- [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][]
- [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-051][], [GAP-VIS-055][], [GAP-VIS-056][], [GAP-VIS-057][]
- [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][], [GAP-VIS-070][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-076][], [GAP-VIS-078][], [GAP-VIS-080][], [GAP-VIS-081][], [GAP-VIS-082][], [GAP-VIS-083][]
- [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-090][], [GAP-VIS-091][], [GAP-VIS-094][], [GAP-VIS-105][], [GAP-VIS-106][], [GAP-VIS-110][]
- [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][], [GAP-VIS-167][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-184][]
- [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-VIS-191][], [GAP-VIS-192][], [GAP-PLAT-127][]

<a id="shutdown-blk-07"></a>
##### [BLK-07](target-state-architecture.md#blk-07) — Security and Access Owner with Finance Process Owner for financial records

Copy disposition, archive and legal holds. Security owns authorized copy treatment and archive scope; Finance covers financial copies only and Legal and Records Management only lawful exceptions.

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-10][], [GAP-ACT-11][], [GAP-ACT-16][], [GAP-ACT-20][], [GAP-ACT-42][], [GAP-ACT-52][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-75][], [GAP-ACT-76][]
- [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-95][], [GAP-ACT-96][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-08][], [GAP-ASGN-36][], [GAP-ASGN-45][], [GAP-ASGN-64][], [GAP-CONV-02][], [GAP-CONV-05][]
- [GAP-CONV-08][], [GAP-CONV-11][], [GAP-CUST-02][], [GAP-CUST-04][], [GAP-CUST-06][], [GAP-CUST-08][], [GAP-CUST-09][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-26][], [GAP-CUST-27][], [GAP-CUST-29][]
- [GAP-CUST-31][], [GAP-CUST-35][], [GAP-CUST-46][], [GAP-CUST-47][], [GAP-CUST-48][], [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-52][], [GAP-CUST-70][], [GAP-CUST-71][], [GAP-CUST-73][]
- [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-DUPE-03][], [GAP-DUPE-08][], [GAP-DUPE-10][], [GAP-DUPE-25][], [GAP-DUPE-27][], [GAP-DUPE-31][], [GAP-DUPE-32][], [GAP-DUPE-33][], [GAP-DUPE-37][]
- [GAP-DUPE-39][], [GAP-LEAD-009][], [GAP-LEAD-010][], [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][]
- [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-035][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-061][], [GAP-LEAD-062][], [GAP-LEAD-065][]
- [GAP-LEAD-066][], [GAP-LEAD-079][], [GAP-LEAD-087][], [GAP-LEAD-088][], [GAP-LEAD-089][], [GAP-LEAD-096][], [GAP-LEAD-102][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-126][]
- [GAP-LEAD-127][], [GAP-LEAD-128][], [GAP-LEAD-129][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][]
- [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-OUTC-09][], [GAP-OUTC-13][], [GAP-OUTC-19][], [GAP-PLAT-01][], [GAP-PLAT-102][], [GAP-PLAT-103][], [GAP-PLAT-104][], [GAP-PLAT-110][], [GAP-PLAT-111][]
- [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-118][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-14][], [GAP-PLAT-15][], [GAP-PLAT-18][], [GAP-PLAT-23][], [GAP-PLAT-25][], [GAP-PLAT-26][]
- [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-35][], [GAP-PLAT-36][], [GAP-PLAT-40][], [GAP-PLAT-41][], [GAP-PLAT-44][], [GAP-PLAT-45][], [GAP-PLAT-48][], [GAP-PLAT-49][]
- [GAP-PLAT-50][], [GAP-PLAT-52][], [GAP-PLAT-53][], [GAP-PLAT-54][], [GAP-PLAT-56][], [GAP-PLAT-57][], [GAP-PLAT-59][], [GAP-PLAT-61][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][]
- [GAP-PLAT-70][], [GAP-PLAT-73][], [GAP-PLAT-74][], [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-QUOTE-02][], [GAP-QUOTE-08][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][]
- [GAP-QUOTE-20][], [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-34][], [GAP-SCORE-20][], [GAP-VIS-012][], [GAP-VIS-023][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][]
- [GAP-VIS-029][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][]
- [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][], [GAP-VIS-051][], [GAP-VIS-055][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][], [GAP-VIS-074][], [GAP-VIS-075][]
- [GAP-VIS-076][], [GAP-VIS-080][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-101][], [GAP-VIS-102][], [GAP-VIS-105][], [GAP-VIS-106][], [GAP-VIS-110][], [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][]
- [GAP-VIS-146][], [GAP-VIS-147][], [GAP-VIS-167][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][]
- [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-PLAT-127][]

<a id="shutdown-blk-08"></a>
##### [BLK-08](target-state-architecture.md#blk-08) — Security and Access Owner

Access, grants and revocation.

- **Shutdown:** [GAP-ACT-08][], [GAP-ACT-09][], [GAP-ACT-16][], [GAP-ACT-42][], [GAP-ACT-49][], [GAP-ACT-50][], [GAP-ACT-52][], [GAP-ACT-87][], [GAP-ACT-97][], [GAP-ASGN-07][], [GAP-ASGN-13][], [GAP-ASGN-14][]
- [GAP-ASGN-30][], [GAP-ASGN-31][], [GAP-ASGN-47][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-ASGN-51][], [GAP-ASGN-52][], [GAP-ASGN-53][], [GAP-ASGN-54][], [GAP-ASGN-55][], [GAP-ASGN-56][]
- [GAP-ASGN-58][], [GAP-ASGN-66][], [GAP-CONV-07][], [GAP-CONV-09][], [GAP-CONV-13][], [GAP-CONV-14][], [GAP-CONV-24][], [GAP-CUST-05][], [GAP-CUST-14][], [GAP-CUST-16][], [GAP-CUST-17][], [GAP-CUST-53][]
- [GAP-CUST-72][], [GAP-CUST-75][], [GAP-CUST-77][], [GAP-DUPE-07][], [GAP-DUPE-27][], [GAP-DUPE-31][], [GAP-DUPE-33][], [GAP-DUPE-36][], [GAP-DUPE-37][], [GAP-DUPE-39][], [GAP-LEAD-009][], [GAP-LEAD-010][]
- [GAP-LEAD-011][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][], [GAP-LEAD-015][], [GAP-LEAD-019][], [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][]
- [GAP-LEAD-030][], [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-038][], [GAP-LEAD-039][], [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-070][], [GAP-LEAD-088][], [GAP-LEAD-089][], [GAP-LEAD-091][]
- [GAP-LEAD-092][], [GAP-LEAD-093][], [GAP-LEAD-100][], [GAP-LEAD-102][], [GAP-LEAD-104][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-127][], [GAP-LEAD-128][], [GAP-LEAD-129][]
- [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-132][], [GAP-LEAD-135][], [GAP-LEAD-136][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][], [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-OUTC-08][]
- [GAP-OUTC-09][], [GAP-PLAT-01][], [GAP-PLAT-02][], [GAP-PLAT-08][], [GAP-PLAT-09][], [GAP-PLAT-10][], [GAP-PLAT-100][], [GAP-PLAT-102][], [GAP-PLAT-104][], [GAP-PLAT-111][], [GAP-PLAT-113][], [GAP-PLAT-114][]
- [GAP-PLAT-118][], [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-122][], [GAP-PLAT-15][], [GAP-PLAT-16][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-26][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-31][]
- [GAP-PLAT-34][], [GAP-PLAT-38][], [GAP-PLAT-41][], [GAP-PLAT-45][], [GAP-PLAT-56][], [GAP-PLAT-58][], [GAP-PLAT-59][], [GAP-PLAT-73][], [GAP-PLAT-74][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][]
- [GAP-QUOTE-01][], [GAP-QUOTE-02][], [GAP-QUOTE-03][], [GAP-QUOTE-04][], [GAP-QUOTE-05][], [GAP-QUOTE-08][], [GAP-QUOTE-09][], [GAP-QUOTE-10][], [GAP-QUOTE-11][], [GAP-QUOTE-12][], [GAP-QUOTE-13][], [GAP-QUOTE-14][]
- [GAP-QUOTE-15][], [GAP-QUOTE-16][], [GAP-QUOTE-18][], [GAP-QUOTE-19][], [GAP-QUOTE-20][], [GAP-QUOTE-21][], [GAP-QUOTE-22][], [GAP-QUOTE-23][], [GAP-QUOTE-24][], [GAP-QUOTE-25][], [GAP-QUOTE-26][], [GAP-QUOTE-27][]
- [GAP-QUOTE-28][], [GAP-QUOTE-29][], [GAP-QUOTE-30][], [GAP-QUOTE-32][], [GAP-QUOTE-33][], [GAP-QUOTE-34][], [GAP-QUOTE-35][], [GAP-SCORE-19][], [GAP-SCORE-44][], [GAP-SCORE-45][], [GAP-STAGE-07][], [GAP-STAGE-08][]
- [GAP-STAGE-20][], [GAP-VIS-005][], [GAP-VIS-006][], [GAP-VIS-012][], [GAP-VIS-022][], [GAP-VIS-023][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][]
- [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][], [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-070][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-081][]
- [GAP-VIS-082][], [GAP-VIS-083][], [GAP-VIS-084][], [GAP-VIS-085][], [GAP-VIS-086][], [GAP-VIS-087][], [GAP-VIS-088][], [GAP-VIS-089][], [GAP-VIS-090][], [GAP-VIS-091][], [GAP-VIS-094][], [GAP-VIS-101][]
- [GAP-VIS-102][], [GAP-VIS-121][], [GAP-VIS-124][], [GAP-VIS-125][], [GAP-VIS-126][], [GAP-VIS-146][], [GAP-VIS-147][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][]
- [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-VIS-191][], [GAP-VIS-192][], [GAP-PLAT-127][]

<a id="shutdown-blk-09"></a>
##### [BLK-09](target-state-architecture.md#blk-09) — Integration Owner with Marketing Operations Manager for public channels; Security and Access Owner for denial proof and Sales Operations Manager for signed-action retirement

Public endpoints, aliases and callers. Integration owns route and caller closure; Marketing only public channels, Security only scoped denial and Sales Operations only signed CRM actions; Finance retains approval for affected invoice/payment obligations.

- **Shutdown:** [GAP-ACT-02][], [GAP-ACT-08][], [GAP-ACT-09][], [GAP-ACT-10][], [GAP-ACT-11][], [GAP-ACT-20][], [GAP-ACT-21][], [GAP-ACT-28][], [GAP-ACT-49][], [GAP-ACT-50][], [GAP-ACT-67][], [GAP-ACT-69][]
- [GAP-ACT-70][], [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][], [GAP-ACT-74][], [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-80][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-89][], [GAP-ACT-95][]
- [GAP-ACT-96][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-08][], [GAP-ASGN-13][], [GAP-ASGN-14][], [GAP-ASGN-45][], [GAP-ASGN-47][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-ASGN-51][]
- [GAP-ASGN-52][], [GAP-ASGN-53][], [GAP-ASGN-54][], [GAP-ASGN-55][], [GAP-ASGN-56][], [GAP-ASGN-59][], [GAP-ASGN-64][], [GAP-ASGN-66][], [GAP-CONV-07][], [GAP-CONV-08][], [GAP-CONV-09][], [GAP-CONV-10][]
- [GAP-CONV-13][], [GAP-CONV-14][], [GAP-CONV-24][], [GAP-CUST-05][], [GAP-CUST-07][], [GAP-CUST-10][], [GAP-CUST-12][], [GAP-CUST-14][], [GAP-CUST-16][], [GAP-CUST-35][], [GAP-CUST-46][], [GAP-CUST-47][]
- [GAP-CUST-48][], [GAP-CUST-49][], [GAP-CUST-50][], [GAP-CUST-51][], [GAP-CUST-53][], [GAP-CUST-54][], [GAP-CUST-55][], [GAP-CUST-56][], [GAP-CUST-57][], [GAP-CUST-58][], [GAP-CUST-59][], [GAP-CUST-60][]
- [GAP-CUST-61][], [GAP-CUST-62][], [GAP-CUST-63][], [GAP-CUST-64][], [GAP-CUST-72][], [GAP-CUST-73][], [GAP-CUST-75][], [GAP-CUST-76][], [GAP-CUST-77][], [GAP-DUPE-08][], [GAP-DUPE-09][], [GAP-DUPE-10][]
- [GAP-DUPE-34][], [GAP-DUPE-35][], [GAP-DUPE-36][], [GAP-DUPE-37][], [GAP-DUPE-38][], [GAP-DUPE-39][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-008][], [GAP-LEAD-012][], [GAP-LEAD-013][], [GAP-LEAD-014][]
- [GAP-LEAD-015][], [GAP-LEAD-017][], [GAP-LEAD-018][], [GAP-LEAD-019][], [GAP-LEAD-021][], [GAP-LEAD-024][], [GAP-LEAD-025][], [GAP-LEAD-026][], [GAP-LEAD-027][], [GAP-LEAD-028][], [GAP-LEAD-029][], [GAP-LEAD-030][]
- [GAP-LEAD-031][], [GAP-LEAD-032][], [GAP-LEAD-033][], [GAP-LEAD-034][], [GAP-LEAD-035][], [GAP-LEAD-036][], [GAP-LEAD-037][], [GAP-LEAD-042][], [GAP-LEAD-043][], [GAP-LEAD-044][], [GAP-LEAD-045][], [GAP-LEAD-046][]
- [GAP-LEAD-047][], [GAP-LEAD-048][], [GAP-LEAD-049][], [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][], [GAP-LEAD-058][]
- [GAP-LEAD-065][], [GAP-LEAD-066][], [GAP-LEAD-067][], [GAP-LEAD-077][], [GAP-LEAD-078][], [GAP-LEAD-088][], [GAP-LEAD-089][], [GAP-LEAD-091][], [GAP-LEAD-092][], [GAP-LEAD-093][], [GAP-LEAD-095][], [GAP-LEAD-096][]
- [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-099][], [GAP-LEAD-102][], [GAP-LEAD-103][], [GAP-LEAD-104][], [GAP-LEAD-105][], [GAP-LEAD-120][], [GAP-LEAD-121][], [GAP-LEAD-122][], [GAP-LEAD-123][], [GAP-LEAD-124][]
- [GAP-LEAD-125][], [GAP-LEAD-126][], [GAP-LEAD-128][], [GAP-LEAD-130][], [GAP-LEAD-131][], [GAP-LEAD-132][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-137][], [GAP-LEAD-138][], [GAP-LEAD-139][], [GAP-LEAD-140][]
- [GAP-LEAD-141][], [GAP-LEAD-142][], [GAP-OUTC-09][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-PLAT-02][], [GAP-PLAT-09][], [GAP-PLAT-100][], [GAP-PLAT-113][], [GAP-PLAT-114][], [GAP-PLAT-117][], [GAP-PLAT-118][]
- [GAP-PLAT-120][], [GAP-PLAT-121][], [GAP-PLAT-15][], [GAP-PLAT-22][], [GAP-PLAT-24][], [GAP-PLAT-25][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-34][], [GAP-PLAT-35][]
- [GAP-PLAT-37][], [GAP-PLAT-38][], [GAP-PLAT-39][], [GAP-PLAT-41][], [GAP-PLAT-42][], [GAP-PLAT-43][], [GAP-PLAT-45][], [GAP-PLAT-50][], [GAP-PLAT-52][], [GAP-PLAT-54][], [GAP-PLAT-59][], [GAP-PLAT-60][]
- [GAP-PLAT-67][], [GAP-PLAT-70][], [GAP-PLAT-72][], [GAP-PLAT-73][], [GAP-PLAT-74][], [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-QUOTE-08][], [GAP-QUOTE-28][], [GAP-QUOTE-29][]
- [GAP-SCORE-21][], [GAP-SCORE-22][], [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-STAGE-07][], [GAP-STAGE-08][], [GAP-STAGE-20][], [GAP-STAGE-21][], [GAP-VIS-005][], [GAP-VIS-006][], [GAP-VIS-010][], [GAP-VIS-012][]
- [GAP-VIS-022][], [GAP-VIS-023][], [GAP-VIS-024][], [GAP-VIS-025][], [GAP-VIS-026][], [GAP-VIS-027][], [GAP-VIS-028][], [GAP-VIS-029][], [GAP-VIS-030][], [GAP-VIS-031][], [GAP-VIS-032][], [GAP-VIS-033][]
- [GAP-VIS-034][], [GAP-VIS-035][], [GAP-VIS-036][], [GAP-VIS-037][], [GAP-VIS-038][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][]
- [GAP-VIS-046][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-058][], [GAP-VIS-059][], [GAP-VIS-060][], [GAP-VIS-072][], [GAP-VIS-073][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-076][], [GAP-VIS-086][]
- [GAP-VIS-087][], [GAP-VIS-106][], [GAP-VIS-115][], [GAP-VIS-121][], [GAP-VIS-124][], [GAP-VIS-125][], [GAP-VIS-126][], [GAP-VIS-154][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][]
- [GAP-VIS-179][], [GAP-VIS-182][], [GAP-VIS-183][], [GAP-VIS-184][], [GAP-VIS-185][], [GAP-VIS-186][], [GAP-VIS-187][], [GAP-VIS-188][], [GAP-VIS-189][], [GAP-VIS-190][], [GAP-PLAT-127][], [GAP-PLAT-128][]

<a id="shutdown-blk-10"></a>
##### [BLK-10](target-state-architecture.md#blk-10) — Integration Owner

Jobs, sends and schedules.

- **Shutdown:** [GAP-ACT-02][], [GAP-ACT-09][], [GAP-ACT-11][], [GAP-ACT-20][], [GAP-ACT-28][], [GAP-ACT-67][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][], [GAP-ACT-74][]
- [GAP-ACT-75][], [GAP-ACT-76][], [GAP-ACT-80][], [GAP-ACT-87][], [GAP-ACT-88][], [GAP-ACT-89][], [GAP-ACT-95][], [GAP-ACT-96][], [GAP-ACT-98][], [GAP-ASGN-07][], [GAP-ASGN-08][], [GAP-ASGN-45][]
- [GAP-ASGN-64][], [GAP-CONV-08][], [GAP-CONV-10][], [GAP-LEAD-006][], [GAP-LEAD-007][], [GAP-LEAD-077][], [GAP-LEAD-078][], [GAP-LEAD-095][], [GAP-LEAD-096][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-LEAD-099][]
- [GAP-LEAD-103][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-OUTC-09][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-PLAT-02][], [GAP-PLAT-15][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-PLAT-37][], [GAP-PLAT-38][]
- [GAP-PLAT-39][], [GAP-PLAT-40][], [GAP-PLAT-42][], [GAP-PLAT-45][], [GAP-PLAT-60][], [GAP-PLAT-75][], [GAP-PLAT-79][], [GAP-SCORE-21][], [GAP-SCORE-22][], [GAP-SCORE-27][], [GAP-SCORE-29][], [GAP-STAGE-21][]
- [GAP-VIS-010][], [GAP-VIS-056][], [GAP-VIS-057][], [GAP-VIS-072][], [GAP-VIS-073][], [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-076][], [GAP-VIS-106][], [GAP-VIS-115][], [GAP-VIS-154][], [GAP-VIS-167][]
- [GAP-VIS-182][], [GAP-VIS-183][], [GAP-VIS-190][]

<a id="shutdown-blk-11"></a>
##### [BLK-11](target-state-architecture.md#blk-11) — Enterprise Architect with Procurement and Vendor Management

Supplier obligations and exit readiness. Procurement and Vendor Management and Enterprise Architect cover terms and exit readiness. Actual termination and final settlement are R10 completion evidence.

- **Shutdown:** [GAP-ACT-21][], [GAP-ACT-98][], [GAP-ASGN-47][], [GAP-ASGN-48][], [GAP-ASGN-49][], [GAP-ASGN-50][], [GAP-CUST-10][], [GAP-CUST-12][], [GAP-CUST-14][], [GAP-CUST-54][], [GAP-CUST-55][], [GAP-CUST-56][]
- [GAP-CUST-57][], [GAP-CUST-58][], [GAP-CUST-59][], [GAP-CUST-60][], [GAP-CUST-61][], [GAP-CUST-62][], [GAP-CUST-63][], [GAP-CUST-64][], [GAP-CUST-72][], [GAP-DUPE-09][], [GAP-DUPE-10][], [GAP-DUPE-34][]
- [GAP-DUPE-35][], [GAP-DUPE-38][], [GAP-LEAD-017][], [GAP-LEAD-018][], [GAP-LEAD-021][], [GAP-LEAD-042][], [GAP-LEAD-043][], [GAP-LEAD-044][], [GAP-LEAD-045][], [GAP-LEAD-046][], [GAP-LEAD-047][], [GAP-LEAD-048][]
- [GAP-LEAD-049][], [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][], [GAP-LEAD-058][], [GAP-LEAD-105][], [GAP-LEAD-134][]
- [GAP-PLAT-43][], [GAP-PLAT-44][], [GAP-PLAT-45][], [GAP-PLAT-57][], [GAP-PLAT-79][], [GAP-VIS-036][], [GAP-VIS-037][], [GAP-VIS-038][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][]
- [GAP-VIS-043][], [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][]

<a id="shutdown-blk-12"></a>
##### [BLK-12](target-state-architecture.md#blk-12) — Enterprise Architect with affected process owners

Late discoveries.

- **Shutdown:** [GAP-PLAT-11][], [GAP-PLAT-55][], [GAP-PLAT-57][]

<a id="shutdown-blk-13"></a>
##### [BLK-13](target-state-architecture.md#blk-13) — Enterprise Architect with Security and Access Owner and all affected process approvers

Readiness and shutdown plan. Enterprise Architect assembles readiness with Security and affected process owners, each for their scope. This is not authorization or completion.

- **Shutdown:** [GAP-PLAT-11][], [GAP-PLAT-17][], [GAP-PLAT-18][], [GAP-PLAT-19][], [GAP-PLAT-20][], [GAP-PLAT-21][], [GAP-PLAT-22][], [GAP-PLAT-23][], [GAP-PLAT-24][], [GAP-PLAT-27][], [GAP-PLAT-28][], [GAP-PLAT-29][]
- [GAP-PLAT-30][], [GAP-PLAT-31][], [GAP-PLAT-32][], [GAP-PLAT-34][], [GAP-PLAT-35][], [GAP-PLAT-36][], [GAP-PLAT-37][], [GAP-PLAT-38][], [GAP-PLAT-40][], [GAP-PLAT-44][], [GAP-PLAT-45][], [GAP-PLAT-46][]
- [GAP-PLAT-47][], [GAP-PLAT-48][], [GAP-PLAT-49][], [GAP-PLAT-50][], [GAP-PLAT-51][], [GAP-PLAT-52][], [GAP-PLAT-54][], [GAP-PLAT-55][], [GAP-PLAT-57][], [GAP-PLAT-58][], [GAP-PLAT-61][], [GAP-PLAT-62][]
- [GAP-PLAT-63][], [GAP-PLAT-64][], [GAP-PLAT-65][], [GAP-PLAT-66][], [GAP-PLAT-67][], [GAP-PLAT-68][], [GAP-PLAT-69][], [GAP-PLAT-70][], [GAP-PLAT-71][], [GAP-PLAT-72][], [GAP-PLAT-73][], [GAP-PLAT-74][]
- [GAP-PLAT-75][], [GAP-PLAT-77][], [GAP-PLAT-78][], [GAP-PLAT-79][], [GAP-PLAT-112][], [GAP-PLAT-115][], [GAP-PLAT-116][]

<a id="shutdown-retirements"></a>
#### Retirement records

Use the [owning architecture register](target-state-architecture.md#proposed-retirement-records) for the decision, closure evidence and named scope.

<a id="shutdown-r1"></a>
##### [R1](target-state-architecture.md#r1) — Customer Data Steward for Contacts; Marketing Operations Manager for channels; Sales Operations Manager for CRM recipient policy

- **Shutdown:** [GAP-ACT-11][], [GAP-ACT-76][], [GAP-ACT-95][], [GAP-VIS-175][], [GAP-VIS-176][], [GAP-VIS-177][], [GAP-VIS-178][], [GAP-VIS-179][], [GAP-VIS-180][], [GAP-VIS-181][], [GAP-VIS-182][], [GAP-VIS-183][]

- **Related only:** [GAP-CUST-48][]

<a id="shutdown-r2"></a>
##### [R2](target-state-architecture.md#r2) — Sales Order Process Owner for order-side creation; Sales Operations Manager for signed URLs

- **Related only:** [GAP-CONV-08][], [GAP-PLAT-38][]

<a id="shutdown-r3"></a>
##### [R3](target-state-architecture.md#r3) — Sales Order Process Owner with Project Delivery Owner

- **Shutdown:** [GAP-QUOTE-06][], [GAP-QUOTE-07][], [GAP-QUOTE-17][]

<a id="shutdown-r5"></a>
##### [R5](target-state-architecture.md#r5) — Marketing Operations Manager for channels/mining/reveal; Customer Data Steward for enrichment; Sales Operations Manager for geocoding and shortage notice; Security and Access Owner for privacy

- **Shutdown:** [GAP-ACT-11][], [GAP-ACT-69][], [GAP-ACT-70][], [GAP-ACT-76][], [GAP-ACT-95][], [GAP-ACT-98][], [GAP-CUST-76][], [GAP-DUPE-09][], [GAP-DUPE-10][], [GAP-DUPE-35][], [GAP-LEAD-018][], [GAP-LEAD-021][]
- [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][], [GAP-LEAD-057][], [GAP-LEAD-058][], [GAP-LEAD-096][], [GAP-LEAD-129][], [GAP-LEAD-130][]
- [GAP-LEAD-131][], [GAP-LEAD-133][], [GAP-LEAD-134][], [GAP-LEAD-135][], [GAP-PLAT-26][], [GAP-PLAT-29][], [GAP-PLAT-30][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][]
- [GAP-VIS-044][], [GAP-VIS-045][], [GAP-VIS-046][]

- **Related only:** [GAP-PLAT-74][]

<a id="shutdown-r6"></a>
##### [R6](target-state-architecture.md#r6) — Sales Operations Manager

- **Shutdown:** [GAP-ACT-71][], [GAP-ACT-72][], [GAP-ACT-73][], [GAP-ACT-74][], [GAP-ACT-80][], [GAP-LEAD-095][], [GAP-LEAD-097][], [GAP-LEAD-098][], [GAP-OUTC-10][], [GAP-OUTC-11][], [GAP-VIS-072][], [GAP-VIS-073][]

- **Related only:** [GAP-CONV-10][]

<a id="shutdown-r7"></a>
##### [R7](target-state-architecture.md#r7) — Sales Operations Manager for partner portal/grades; Marketing Operations Manager for directories

- **Shutdown:** [GAP-CONV-07][], [GAP-CUST-05][], [GAP-DUPE-36][], [GAP-LEAD-132][], [GAP-PLAT-34][], [GAP-VIS-124][]

<a id="shutdown-r8"></a>
##### [R8](target-state-architecture.md#r8) — Security and Access Owner with Sales Operations Manager and affected calendar owners

- **Shutdown:** [GAP-PLAT-01][], [GAP-VIS-147][]

<a id="shutdown-r9"></a>
##### [R9](target-state-architecture.md#r9) — Security and Access Owner for access and purge; Integration Owner for jobs and endpoints

- **Shutdown:** [GAP-VIS-010][]

- **Related only:** [GAP-PLAT-38][]

<a id="shutdown-r10"></a>
##### [R10](target-state-architecture.md#r10) — Enterprise Architect with Procurement and Vendor Management

- **Shutdown:** [GAP-DUPE-09][], [GAP-DUPE-10][], [GAP-DUPE-35][], [GAP-LEAD-018][], [GAP-LEAD-021][], [GAP-LEAD-050][], [GAP-LEAD-051][], [GAP-LEAD-052][], [GAP-LEAD-053][], [GAP-LEAD-054][], [GAP-LEAD-055][], [GAP-LEAD-056][]
- [GAP-LEAD-057][], [GAP-LEAD-058][], [GAP-LEAD-134][], [GAP-PLAT-44][], [GAP-PLAT-45][], [GAP-PLAT-57][], [GAP-VIS-039][], [GAP-VIS-040][], [GAP-VIS-041][], [GAP-VIS-042][], [GAP-VIS-043][], [GAP-VIS-044][]
- [GAP-VIS-045][], [GAP-VIS-046][]

<a id="shutdown-r11"></a>
##### [R11](target-state-architecture.md#r11) — Enterprise Architect routes final sign-off to each accountable process owner; Security and Access Owner approves disposition with Finance Process Owner where financial

- **Shutdown:** [GAP-ACT-09][], [GAP-ACT-87][], [GAP-ASGN-59][], [GAP-PLAT-105][], [GAP-PLAT-106][], [GAP-PLAT-107][], [GAP-PLAT-112][], [GAP-PLAT-115][], [GAP-PLAT-116][], [GAP-VIS-004][], [GAP-VIS-055][], [GAP-VIS-070][]
- [GAP-VIS-074][], [GAP-VIS-075][], [GAP-VIS-078][], [GAP-VIS-106][], [GAP-VIS-110][], [GAP-VIS-111][], [GAP-VIS-112][], [GAP-VIS-115][], [GAP-VIS-191][], [GAP-VIS-192][]

[GAP-ACT-02]: #gap-act-02
[GAP-ACT-08]: #gap-act-08
[GAP-ACT-09]: #gap-act-09
[GAP-ACT-10]: #gap-act-10
[GAP-ACT-11]: #gap-act-11
[GAP-ACT-16]: #gap-act-16
[GAP-ACT-20]: #gap-act-20
[GAP-ACT-21]: #gap-act-21
[GAP-ACT-28]: #gap-act-28
[GAP-ACT-42]: #gap-act-42
[GAP-ACT-49]: #gap-act-49
[GAP-ACT-50]: #gap-act-50
[GAP-ACT-52]: #gap-act-52
[GAP-ACT-67]: #gap-act-67
[GAP-ACT-69]: #gap-act-69
[GAP-ACT-70]: #gap-act-70
[GAP-ACT-71]: #gap-act-71
[GAP-ACT-72]: #gap-act-72
[GAP-ACT-73]: #gap-act-73
[GAP-ACT-74]: #gap-act-74
[GAP-ACT-75]: #gap-act-75
[GAP-ACT-76]: #gap-act-76
[GAP-ACT-80]: #gap-act-80
[GAP-ACT-81]: #gap-act-81
[GAP-ACT-87]: #gap-act-87
[GAP-ACT-88]: #gap-act-88
[GAP-ACT-89]: #gap-act-89
[GAP-ACT-95]: #gap-act-95
[GAP-ACT-96]: #gap-act-96
[GAP-ACT-97]: #gap-act-97
[GAP-ACT-98]: #gap-act-98
[GAP-ASGN-07]: #gap-asgn-07
[GAP-ASGN-08]: #gap-asgn-08
[GAP-ASGN-13]: #gap-asgn-13
[GAP-ASGN-14]: #gap-asgn-14
[GAP-ASGN-30]: #gap-asgn-30
[GAP-ASGN-31]: #gap-asgn-31
[GAP-ASGN-32]: #gap-asgn-32
[GAP-ASGN-33]: #gap-asgn-33
[GAP-ASGN-36]: #gap-asgn-36
[GAP-ASGN-45]: #gap-asgn-45
[GAP-ASGN-47]: #gap-asgn-47
[GAP-ASGN-48]: #gap-asgn-48
[GAP-ASGN-49]: #gap-asgn-49
[GAP-ASGN-50]: #gap-asgn-50
[GAP-ASGN-51]: #gap-asgn-51
[GAP-ASGN-52]: #gap-asgn-52
[GAP-ASGN-53]: #gap-asgn-53
[GAP-ASGN-54]: #gap-asgn-54
[GAP-ASGN-55]: #gap-asgn-55
[GAP-ASGN-56]: #gap-asgn-56
[GAP-ASGN-58]: #gap-asgn-58
[GAP-ASGN-59]: #gap-asgn-59
[GAP-ASGN-64]: #gap-asgn-64
[GAP-ASGN-66]: #gap-asgn-66
[GAP-CONV-02]: #gap-conv-02
[GAP-CONV-05]: #gap-conv-05
[GAP-CONV-07]: #gap-conv-07
[GAP-CONV-08]: #gap-conv-08
[GAP-CONV-09]: #gap-conv-09
[GAP-CONV-10]: #gap-conv-10
[GAP-CONV-11]: #gap-conv-11
[GAP-CONV-13]: #gap-conv-13
[GAP-CONV-14]: #gap-conv-14
[GAP-CONV-24]: #gap-conv-24
[GAP-CUST-02]: #gap-cust-02
[GAP-CUST-04]: #gap-cust-04
[GAP-CUST-05]: #gap-cust-05
[GAP-CUST-06]: #gap-cust-06
[GAP-CUST-07]: #gap-cust-07
[GAP-CUST-08]: #gap-cust-08
[GAP-CUST-09]: #gap-cust-09
[GAP-CUST-10]: #gap-cust-10
[GAP-CUST-12]: #gap-cust-12
[GAP-CUST-14]: #gap-cust-14
[GAP-CUST-16]: #gap-cust-16
[GAP-CUST-17]: #gap-cust-17
[GAP-CUST-26]: #gap-cust-26
[GAP-CUST-27]: #gap-cust-27
[GAP-CUST-29]: #gap-cust-29
[GAP-CUST-31]: #gap-cust-31
[GAP-CUST-35]: #gap-cust-35
[GAP-CUST-46]: #gap-cust-46
[GAP-CUST-47]: #gap-cust-47
[GAP-CUST-48]: #gap-cust-48
[GAP-CUST-49]: #gap-cust-49
[GAP-CUST-50]: #gap-cust-50
[GAP-CUST-51]: #gap-cust-51
[GAP-CUST-52]: #gap-cust-52
[GAP-CUST-53]: #gap-cust-53
[GAP-CUST-54]: #gap-cust-54
[GAP-CUST-55]: #gap-cust-55
[GAP-CUST-56]: #gap-cust-56
[GAP-CUST-57]: #gap-cust-57
[GAP-CUST-58]: #gap-cust-58
[GAP-CUST-59]: #gap-cust-59
[GAP-CUST-60]: #gap-cust-60
[GAP-CUST-61]: #gap-cust-61
[GAP-CUST-62]: #gap-cust-62
[GAP-CUST-63]: #gap-cust-63
[GAP-CUST-64]: #gap-cust-64
[GAP-CUST-70]: #gap-cust-70
[GAP-CUST-71]: #gap-cust-71
[GAP-CUST-72]: #gap-cust-72
[GAP-CUST-73]: #gap-cust-73
[GAP-CUST-75]: #gap-cust-75
[GAP-CUST-76]: #gap-cust-76
[GAP-CUST-77]: #gap-cust-77
[GAP-DUPE-03]: #gap-dupe-03
[GAP-DUPE-07]: #gap-dupe-07
[GAP-DUPE-08]: #gap-dupe-08
[GAP-DUPE-09]: #gap-dupe-09
[GAP-DUPE-10]: #gap-dupe-10
[GAP-DUPE-19]: #gap-dupe-19
[GAP-DUPE-25]: #gap-dupe-25
[GAP-DUPE-27]: #gap-dupe-27
[GAP-DUPE-31]: #gap-dupe-31
[GAP-DUPE-32]: #gap-dupe-32
[GAP-DUPE-33]: #gap-dupe-33
[GAP-DUPE-34]: #gap-dupe-34
[GAP-DUPE-35]: #gap-dupe-35
[GAP-DUPE-36]: #gap-dupe-36
[GAP-DUPE-37]: #gap-dupe-37
[GAP-DUPE-38]: #gap-dupe-38
[GAP-DUPE-39]: #gap-dupe-39
[GAP-LEAD-006]: #gap-lead-006
[GAP-LEAD-007]: #gap-lead-007
[GAP-LEAD-008]: #gap-lead-008
[GAP-LEAD-009]: #gap-lead-009
[GAP-LEAD-010]: #gap-lead-010
[GAP-LEAD-011]: #gap-lead-011
[GAP-LEAD-012]: #gap-lead-012
[GAP-LEAD-013]: #gap-lead-013
[GAP-LEAD-014]: #gap-lead-014
[GAP-LEAD-015]: #gap-lead-015
[GAP-LEAD-017]: #gap-lead-017
[GAP-LEAD-018]: #gap-lead-018
[GAP-LEAD-019]: #gap-lead-019
[GAP-LEAD-021]: #gap-lead-021
[GAP-LEAD-022]: #gap-lead-022
[GAP-LEAD-024]: #gap-lead-024
[GAP-LEAD-025]: #gap-lead-025
[GAP-LEAD-026]: #gap-lead-026
[GAP-LEAD-027]: #gap-lead-027
[GAP-LEAD-028]: #gap-lead-028
[GAP-LEAD-029]: #gap-lead-029
[GAP-LEAD-030]: #gap-lead-030
[GAP-LEAD-031]: #gap-lead-031
[GAP-LEAD-032]: #gap-lead-032
[GAP-LEAD-033]: #gap-lead-033
[GAP-LEAD-034]: #gap-lead-034
[GAP-LEAD-035]: #gap-lead-035
[GAP-LEAD-036]: #gap-lead-036
[GAP-LEAD-037]: #gap-lead-037
[GAP-LEAD-038]: #gap-lead-038
[GAP-LEAD-039]: #gap-lead-039
[GAP-LEAD-040]: #gap-lead-040
[GAP-LEAD-041]: #gap-lead-041
[GAP-LEAD-042]: #gap-lead-042
[GAP-LEAD-043]: #gap-lead-043
[GAP-LEAD-044]: #gap-lead-044
[GAP-LEAD-045]: #gap-lead-045
[GAP-LEAD-046]: #gap-lead-046
[GAP-LEAD-047]: #gap-lead-047
[GAP-LEAD-048]: #gap-lead-048
[GAP-LEAD-049]: #gap-lead-049
[GAP-LEAD-050]: #gap-lead-050
[GAP-LEAD-051]: #gap-lead-051
[GAP-LEAD-052]: #gap-lead-052
[GAP-LEAD-053]: #gap-lead-053
[GAP-LEAD-054]: #gap-lead-054
[GAP-LEAD-055]: #gap-lead-055
[GAP-LEAD-056]: #gap-lead-056
[GAP-LEAD-057]: #gap-lead-057
[GAP-LEAD-058]: #gap-lead-058
[GAP-LEAD-061]: #gap-lead-061
[GAP-LEAD-062]: #gap-lead-062
[GAP-LEAD-065]: #gap-lead-065
[GAP-LEAD-066]: #gap-lead-066
[GAP-LEAD-067]: #gap-lead-067
[GAP-LEAD-070]: #gap-lead-070
[GAP-LEAD-077]: #gap-lead-077
[GAP-LEAD-078]: #gap-lead-078
[GAP-LEAD-079]: #gap-lead-079
[GAP-LEAD-087]: #gap-lead-087
[GAP-LEAD-088]: #gap-lead-088
[GAP-LEAD-089]: #gap-lead-089
[GAP-LEAD-091]: #gap-lead-091
[GAP-LEAD-092]: #gap-lead-092
[GAP-LEAD-093]: #gap-lead-093
[GAP-LEAD-095]: #gap-lead-095
[GAP-LEAD-096]: #gap-lead-096
[GAP-LEAD-097]: #gap-lead-097
[GAP-LEAD-098]: #gap-lead-098
[GAP-LEAD-099]: #gap-lead-099
[GAP-LEAD-100]: #gap-lead-100
[GAP-LEAD-102]: #gap-lead-102
[GAP-LEAD-103]: #gap-lead-103
[GAP-LEAD-104]: #gap-lead-104
[GAP-LEAD-105]: #gap-lead-105
[GAP-LEAD-120]: #gap-lead-120
[GAP-LEAD-121]: #gap-lead-121
[GAP-LEAD-122]: #gap-lead-122
[GAP-LEAD-123]: #gap-lead-123
[GAP-LEAD-124]: #gap-lead-124
[GAP-LEAD-125]: #gap-lead-125
[GAP-LEAD-126]: #gap-lead-126
[GAP-LEAD-127]: #gap-lead-127
[GAP-LEAD-128]: #gap-lead-128
[GAP-LEAD-129]: #gap-lead-129
[GAP-LEAD-130]: #gap-lead-130
[GAP-LEAD-131]: #gap-lead-131
[GAP-LEAD-132]: #gap-lead-132
[GAP-LEAD-133]: #gap-lead-133
[GAP-LEAD-134]: #gap-lead-134
[GAP-LEAD-135]: #gap-lead-135
[GAP-LEAD-136]: #gap-lead-136
[GAP-LEAD-137]: #gap-lead-137
[GAP-LEAD-138]: #gap-lead-138
[GAP-LEAD-139]: #gap-lead-139
[GAP-LEAD-140]: #gap-lead-140
[GAP-LEAD-141]: #gap-lead-141
[GAP-LEAD-142]: #gap-lead-142
[GAP-OUTC-08]: #gap-outc-08
[GAP-OUTC-09]: #gap-outc-09
[GAP-OUTC-10]: #gap-outc-10
[GAP-OUTC-11]: #gap-outc-11
[GAP-OUTC-13]: #gap-outc-13
[GAP-OUTC-19]: #gap-outc-19
[GAP-PLAT-01]: #gap-plat-01
[GAP-PLAT-02]: #gap-plat-02
[GAP-PLAT-08]: #gap-plat-08
[GAP-PLAT-09]: #gap-plat-09
[GAP-PLAT-10]: #gap-plat-10
[GAP-PLAT-100]: #gap-plat-100
[GAP-PLAT-102]: #gap-plat-102
[GAP-PLAT-103]: #gap-plat-103
[GAP-PLAT-104]: #gap-plat-104
[GAP-PLAT-105]: #gap-plat-105
[GAP-PLAT-106]: #gap-plat-106
[GAP-PLAT-107]: #gap-plat-107
[GAP-PLAT-108]: #gap-plat-108
[GAP-PLAT-109]: #gap-plat-109
[GAP-PLAT-11]: #gap-plat-11
[GAP-PLAT-110]: #gap-plat-110
[GAP-PLAT-111]: #gap-plat-111
[GAP-PLAT-112]: #gap-plat-112
[GAP-PLAT-113]: #gap-plat-113
[GAP-PLAT-114]: #gap-plat-114
[GAP-PLAT-115]: #gap-plat-115
[GAP-PLAT-116]: #gap-plat-116
[GAP-PLAT-117]: #gap-plat-117
[GAP-PLAT-118]: #gap-plat-118
[GAP-PLAT-120]: #gap-plat-120
[GAP-PLAT-121]: #gap-plat-121
[GAP-PLAT-122]: #gap-plat-122
[GAP-PLAT-127]: #gap-plat-127
[GAP-PLAT-128]: #gap-plat-128
[GAP-PLAT-14]: #gap-plat-14
[GAP-PLAT-15]: #gap-plat-15
[GAP-PLAT-16]: #gap-plat-16
[GAP-PLAT-17]: #gap-plat-17
[GAP-PLAT-18]: #gap-plat-18
[GAP-PLAT-19]: #gap-plat-19
[GAP-PLAT-20]: #gap-plat-20
[GAP-PLAT-21]: #gap-plat-21
[GAP-PLAT-22]: #gap-plat-22
[GAP-PLAT-23]: #gap-plat-23
[GAP-PLAT-24]: #gap-plat-24
[GAP-PLAT-25]: #gap-plat-25
[GAP-PLAT-26]: #gap-plat-26
[GAP-PLAT-27]: #gap-plat-27
[GAP-PLAT-28]: #gap-plat-28
[GAP-PLAT-29]: #gap-plat-29
[GAP-PLAT-30]: #gap-plat-30
[GAP-PLAT-31]: #gap-plat-31
[GAP-PLAT-32]: #gap-plat-32
[GAP-PLAT-33]: #gap-plat-33
[GAP-PLAT-34]: #gap-plat-34
[GAP-PLAT-35]: #gap-plat-35
[GAP-PLAT-36]: #gap-plat-36
[GAP-PLAT-37]: #gap-plat-37
[GAP-PLAT-38]: #gap-plat-38
[GAP-PLAT-39]: #gap-plat-39
[GAP-PLAT-40]: #gap-plat-40
[GAP-PLAT-41]: #gap-plat-41
[GAP-PLAT-42]: #gap-plat-42
[GAP-PLAT-43]: #gap-plat-43
[GAP-PLAT-44]: #gap-plat-44
[GAP-PLAT-45]: #gap-plat-45
[GAP-PLAT-46]: #gap-plat-46
[GAP-PLAT-47]: #gap-plat-47
[GAP-PLAT-48]: #gap-plat-48
[GAP-PLAT-49]: #gap-plat-49
[GAP-PLAT-50]: #gap-plat-50
[GAP-PLAT-51]: #gap-plat-51
[GAP-PLAT-52]: #gap-plat-52
[GAP-PLAT-53]: #gap-plat-53
[GAP-PLAT-54]: #gap-plat-54
[GAP-PLAT-55]: #gap-plat-55
[GAP-PLAT-56]: #gap-plat-56
[GAP-PLAT-57]: #gap-plat-57
[GAP-PLAT-58]: #gap-plat-58
[GAP-PLAT-59]: #gap-plat-59
[GAP-PLAT-60]: #gap-plat-60
[GAP-PLAT-61]: #gap-plat-61
[GAP-PLAT-62]: #gap-plat-62
[GAP-PLAT-63]: #gap-plat-63
[GAP-PLAT-64]: #gap-plat-64
[GAP-PLAT-65]: #gap-plat-65
[GAP-PLAT-66]: #gap-plat-66
[GAP-PLAT-67]: #gap-plat-67
[GAP-PLAT-68]: #gap-plat-68
[GAP-PLAT-69]: #gap-plat-69
[GAP-PLAT-70]: #gap-plat-70
[GAP-PLAT-71]: #gap-plat-71
[GAP-PLAT-72]: #gap-plat-72
[GAP-PLAT-73]: #gap-plat-73
[GAP-PLAT-74]: #gap-plat-74
[GAP-PLAT-75]: #gap-plat-75
[GAP-PLAT-77]: #gap-plat-77
[GAP-PLAT-78]: #gap-plat-78
[GAP-PLAT-79]: #gap-plat-79
[GAP-QUOTE-01]: #gap-quote-01
[GAP-QUOTE-02]: #gap-quote-02
[GAP-QUOTE-03]: #gap-quote-03
[GAP-QUOTE-04]: #gap-quote-04
[GAP-QUOTE-05]: #gap-quote-05
[GAP-QUOTE-06]: #gap-quote-06
[GAP-QUOTE-07]: #gap-quote-07
[GAP-QUOTE-08]: #gap-quote-08
[GAP-QUOTE-09]: #gap-quote-09
[GAP-QUOTE-10]: #gap-quote-10
[GAP-QUOTE-11]: #gap-quote-11
[GAP-QUOTE-12]: #gap-quote-12
[GAP-QUOTE-13]: #gap-quote-13
[GAP-QUOTE-14]: #gap-quote-14
[GAP-QUOTE-15]: #gap-quote-15
[GAP-QUOTE-16]: #gap-quote-16
[GAP-QUOTE-17]: #gap-quote-17
[GAP-QUOTE-18]: #gap-quote-18
[GAP-QUOTE-19]: #gap-quote-19
[GAP-QUOTE-20]: #gap-quote-20
[GAP-QUOTE-21]: #gap-quote-21
[GAP-QUOTE-22]: #gap-quote-22
[GAP-QUOTE-23]: #gap-quote-23
[GAP-QUOTE-24]: #gap-quote-24
[GAP-QUOTE-25]: #gap-quote-25
[GAP-QUOTE-26]: #gap-quote-26
[GAP-QUOTE-27]: #gap-quote-27
[GAP-QUOTE-28]: #gap-quote-28
[GAP-QUOTE-29]: #gap-quote-29
[GAP-QUOTE-30]: #gap-quote-30
[GAP-QUOTE-31]: #gap-quote-31
[GAP-QUOTE-32]: #gap-quote-32
[GAP-QUOTE-33]: #gap-quote-33
[GAP-QUOTE-34]: #gap-quote-34
[GAP-QUOTE-35]: #gap-quote-35
[GAP-SCORE-19]: #gap-score-19
[GAP-SCORE-20]: #gap-score-20
[GAP-SCORE-21]: #gap-score-21
[GAP-SCORE-22]: #gap-score-22
[GAP-SCORE-27]: #gap-score-27
[GAP-SCORE-29]: #gap-score-29
[GAP-SCORE-44]: #gap-score-44
[GAP-SCORE-45]: #gap-score-45
[GAP-STAGE-07]: #gap-stage-07
[GAP-STAGE-08]: #gap-stage-08
[GAP-STAGE-20]: #gap-stage-20
[GAP-STAGE-21]: #gap-stage-21
[GAP-VIS-004]: #gap-vis-004
[GAP-VIS-005]: #gap-vis-005
[GAP-VIS-006]: #gap-vis-006
[GAP-VIS-010]: #gap-vis-010
[GAP-VIS-012]: #gap-vis-012
[GAP-VIS-017]: #gap-vis-017
[GAP-VIS-018]: #gap-vis-018
[GAP-VIS-022]: #gap-vis-022
[GAP-VIS-023]: #gap-vis-023
[GAP-VIS-024]: #gap-vis-024
[GAP-VIS-025]: #gap-vis-025
[GAP-VIS-026]: #gap-vis-026
[GAP-VIS-027]: #gap-vis-027
[GAP-VIS-028]: #gap-vis-028
[GAP-VIS-029]: #gap-vis-029
[GAP-VIS-030]: #gap-vis-030
[GAP-VIS-031]: #gap-vis-031
[GAP-VIS-032]: #gap-vis-032
[GAP-VIS-033]: #gap-vis-033
[GAP-VIS-034]: #gap-vis-034
[GAP-VIS-035]: #gap-vis-035
[GAP-VIS-036]: #gap-vis-036
[GAP-VIS-037]: #gap-vis-037
[GAP-VIS-038]: #gap-vis-038
[GAP-VIS-039]: #gap-vis-039
[GAP-VIS-040]: #gap-vis-040
[GAP-VIS-041]: #gap-vis-041
[GAP-VIS-042]: #gap-vis-042
[GAP-VIS-043]: #gap-vis-043
[GAP-VIS-044]: #gap-vis-044
[GAP-VIS-045]: #gap-vis-045
[GAP-VIS-046]: #gap-vis-046
[GAP-VIS-051]: #gap-vis-051
[GAP-VIS-055]: #gap-vis-055
[GAP-VIS-056]: #gap-vis-056
[GAP-VIS-057]: #gap-vis-057
[GAP-VIS-058]: #gap-vis-058
[GAP-VIS-059]: #gap-vis-059
[GAP-VIS-060]: #gap-vis-060
[GAP-VIS-070]: #gap-vis-070
[GAP-VIS-072]: #gap-vis-072
[GAP-VIS-073]: #gap-vis-073
[GAP-VIS-074]: #gap-vis-074
[GAP-VIS-075]: #gap-vis-075
[GAP-VIS-076]: #gap-vis-076
[GAP-VIS-078]: #gap-vis-078
[GAP-VIS-080]: #gap-vis-080
[GAP-VIS-081]: #gap-vis-081
[GAP-VIS-082]: #gap-vis-082
[GAP-VIS-083]: #gap-vis-083
[GAP-VIS-084]: #gap-vis-084
[GAP-VIS-085]: #gap-vis-085
[GAP-VIS-086]: #gap-vis-086
[GAP-VIS-087]: #gap-vis-087
[GAP-VIS-088]: #gap-vis-088
[GAP-VIS-089]: #gap-vis-089
[GAP-VIS-090]: #gap-vis-090
[GAP-VIS-091]: #gap-vis-091
[GAP-VIS-094]: #gap-vis-094
[GAP-VIS-101]: #gap-vis-101
[GAP-VIS-102]: #gap-vis-102
[GAP-VIS-105]: #gap-vis-105
[GAP-VIS-106]: #gap-vis-106
[GAP-VIS-110]: #gap-vis-110
[GAP-VIS-111]: #gap-vis-111
[GAP-VIS-112]: #gap-vis-112
[GAP-VIS-115]: #gap-vis-115
[GAP-VIS-121]: #gap-vis-121
[GAP-VIS-124]: #gap-vis-124
[GAP-VIS-125]: #gap-vis-125
[GAP-VIS-126]: #gap-vis-126
[GAP-VIS-146]: #gap-vis-146
[GAP-VIS-147]: #gap-vis-147
[GAP-VIS-154]: #gap-vis-154
[GAP-VIS-167]: #gap-vis-167
[GAP-VIS-175]: #gap-vis-175
[GAP-VIS-176]: #gap-vis-176
[GAP-VIS-177]: #gap-vis-177
[GAP-VIS-178]: #gap-vis-178
[GAP-VIS-179]: #gap-vis-179
[GAP-VIS-180]: #gap-vis-180
[GAP-VIS-181]: #gap-vis-181
[GAP-VIS-182]: #gap-vis-182
[GAP-VIS-183]: #gap-vis-183
[GAP-VIS-184]: #gap-vis-184
[GAP-VIS-185]: #gap-vis-185
[GAP-VIS-186]: #gap-vis-186
[GAP-VIS-187]: #gap-vis-187
[GAP-VIS-188]: #gap-vis-188
[GAP-VIS-189]: #gap-vis-189
[GAP-VIS-190]: #gap-vis-190
[GAP-VIS-191]: #gap-vis-191
[GAP-VIS-192]: #gap-vis-192

### Full assessment by capability

Material decisions are listed by capability. Direct fits follow separately. The CSV also records the decision owners, open evidence and prospective acceptance checks.

<a id="assessment-lead"></a>
#### Lead and opportunity creation

Compare proposed defaults, intake channels, and import options, including choices still open for file handling and attribution.

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-lead-001"></a>[GAP-LEAD-001](#trace-gap-lead-001) | Precedence for ordinary creation defaults | Change | Configure | Proposed |
| <a id="gap-lead-002"></a>[GAP-LEAD-002](#trace-gap-lead-002) | Default salesperson | Change | Configure | Proposed |
| <a id="gap-lead-003"></a>[GAP-LEAD-003](#trace-gap-lead-003) | Explicit Lead and Opportunity entry | Change | Standard | Proposed |
| <a id="gap-lead-004"></a>[GAP-LEAD-004](#trace-gap-lead-004) | Create object validation | Change | Configure | Proposed |
| <a id="gap-lead-005"></a>[GAP-LEAD-005](#trace-gap-lead-005) | Spreadsheet create and update keys | Change | Configure | Proposed |
| <a id="gap-lead-006"></a>[GAP-LEAD-006](#trace-gap-lead-006) | New inbound mail supplies CRM intake values | Change | Custom | Proposed |
| <a id="gap-lead-007"></a>[GAP-LEAD-007](#trace-gap-lead-007) | Team inbox defaults and refresh | Change | Custom | Proposed |
| <a id="gap-lead-008"></a>[GAP-LEAD-008](#trace-gap-lead-008) | Trusted website routing and medium defaults | Change | Pending review | Pending |
| <a id="gap-lead-009"></a>[GAP-LEAD-009](#trace-gap-lead-009) | Chatbot Lead eligibility and routing | Change | Pending review | Pending |
| <a id="gap-lead-010"></a>[GAP-LEAD-010](#trace-gap-lead-010) | Retire the titled chat command | Retire | Standard | Proposed |
| <a id="gap-lead-011"></a>[GAP-LEAD-011](#trace-gap-lead-011) | Chatbot visitor and source attribution | Pending review | Pending review | Pending |
| <a id="gap-lead-012"></a>[GAP-LEAD-012](#trace-gap-lead-012) | Individually completed survey responses | Change | Pending review | Pending |
| <a id="gap-lead-013"></a>[GAP-LEAD-013](#trace-gap-lead-013) | Event state and attendee eligibility | Change | Pending review | Pending |
| <a id="gap-lead-014"></a>[GAP-LEAD-014](#trace-gap-lead-014) | Event answers in Lead notes | Pending review | Pending review | Pending |
| <a id="gap-lead-015"></a>[GAP-LEAD-015](#trace-gap-lead-015) | Refresh the same registration-keyed Lead | Change | Pending review | Pending |
| <a id="gap-lead-016"></a>[GAP-LEAD-016](#trace-gap-lead-016) | Mail plug-in creates a CRM record from an email | Change | Pending review | Pending |
| <a id="gap-lead-017"></a>[GAP-LEAD-017](#trace-gap-lead-017) | Mining channel retirement or Lead-only product | Retire | Pending review | Pending |
| <a id="gap-lead-018"></a>[GAP-LEAD-018](#trace-gap-lead-018) | Website reveal retirement or Lead-only product | Retire | Pending review | Pending |
| <a id="gap-lead-019"></a>[GAP-LEAD-019](#trace-gap-lead-019) | Partner portal creates its own opportunity | Change | Pending review | Pending |
| <a id="gap-lead-020"></a>[GAP-LEAD-020](#trace-gap-lead-020) | Copy clears a missing or inactive source salesperson | Change | Configure | Proposed |
| <a id="gap-lead-021"></a>[GAP-LEAD-021](#trace-gap-lead-021) | Reveal duplicate-address suppression | Pending review | Pending review | Pending |
| <a id="gap-lead-022"></a>[GAP-LEAD-022](#trace-gap-lead-022) | CRM tag names are mandatory and unique | Change | Configure | Proposed |
| <a id="gap-lead-023"></a>[GAP-LEAD-023](#trace-gap-lead-023) | Team form offers inbound alias controls for enabled CRM modes | Change | Configure | Proposed |
| <a id="gap-lead-024"></a>[GAP-LEAD-024](#trace-gap-lead-024) | Survey eligibility editor | Change | Configure | Proposed |
| <a id="gap-lead-025"></a>[GAP-LEAD-025](#trace-gap-lead-025) | Imported registration admission | Pending review | Pending review | Pending |
| <a id="gap-lead-026"></a>[GAP-LEAD-026](#trace-gap-lead-026) | One threshold for event backfill | Pending review | Pending review | Pending |
| <a id="gap-lead-027"></a>[GAP-LEAD-027](#trace-gap-lead-027) | Feedback for a queued event backfill | Pending review | Pending review | Pending |
| <a id="gap-lead-028"></a>[GAP-LEAD-028](#trace-gap-lead-028) | Resume a partially completed event backfill | Pending review | Pending review | Pending |
| <a id="gap-lead-029"></a>[GAP-LEAD-029](#trace-gap-lead-029) | Event visitor and language attribution | Pending review | Pending review | Pending |
| <a id="gap-lead-030"></a>[GAP-LEAD-030](#trace-gap-lead-030) | Event notes after attendee edits | Pending review | Pending review | Pending |
| <a id="gap-lead-031"></a>[GAP-LEAD-031](#trace-gap-lead-031) | Contact changes in order groups | Pending review | Pending review | Pending |
| <a id="gap-lead-032"></a>[GAP-LEAD-032](#trace-gap-lead-032) | Event grouping selector | Change | Configure | Proposed |
| <a id="gap-lead-033"></a>[GAP-LEAD-033](#trace-gap-lead-033) | Provision missing event registrations | Change | Pending review | Pending |
| <a id="gap-lead-034"></a>[GAP-LEAD-034](#trace-gap-lead-034) | Website form route eligibility and safe rendering | Change | Pending review | Pending |
| <a id="gap-lead-035"></a>[GAP-LEAD-035](#trace-gap-lead-035) | Website upload policy | Pending review | Pending review | Pending |
| <a id="gap-lead-036"></a>[GAP-LEAD-036](#trace-gap-lead-036) | Website default team selector | Change | Configure | Proposed |
| <a id="gap-lead-037"></a>[GAP-LEAD-037](#trace-gap-lead-037) | Website salesperson choices | Change | Configure | Proposed |
| <a id="gap-lead-038"></a>[GAP-LEAD-038](#trace-gap-lead-038) | Retire blank chat command guidance | Retire | Standard | Proposed |
| <a id="gap-lead-039"></a>[GAP-LEAD-039](#trace-gap-lead-039) | Visitor attribution after manual chat entry | Pending review | Pending review | Pending |
| <a id="gap-lead-040"></a>[GAP-LEAD-040](#trace-gap-lead-040) | Repair protected attribution mappings | Change | Configure | Proposed |
| <a id="gap-lead-041"></a>[GAP-LEAD-041](#trace-gap-lead-041) | Retire attribution values by key; preserve historical labels | Change | Configure | Proposed |
| <a id="gap-lead-042"></a>[GAP-LEAD-042](#trace-gap-lead-042) | Mining request defaults | Pending review | Pending review | Pending |
| <a id="gap-lead-043"></a>[GAP-LEAD-043](#trace-gap-lead-043) | Mining team fallback | Pending review | Pending review | Pending |
| <a id="gap-lead-044"></a>[GAP-LEAD-044](#trace-gap-lead-044) | Mining submit, retry and completion controls | Pending review | Pending review | Pending |
| <a id="gap-lead-045"></a>[GAP-LEAD-045](#trace-gap-lead-045) | Mining count and size bounds | Pending review | Pending review | Pending |
| <a id="gap-lead-046"></a>[GAP-LEAD-046](#trace-gap-lead-046) | Mining geography and stale states | Pending review | Pending review | Pending |
| <a id="gap-lead-047"></a>[GAP-LEAD-047](#trace-gap-lead-047) | Mining insufficient credits | Pending review | Pending review | Pending |
| <a id="gap-lead-048"></a>[GAP-LEAD-048](#trace-gap-lead-048) | Mining empty results | Pending review | Pending review | Pending |
| <a id="gap-lead-049"></a>[GAP-LEAD-049](#trace-gap-lead-049) | Mining service failures | Pending review | Pending review | Pending |
| <a id="gap-lead-050"></a>[GAP-LEAD-050](#trace-gap-lead-050) | Eligible visits and unique reveal queue entries | Pending review | Pending review | Pending |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-lead-051"></a>[GAP-LEAD-051](#trace-gap-lead-051) | Reveal page expression validation | Pending review | Pending review | Pending |
| <a id="gap-lead-052"></a>[GAP-LEAD-052](#trace-gap-lead-052) | Reveal contact count limit | Pending review | Pending review | Pending |
| <a id="gap-lead-053"></a>[GAP-LEAD-053](#trace-gap-lead-053) | Reveal company versus people request fields | Pending review | Pending review | Pending |
| <a id="gap-lead-054"></a>[GAP-LEAD-054](#trace-gap-lead-054) | Reveal schedule and bounded batches | Pending review | Pending review | Pending |
| <a id="gap-lead-055"></a>[GAP-LEAD-055](#trace-gap-lead-055) | Reveal acknowledgement without creation | Pending review | Pending review | Pending |
| <a id="gap-lead-056"></a>[GAP-LEAD-056](#trace-gap-lead-056) | Reveal Not Found and omitted responses | Pending review | Pending review | Pending |
| <a id="gap-lead-057"></a>[GAP-LEAD-057](#trace-gap-lead-057) | Reveal credit shortage versus service failure | Pending review | Pending review | Pending |
| <a id="gap-lead-058"></a>[GAP-LEAD-058](#trace-gap-lead-058) | Reveal Not Found retention boundary | Pending review | Pending review | Pending |
| <a id="gap-lead-059"></a>[GAP-LEAD-059](#trace-gap-lead-059) | Pipeline column supplies the initial stage | Change | Configure | Proposed |
| <a id="gap-lead-060"></a>[GAP-LEAD-060](#trace-gap-lead-060) | Forecast group supplies the expected closing date | Change | Configure | Proposed |
| <a id="gap-lead-061"></a>[GAP-LEAD-061](#trace-gap-lead-061) | Team Leads defaults to a lead for that team | Retire | Configure | Proposed |
| <a id="gap-lead-062"></a>[GAP-LEAD-062](#trace-gap-lead-062) | Team Opportunity actions default team, type and salesperson | Retire | Configure | Proposed |
| <a id="gap-lead-063"></a>[GAP-LEAD-063](#trace-gap-lead-063) | Board team selection defaults New to that team | Change | Configure | Proposed |
| <a id="gap-lead-064"></a>[GAP-LEAD-064](#trace-gap-lead-064) | Generate import keeps the current CRM model and context | Change | Configure | Proposed |
| <a id="gap-lead-065"></a>[GAP-LEAD-065](#trace-gap-lead-065) | Generate lets administrators install unavailable lead channels | Retire | Configure | Proposed |
| <a id="gap-lead-066"></a>[GAP-LEAD-066](#trace-gap-lead-066) | Generate opens a request instead of granting channel access | Retire | Configure | Proposed |
| <a id="gap-lead-067"></a>[GAP-LEAD-067](#trace-gap-lead-067) | Tracking cookies can replace omitted attribution defaults | Pending review | Pending review | Pending |
| <a id="gap-lead-068"></a>[GAP-LEAD-068](#trace-gap-lead-068) | New records default to active | Change | Configure | Proposed |
| <a id="gap-lead-069"></a>[GAP-LEAD-069](#trace-gap-lead-069) | New records default to Low priority | Keep | Configure | Proposed |
| <a id="gap-lead-070"></a>[GAP-LEAD-070](#trace-gap-lead-070) | Expected revenue defaults to zero | Change | Configure | Proposed |
| <a id="gap-lead-071"></a>[GAP-LEAD-071](#trace-gap-lead-071) | Recurring revenue defaults to zero | Pending review | Pending review | Pending |
| <a id="gap-lead-072"></a>[GAP-LEAD-072](#trace-gap-lead-072) | Mandatory intake and selling company | Change | Configure | Proposed |
| <a id="gap-lead-073"></a>[GAP-LEAD-073](#trace-gap-lead-073) | Copy keeps source type and team by default | Pending review | Pending review | Pending |
| <a id="gap-lead-074"></a>[GAP-LEAD-074](#trace-gap-lead-074) | Copy without the recurring-revenue feature drops amount and plan | Pending review | Pending review | Pending |
| <a id="gap-lead-075"></a>[GAP-LEAD-075](#trace-gap-lead-075) | Copy does not inherit stage, displayed probability or close date | Pending review | Pending review | Pending |
| <a id="gap-lead-076"></a>[GAP-LEAD-076](#trace-gap-lead-076) | Copy carries team-defined property values | Pending review | Pending review | Pending |
| <a id="gap-lead-077"></a>[GAP-LEAD-077](#trace-gap-lead-077) | Saving both team modes off clears the inbox name | Change | Custom | Proposed |
| <a id="gap-lead-078"></a>[GAP-LEAD-078](#trace-gap-lead-078) | Turning both team modes off clears the draft inbox name | Retire | Configure | Proposed |
| <a id="gap-lead-079"></a>[GAP-LEAD-079](#trace-gap-lead-079) | Settings Leads change propagates to team intake | Retire | Configure | Proposed |
| <a id="gap-lead-080"></a>[GAP-LEAD-080](#trace-gap-lead-080) | Legacy Odoo spreadsheet import rejects an External ID from another model | Change | Configure | Proposed |
| <a id="gap-lead-081"></a>[GAP-LEAD-081](#trace-gap-lead-081) | Import partial completion | Change | Standard | Proposed |
| <a id="gap-lead-082"></a>[GAP-LEAD-082](#trace-gap-lead-082) | Spreadsheet Test rolls back CRM writes | Pending review | Pending review | Pending |
| <a id="gap-lead-083"></a>[GAP-LEAD-083](#trace-gap-lead-083) | Import remembers successful header mappings even after Test | Pending review | Pending review | Pending |
| <a id="gap-lead-084"></a>[GAP-LEAD-084](#trace-gap-lead-084) | Spreadsheet fallback replaces an unrecognized selected value | Pending review | Pending review | Pending |
| <a id="gap-lead-085"></a>[GAP-LEAD-085](#trace-gap-lead-085) | Spreadsheet Set value as empty handles unmatched optional values | Pending review | Pending review | Pending |
| <a id="gap-lead-086"></a>[GAP-LEAD-086](#trace-gap-lead-086) | Spreadsheet import can create unmatched related values by name | Change | Configure | Proposed |
| <a id="gap-lead-087"></a>[GAP-LEAD-087](#trace-gap-lead-087) | Import logs details on qualifying new unlinked CRM records | Retire | Configure | Proposed |
| <a id="gap-lead-088"></a>[GAP-LEAD-088](#trace-gap-lead-088) | Retire device-share record creation | Retire | Standard | Proposed |
| <a id="gap-lead-089"></a>[GAP-LEAD-089](#trace-gap-lead-089) | Event lead contact mapping | Pending review | Pending review | Pending |
| <a id="gap-lead-090"></a>[GAP-LEAD-090](#trace-gap-lead-090) | A new opportunity from a contact defaults to that contact | Change | Standard | Proposed |
| <a id="gap-lead-091"></a>[GAP-LEAD-091](#trace-gap-lead-091) | Partner grade controls the Create Opportunity button | Pending review | Pending review | Pending |
| <a id="gap-lead-092"></a>[GAP-LEAD-092](#trace-gap-lead-092) | The portal server refuses creation when neither partner contact has a grade | Pending review | Pending review | Pending |
| <a id="gap-lead-093"></a>[GAP-LEAD-093](#trace-gap-lead-093) | Blank opportunity details return a portal form error | Change | Pending review | Pending |
| <a id="gap-lead-094"></a>[GAP-LEAD-094](#trace-gap-lead-094) | Mailbox file results | Change | Pending review | Pending |
| <a id="gap-lead-095"></a>[GAP-LEAD-095](#trace-gap-lead-095) | Recipient-scoped creation report | Pending review | Configure | Pending |
| <a id="gap-lead-096"></a>[GAP-LEAD-096](#trace-gap-lead-096) | Lead Recall audience and send-or-retire decision | Pending review | Pending review | Pending |
| <a id="gap-lead-097"></a>[GAP-LEAD-097](#trace-gap-lead-097) | Salesperson Lead creation goal | Pending review | Configure | Pending |
| <a id="gap-lead-098"></a>[GAP-LEAD-098](#trace-gap-lead-098) | Opportunity assignment goal | Pending review | Pending review | Pending |
| <a id="gap-lead-099"></a>[GAP-LEAD-099](#trace-gap-lead-099) | Challenge activation and targets | Retire | Configure | Proposed |
| <a id="gap-lead-100"></a>[GAP-LEAD-100](#trace-gap-lead-100) | Retire order-side opportunity creation | Retire | Configure | Proposed |

Part 3

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-lead-101"></a>[GAP-LEAD-101](#trace-gap-lead-101) | CRM list titles are read-only during inline editing | Keep | Configure | Proposed |
| <a id="gap-lead-102"></a>[GAP-LEAD-102](#trace-gap-lead-102) | The Leads Generation calendar disables creation | Retire | Standard | Proposed |
| <a id="gap-lead-103"></a>[GAP-LEAD-103](#trace-gap-lead-103) | Matching CRM creation automation runs after the record is saved | Pending review | Pending review | Pending |
| <a id="gap-lead-104"></a>[GAP-LEAD-104](#trace-gap-lead-104) | Order-derived partner grade or manual stewardship | Pending review | Pending review | Pending |
| <a id="gap-lead-105"></a>[GAP-LEAD-105](#trace-gap-lead-105) | CRM creation requests automatic enrichment asynchronously | Pending review | Pending review | Pending |
| <a id="gap-lead-106"></a>[GAP-LEAD-106](#trace-gap-lead-106) | Unresolved import rows | Pending review | Pending review | Pending |
| <a id="gap-lead-120"></a>[GAP-LEAD-120](#trace-gap-lead-120) | Live survey session admission | Pending review | Pending review | Pending |
| <a id="gap-lead-121"></a>[GAP-LEAD-121](#trace-gap-lead-121) | Event replay and historical links | Change | Pending review | Pending |
| <a id="gap-lead-122"></a>[GAP-LEAD-122](#trace-gap-lead-122) | Grouping registrations without an order | Change | Pending review | Pending |
| <a id="gap-lead-123"></a>[GAP-LEAD-123](#trace-gap-lead-123) | First and later event tickets on an order | Change | Pending review | Pending |
| <a id="gap-lead-124"></a>[GAP-LEAD-124](#trace-gap-lead-124) | Website structured field mapping | Change | Configure | Proposed |
| <a id="gap-lead-125"></a>[GAP-LEAD-125](#trace-gap-lead-125) | Website supplemental text and metadata | Pending review | Pending review | Pending |
| <a id="gap-lead-126"></a>[GAP-LEAD-126](#trace-gap-lead-126) | Website submission and visitor correlation | Pending review | Pending review | Pending |
| <a id="gap-lead-127"></a>[GAP-LEAD-127](#trace-gap-lead-127) | Signed-in chat contact linkage | Pending review | Pending review | Pending |
| <a id="gap-lead-128"></a>[GAP-LEAD-128](#trace-gap-lead-128) | Desktop file upload to an existing record | Change | Pending review | Pending |
| <a id="gap-lead-129"></a>[GAP-LEAD-129](#trace-gap-lead-129) | Transitional closed-chat intake | Pending review | Pending review | Pending |
| <a id="gap-lead-130"></a>[GAP-LEAD-130](#trace-gap-lead-130) | Transitional registration-based Lead creation | Pending review | Pending review | Pending |
| <a id="gap-lead-131"></a>[GAP-LEAD-131](#trace-gap-lead-131) | Transitional qualifying survey responses | Pending review | Pending review | Pending |
| <a id="gap-lead-132"></a>[GAP-LEAD-132](#trace-gap-lead-132) | Transitional Order grade effect | Pending review | Pending review | Pending |
| <a id="gap-lead-133"></a>[GAP-LEAD-133](#trace-gap-lead-133) | Transitional Recall routing | Pending review | Pending review | Pending |
| <a id="gap-lead-134"></a>[GAP-LEAD-134](#trace-gap-lead-134) | Transitional website reveal | Pending review | Pending review | Pending |
| <a id="gap-lead-135"></a>[GAP-LEAD-135](#trace-gap-lead-135) | Transitional chat visitor key | Pending review | Pending review | Pending |
| <a id="gap-lead-136"></a>[GAP-LEAD-136](#trace-gap-lead-136) | Transitional signed-in chat Contact linkage | Pending review | Pending review | Pending |
| <a id="gap-lead-137"></a>[GAP-LEAD-137](#trace-gap-lead-137) | Transitional linked registration refresh | Pending review | Pending review | Pending |
| <a id="gap-lead-138"></a>[GAP-LEAD-138](#trace-gap-lead-138) | Transitional order-driven attendee refresh | Pending review | Pending review | Pending |
| <a id="gap-lead-139"></a>[GAP-LEAD-139](#trace-gap-lead-139) | Transitional registration answer mapping | Pending review | Pending review | Pending |
| <a id="gap-lead-140"></a>[GAP-LEAD-140](#trace-gap-lead-140) | Transitional import-capable event feed | Pending review | Pending review | Pending |
| <a id="gap-lead-141"></a>[GAP-LEAD-141](#trace-gap-lead-141) | Transitional event visitor attribution | Pending review | Pending review | Pending |
| <a id="gap-lead-142"></a>[GAP-LEAD-142](#trace-gap-lead-142) | Priced-line Draft registration Lead admission | Pending review | Pending review | Pending |

<a id="assessment-stage"></a>
#### Stage transitions

Review proposals for who can move records between stages, how stage changes are tracked, and how teams maintain stage lists.

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-stage-01"></a>[GAP-STAGE-01](#trace-gap-stage-01) | Initial stage by sales process | Pending review | Configure | Pending |
| <a id="gap-stage-03"></a>[GAP-STAGE-03](#trace-gap-stage-03) | Enforce closed-stage reopen permission at save | Change | Configure | Proposed |
| <a id="gap-stage-04"></a>[GAP-STAGE-04](#trace-gap-stage-04) | Reset stage age only for the record that moves | Change | Configure | Proposed |
| <a id="gap-stage-05"></a>[GAP-STAGE-05](#trace-gap-stage-05) | Marking a stage Won without retroactive close | Pending review | Configure | Pending |
| <a id="gap-stage-06"></a>[GAP-STAGE-06](#trace-gap-stage-06) | Unmarking Won without reopening existing deals | Pending review | Configure | Pending |
| <a id="gap-stage-07"></a>[GAP-STAGE-07](#trace-gap-stage-07) | Partner stage write authorization | Pending review | Pending review | Pending |
| <a id="gap-stage-08"></a>[GAP-STAGE-08](#trace-gap-stage-08) | Partner close-date changes | Change | Pending review | Pending |
| <a id="gap-stage-09"></a>[GAP-STAGE-09](#trace-gap-stage-09) | Back-office stage choices and save destinations | Pending review | Configure | Pending |
| <a id="gap-stage-10"></a>[GAP-STAGE-10](#trace-gap-stage-10) | Initialize the stage-age clock at creation | Keep | Configure | Proposed |
| <a id="gap-stage-11"></a>[GAP-STAGE-11](#trace-gap-stage-11) | Optional stale-stage prompt | Pending review | Pending review | Pending |
| <a id="gap-stage-12"></a>[GAP-STAGE-12](#trace-gap-stage-12) | Pipeline board columns and card moves | Pending review | Configure | Pending |
| <a id="gap-stage-13"></a>[GAP-STAGE-13](#trace-gap-stage-13) | New stage order | Change | Configure | Proposed |
| <a id="gap-stage-14"></a>[GAP-STAGE-14](#trace-gap-stage-14) | Retire a team without orphaning stage mappings | Pending review | Configure | Pending |
| <a id="gap-stage-15"></a>[GAP-STAGE-15](#trace-gap-stage-15) | Maintain team scope outside the stage selector | Change | Configure | Proposed |
| <a id="gap-stage-16"></a>[GAP-STAGE-16](#trace-gap-stage-16) | Stage-alert settings for open stages only | Pending review | Pending review | Pending |
| <a id="gap-stage-17"></a>[GAP-STAGE-17](#trace-gap-stage-17) | Rename stages in setup, not by bulk editing | Change | Configure | Proposed |
| <a id="gap-stage-18"></a>[GAP-STAGE-18](#trace-gap-stage-18) | Impact review before reclassifying a used stage | Change | Configure | Proposed |
| <a id="gap-stage-19"></a>[GAP-STAGE-19](#trace-gap-stage-19) | Retire a stage without deleting its history | Change | Configure | Proposed |
| <a id="gap-stage-20"></a>[GAP-STAGE-20](#trace-gap-stage-20) | Partner stage choices and ordering | Pending review | Pending review | Pending |
| <a id="gap-stage-21"></a>[GAP-STAGE-21](#trace-gap-stage-21) | Remap required save-triggered actions only | Pending review | Pending review | Pending |
| <a id="gap-stage-22"></a>[GAP-STAGE-22](#trace-gap-stage-22) | Handle invalid stage on a team-process change | Change | Configure | Proposed |

<a id="assessment-outc"></a>
#### Won and lost outcomes

Compare proposals for closing and reopening deals, disqualifying leads, and recording and reporting outcomes.

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-outc-01"></a>[GAP-OUTC-01](#trace-gap-outc-01) | Use standard Closed Won for Opportunities only | Change | Standard | Proposed |
| <a id="gap-outc-02"></a>[GAP-OUTC-02](#trace-gap-outc-02) | Configured Closed Won stage and missing-stage refusal | Pending review | Configure | Pending |
| <a id="gap-outc-03"></a>[GAP-OUTC-03](#trace-gap-outc-03) | Apply Won transition effects per record | Change | Configure | Proposed |
| <a id="gap-outc-04"></a>[GAP-OUTC-04](#trace-gap-outc-04) | Actual close timestamp on direct Won creation | Pending review | Configure | Pending |
| <a id="gap-outc-05"></a>[GAP-OUTC-05](#trace-gap-outc-05) | Report Opportunity outcome by closed stage | Pending review | Configure | Pending |
| <a id="gap-outc-06"></a>[GAP-OUTC-06](#trace-gap-outc-06) | Offer separate Opportunity loss and Lead disqualification actions | Change | Configure | Proposed |
| <a id="gap-outc-07"></a>[GAP-OUTC-07](#trace-gap-outc-07) | Close visibly without archiving or re-stamping repeats | Pending review | Configure | Pending |
| <a id="gap-outc-08"></a>[GAP-OUTC-08](#trace-gap-outc-08) | Permissioned return to Working or reopening to an open stage | Change | Configure | Proposed |
| <a id="gap-outc-09"></a>[GAP-OUTC-09](#trace-gap-outc-09) | Retire legacy signed outcome shortcuts | Retire | Standard | Proposed |
| <a id="gap-outc-10"></a>[GAP-OUTC-10](#trace-gap-outc-10) | Status-based wins versus legacy digest continuity | Pending review | Configure | Pending |
| <a id="gap-outc-11"></a>[GAP-OUTC-11](#trace-gap-outc-11) | Retire the goal feed; decide the successor duration measure | Pending review | Configure | Pending |
| <a id="gap-outc-12"></a>[GAP-OUTC-12](#trace-gap-outc-12) | Measure elapsed time from actual closure | Pending review | Configure | Pending |
| <a id="gap-outc-13"></a>[GAP-OUTC-13](#trace-gap-outc-13) | Retire unfiltered list and bound Mark Lost | Retire | Standard | Proposed |
| <a id="gap-outc-14"></a>[GAP-OUTC-14](#trace-gap-outc-14) | Capture a required reason when closing or disqualifying | Change | Configure | Proposed |
| <a id="gap-outc-15"></a>[GAP-OUTC-15](#trace-gap-outc-15) | Optional loss note independent of field tracking | Pending review | Configure | Pending |
| <a id="gap-outc-16"></a>[GAP-OUTC-16](#trace-gap-outc-16) | Use the same permission-scoped population for totals and detail | Change | Configure | Proposed |
| <a id="gap-outc-17"></a>[GAP-OUTC-17](#trace-gap-outc-17) | Preserve historic loss reasons when choices retire | Change | Configure | Proposed |
| <a id="gap-outc-18"></a>[GAP-OUTC-18](#trace-gap-outc-18) | Validate Won probability independently of its transition | Pending review | Configure | Pending |
| <a id="gap-outc-19"></a>[GAP-OUTC-19](#trace-gap-outc-19) | Retire ordinary Unarchive side effects | Retire | Standard | Proposed |
| <a id="gap-outc-20"></a>[GAP-OUTC-20](#trace-gap-outc-20) | Authorize corrections to a saved loss reason | Pending review | Configure | Pending |
| <a id="gap-outc-21"></a>[GAP-OUTC-21](#trace-gap-outc-21) | Activate new loss reason choices explicitly | Pending review | Configure | Pending |

<a id="assessment-asgn"></a>
#### Assignment and reassignment

Compare proposals for owner defaults and team routing, including whether assignment should also merge duplicates or convert leads.

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-asgn-01"></a>[GAP-ASGN-01](#trace-gap-asgn-01) | Default team selection | Pending review | Pending review | Pending |
| <a id="gap-asgn-02"></a>[GAP-ASGN-02](#trace-gap-asgn-02) | Selling-company derivation | Change | Configure | Proposed |
| <a id="gap-asgn-03"></a>[GAP-ASGN-03](#trace-gap-asgn-03) | Company-consistent links | Change | Configure | Proposed |
| <a id="gap-asgn-04"></a>[GAP-ASGN-04](#trace-gap-asgn-04) | Salesperson picker | Change | Configure | Proposed |
| <a id="gap-asgn-05"></a>[GAP-ASGN-05](#trace-gap-asgn-05) | New-owner timestamp | Pending review | Pending review | Pending |
| <a id="gap-asgn-06"></a>[GAP-ASGN-06](#trace-gap-asgn-06) | Single or multiple rosters | Pending review | Pending review | Pending |
| <a id="gap-asgn-07"></a>[GAP-ASGN-07](#trace-gap-asgn-07) | Inbox and chat owner fallback | Change | Configure | Proposed |
| <a id="gap-asgn-08"></a>[GAP-ASGN-08](#trace-gap-asgn-08) | Recurring assignment and interval | Retire | Configure | Proposed |
| <a id="gap-asgn-09"></a>[GAP-ASGN-09](#trace-gap-asgn-09) | Weighted team allocation | Change | Configure | Proposed |
| <a id="gap-asgn-10"></a>[GAP-ASGN-10](#trace-gap-asgn-10) | Duplicates during allocation | Pending review | Configure | Pending |
| <a id="gap-asgn-11"></a>[GAP-ASGN-11](#trace-gap-asgn-11) | Member rotation and match order | Pending review | Configure | Pending |
| <a id="gap-asgn-12"></a>[GAP-ASGN-12](#trace-gap-asgn-12) | Caller-ordered batch assignment | Change | Configure | Proposed |
| <a id="gap-asgn-13"></a>[GAP-ASGN-13](#trace-gap-asgn-13) | Direct external partner assignment | Pending review | Pending review | Pending |
| <a id="gap-asgn-14"></a>[GAP-ASGN-14](#trace-gap-asgn-14) | Partner decline scope and history | Pending review | Pending review | Pending |
| <a id="gap-asgn-15"></a>[GAP-ASGN-15](#trace-gap-asgn-15) | Clearing current assignment | Pending review | Pending review | Pending |
| <a id="gap-asgn-16"></a>[GAP-ASGN-16](#trace-gap-asgn-16) | Initial assignment timestamp | Pending review | Pending review | Pending |
| <a id="gap-asgn-18"></a>[GAP-ASGN-18](#trace-gap-asgn-18) | Duplicate active memberships | Change | Configure | Proposed |
| <a id="gap-asgn-19"></a>[GAP-ASGN-19](#trace-gap-asgn-19) | Company guard on roster changes | Change | Configure | Proposed |
| <a id="gap-asgn-20"></a>[GAP-ASGN-20](#trace-gap-asgn-20) | Roster edits and history | Change | Configure | Proposed |
| <a id="gap-asgn-21"></a>[GAP-ASGN-21](#trace-gap-asgn-21) | Roster candidate picker | Pending review | Configure | Pending |
| <a id="gap-asgn-22"></a>[GAP-ASGN-22](#trace-gap-asgn-22) | Roster edit surface | Change | Configure | Proposed |
| <a id="gap-asgn-23"></a>[GAP-ASGN-23](#trace-gap-asgn-23) | Changing a team’s company | Change | Configure | Proposed |
| <a id="gap-asgn-24"></a>[GAP-ASGN-24](#trace-gap-asgn-24) | Company-eligible team leader | Change | Configure | Proposed |
| <a id="gap-asgn-25"></a>[GAP-ASGN-25](#trace-gap-asgn-25) | Inactive users in routing | Change | Configure | Proposed |
| <a id="gap-asgn-26"></a>[GAP-ASGN-26](#trace-gap-asgn-26) | Retired roster history | Change | Configure | Proposed |
| <a id="gap-asgn-27"></a>[GAP-ASGN-27](#trace-gap-asgn-27) | Protected legacy team seeds | Change | Configure | Proposed |
| <a id="gap-asgn-28"></a>[GAP-ASGN-28](#trace-gap-asgn-28) | Authority to change roster mode | Pending review | Configure | Pending |
| <a id="gap-asgn-29"></a>[GAP-ASGN-29](#trace-gap-asgn-29) | Team-dependent record fields | Pending review | Pending review | Pending |
| <a id="gap-asgn-30"></a>[GAP-ASGN-30](#trace-gap-asgn-30) | Retire quotation uninstall routing side effects | Retire | Configure | Proposed |
| <a id="gap-asgn-31"></a>[GAP-ASGN-31](#trace-gap-asgn-31) | Order-linked team retirement | Pending review | Pending review | Pending |
| <a id="gap-asgn-32"></a>[GAP-ASGN-32](#trace-gap-asgn-32) | Point of Sale team activation | Retire | Configure | Proposed |
| <a id="gap-asgn-33"></a>[GAP-ASGN-33](#trace-gap-asgn-33) | Decide replacement POS kiosk routing | Pending review | Pending review | Pending |
| <a id="gap-asgn-34"></a>[GAP-ASGN-34](#trace-gap-asgn-34) | Lead queue triage count | Change | Configure | Proposed |
| <a id="gap-asgn-35"></a>[GAP-ASGN-35](#trace-gap-asgn-35) | Thirty-day workload warning | Pending review | Pending review | Pending |
| <a id="gap-asgn-36"></a>[GAP-ASGN-36](#trace-gap-asgn-36) | Remove conversion from rotation | Retire | Configure | Proposed |
| <a id="gap-asgn-37"></a>[GAP-ASGN-37](#trace-gap-asgn-37) | Recent workload and quotas | Pending review | Configure | Pending |
| <a id="gap-asgn-38"></a>[GAP-ASGN-38](#trace-gap-asgn-38) | Manual runner authorization | Pending review | Configure | Pending |
| <a id="gap-asgn-39"></a>[GAP-ASGN-39](#trace-gap-asgn-39) | Team routing filter visibility | Change | Configure | Proposed |
| <a id="gap-asgn-40"></a>[GAP-ASGN-40](#trace-gap-asgn-40) | Inactive member filter visibility | Pending review | Pending review | Pending |
| <a id="gap-asgn-41"></a>[GAP-ASGN-41](#trace-gap-asgn-41) | Team route input validation | Change | Configure | Proposed |
| <a id="gap-asgn-42"></a>[GAP-ASGN-42](#trace-gap-asgn-42) | Required member match conditions | Change | Configure | Proposed |
| <a id="gap-asgn-43"></a>[GAP-ASGN-43](#trace-gap-asgn-43) | Preferred member match conditions | Pending review | Pending review | Pending |
| <a id="gap-asgn-44"></a>[GAP-ASGN-44](#trace-gap-asgn-44) | Manual rerun result and audit | Pending review | Pending review | Pending |
| <a id="gap-asgn-45"></a>[GAP-ASGN-45](#trace-gap-asgn-45) | Assignment failure recovery | Retire | Configure | Proposed |
| <a id="gap-asgn-46"></a>[GAP-ASGN-46](#trace-gap-asgn-46) | Explicit team-only conversion write | Pending review | Pending review | Pending |
| <a id="gap-asgn-47"></a>[GAP-ASGN-47](#trace-gap-asgn-47) | Country-less automatic routing | Pending review | Pending review | Pending |
| <a id="gap-asgn-48"></a>[GAP-ASGN-48](#trace-gap-asgn-48) | Geographic matching and eligibility | Pending review | Pending review | Pending |
| <a id="gap-asgn-49"></a>[GAP-ASGN-49](#trace-gap-asgn-49) | Partner match per record | Pending review | Pending review | Pending |
| <a id="gap-asgn-50"></a>[GAP-ASGN-50](#trace-gap-asgn-50) | Unmatched partner outcome | Pending review | Pending review | Pending |
| <a id="gap-asgn-51"></a>[GAP-ASGN-51](#trace-gap-asgn-51) | Assigned partner picker | Pending review | Pending review | Pending |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-asgn-52"></a>[GAP-ASGN-52](#trace-gap-asgn-52) | New partner default fields | Pending review | Pending review | Pending |
| <a id="gap-asgn-53"></a>[GAP-ASGN-53](#trace-gap-asgn-53) | Partner forwarding prerequisites | Pending review | Pending review | Pending |
| <a id="gap-asgn-54"></a>[GAP-ASGN-54](#trace-gap-asgn-54) | Forwarding preview per record | Pending review | Pending review | Pending |
| <a id="gap-asgn-55"></a>[GAP-ASGN-55](#trace-gap-asgn-55) | Internal owner on partner submission | Pending review | Pending review | Pending |
| <a id="gap-asgn-56"></a>[GAP-ASGN-56](#trace-gap-asgn-56) | Spam on partner decline | Pending review | Pending review | Pending |
| <a id="gap-asgn-57"></a>[GAP-ASGN-57](#trace-gap-asgn-57) | Elapsed time to assignment | Pending review | Pending review | Pending |
| <a id="gap-asgn-58"></a>[GAP-ASGN-58](#trace-gap-asgn-58) | Preserve links when retiring teams | Change | Configure | Proposed |
| <a id="gap-asgn-59"></a>[GAP-ASGN-59](#trace-gap-asgn-59) | Route replacement-site intake without Website Sale | Retire | Configure | Proposed |
| <a id="gap-asgn-60"></a>[GAP-ASGN-60](#trace-gap-asgn-60) | Settings backlog rerun | Pending review | Configure | Pending |
| <a id="gap-asgn-61"></a>[GAP-ASGN-61](#trace-gap-asgn-61) | Selected-team backlog rerun | Pending review | Configure | Pending |
| <a id="gap-asgn-62"></a>[GAP-ASGN-62](#trace-gap-asgn-62) | Pausing automatic ownership | Pending review | Configure | Pending |
| <a id="gap-asgn-63"></a>[GAP-ASGN-63](#trace-gap-asgn-63) | Member eligibility and quota | Change | Configure | Proposed |
| <a id="gap-asgn-64"></a>[GAP-ASGN-64](#trace-gap-asgn-64) | Capacity preset retirement | Retire | Configure | Proposed |
| <a id="gap-asgn-65"></a>[GAP-ASGN-65](#trace-gap-asgn-65) | Team Opportunity count | Keep | Configure | Proposed |
| <a id="gap-asgn-66"></a>[GAP-ASGN-66](#trace-gap-asgn-66) | Internal owner after forwarding | Pending review | Pending review | Pending |
| <a id="gap-asgn-67"></a>[GAP-ASGN-67](#trace-gap-asgn-67) | Scheduled backlog assignment | Pending review | Pending review | Pending |

<a id="assessment-score"></a>
#### Scoring and probability

Review proposals for stage probability and overrides, model-based scoring, and how recurring revenue is reported.

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-score-01"></a>[GAP-SCORE-01](#trace-gap-score-01) | Stage probability and overrides | Change | Standard | Proposed |
| <a id="gap-score-02"></a>[GAP-SCORE-02](#trace-gap-score-02) | Independent scoring model | Change | Pending review | Pending |
| <a id="gap-score-03"></a>[GAP-SCORE-03](#trace-gap-score-03) | Outcome changes and live training counts | Pending review | Pending review | Pending |
| <a id="gap-score-04"></a>[GAP-SCORE-04](#trace-gap-score-04) | Amount-weighted Opportunity forecast | Change | Standard | Proposed |
| <a id="gap-score-06"></a>[GAP-SCORE-06](#trace-gap-score-06) | Actual outcome timestamp versus forecast date | Pending review | Pending review | Pending |
| <a id="gap-score-07"></a>[GAP-SCORE-07](#trace-gap-score-07) | Deleted-team scoring history | Pending review | Pending review | Pending |
| <a id="gap-score-08"></a>[GAP-SCORE-08](#trace-gap-score-08) | Manual overrides by outcome | Pending review | Pending review | Pending |
| <a id="gap-score-09"></a>[GAP-SCORE-09](#trace-gap-score-09) | When score factors are offered | Pending review | Pending review | Pending |
| <a id="gap-score-10"></a>[GAP-SCORE-10](#trace-gap-score-10) | Read explanation without saving edits | Pending review | Pending review | Pending |
| <a id="gap-score-11"></a>[GAP-SCORE-11](#trace-gap-score-11) | No forecast writes from explanation | Pending review | Pending review | Pending |
| <a id="gap-score-12"></a>[GAP-SCORE-12](#trace-gap-score-12) | Factors shown in explanations | Pending review | Pending review | Pending |
| <a id="gap-score-13"></a>[GAP-SCORE-13](#trace-gap-score-13) | Missing-score explanation | Pending review | Pending review | Pending |
| <a id="gap-score-14"></a>[GAP-SCORE-14](#trace-gap-score-14) | Phone quality as a model input | Pending review | Pending review | Pending |
| <a id="gap-score-15"></a>[GAP-SCORE-15](#trace-gap-score-15) | Email quality as a model input | Pending review | Pending review | Pending |
| <a id="gap-score-16"></a>[GAP-SCORE-16](#trace-gap-score-16) | Keep forecast date on manual Probability edits | Change | Standard | Proposed |
| <a id="gap-score-17"></a>[GAP-SCORE-17](#trace-gap-score-17) | Confirm forecast date only on reopen | Change | Configure | Proposed |
| <a id="gap-score-18"></a>[GAP-SCORE-18](#trace-gap-score-18) | Unweighted monthly recurring formula | Pending review | Configure | Pending |
| <a id="gap-score-19"></a>[GAP-SCORE-19](#trace-gap-score-19) | Selling company currency and legacy blanks | Change | Pending review | Pending |
| <a id="gap-score-20"></a>[GAP-SCORE-20](#trace-gap-score-20) | Remove reset to automatic probability | Retire | Standard | Proposed |
| <a id="gap-score-21"></a>[GAP-SCORE-21](#trace-gap-score-21) | Keep bulk score refresh out of forecasts | Retire | Standard | Proposed |
| <a id="gap-score-22"></a>[GAP-SCORE-22](#trace-gap-score-22) | Training population and rebuild cutoff | Pending review | Pending review | Pending |
| <a id="gap-score-23"></a>[GAP-SCORE-23](#trace-gap-score-23) | Scoring setup form defaults | Pending review | Pending review | Pending |
| <a id="gap-score-24"></a>[GAP-SCORE-24](#trace-gap-score-24) | Missing training date display | Pending review | Pending review | Pending |
| <a id="gap-score-25"></a>[GAP-SCORE-25](#trace-gap-score-25) | Optional scoring criterion settings | Pending review | Pending review | Pending |
| <a id="gap-score-26"></a>[GAP-SCORE-26](#trace-gap-score-26) | Scoring admin shortcut visibility | Pending review | Pending review | Pending |
| <a id="gap-score-27"></a>[GAP-SCORE-27](#trace-gap-score-27) | Manual apply and refresh authorization | Pending review | Pending review | Pending |
| <a id="gap-score-28"></a>[GAP-SCORE-28](#trace-gap-score-28) | When changed model inputs take effect | Pending review | Pending review | Pending |
| <a id="gap-score-29"></a>[GAP-SCORE-29](#trace-gap-score-29) | Optional model refresh schedule | Pending review | Pending review | Pending |
| <a id="gap-score-30"></a>[GAP-SCORE-30](#trace-gap-score-30) | Weighted monthly recurring formula | Pending review | Configure | Pending |
| <a id="gap-score-31"></a>[GAP-SCORE-31](#trace-gap-score-31) | Weighted full recurring formula | Pending review | Configure | Pending |
| <a id="gap-score-32"></a>[GAP-SCORE-32](#trace-gap-score-32) | Selectable recurring plan catalogue | Pending review | Configure | Pending |
| <a id="gap-score-33"></a>[GAP-SCORE-33](#trace-gap-score-33) | Default availability of new plans | Pending review | Configure | Pending |
| <a id="gap-score-34"></a>[GAP-SCORE-34](#trace-gap-score-34) | Recurring plan sort order | Pending review | Configure | Pending |
| <a id="gap-score-35"></a>[GAP-SCORE-35](#trace-gap-score-35) | Recurring plan duration validation | Pending review | Configure | Pending |
| <a id="gap-score-36"></a>[GAP-SCORE-36](#trace-gap-score-36) | Recurring feature readership | Pending review | Configure | Pending |
| <a id="gap-score-37"></a>[GAP-SCORE-37](#trace-gap-score-37) | Require a plan on nonzero entry | Pending review | Configure | Pending |
| <a id="gap-score-38"></a>[GAP-SCORE-38](#trace-gap-score-38) | Pipeline card full recurring value | Pending review | Configure | Pending |
| <a id="gap-score-39"></a>[GAP-SCORE-39](#trace-gap-score-39) | Forecast card weighted full recurring value | Pending review | Configure | Pending |
| <a id="gap-score-40"></a>[GAP-SCORE-40](#trace-gap-score-40) | Pipeline monthly subtotal | Pending review | Configure | Pending |
| <a id="gap-score-41"></a>[GAP-SCORE-41](#trace-gap-score-41) | Recurring opportunity list columns | Pending review | Configure | Pending |
| <a id="gap-score-42"></a>[GAP-SCORE-42](#trace-gap-score-42) | Recurring analysis measures and readership | Pending review | Configure | Pending |
| <a id="gap-score-43"></a>[GAP-SCORE-43](#trace-gap-score-43) | Forecast weighted monthly subtotal | Pending review | Configure | Pending |
| <a id="gap-score-44"></a>[GAP-SCORE-44](#trace-gap-score-44) | Org multicurrency activation | Pending review | Configure | Pending |
| <a id="gap-score-45"></a>[GAP-SCORE-45](#trace-gap-score-45) | Seed both amounts on new-deal conversion | Change | Configure | Proposed |

<a id="assessment-dupe"></a>
#### Duplicate detection and merge

Review proposals for finding duplicates, choosing what a lead merge retains, and handling duplicate opportunities without merging them.

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-dupe-01"></a>[GAP-DUPE-01](#trace-gap-dupe-01) | Read-scoped duplicate indicators | Change | Configure | Proposed |
| <a id="gap-dupe-02"></a>[GAP-DUPE-02](#trace-gap-dupe-02) | Exact identity lookup without routing merge | Change | Configure | Proposed |
| <a id="gap-dupe-03"></a>[GAP-DUPE-03](#trace-gap-dupe-03) | Mixed and opportunity merge replaced by manual close/link | Retire | Configure | Proposed |
| <a id="gap-dupe-05"></a>[GAP-DUPE-05](#trace-gap-dupe-05) | Steward-selected Lead survivor | Pending review | Pending review | Pending |
| <a id="gap-dupe-06"></a>[GAP-DUPE-06](#trace-gap-dupe-06) | Steward-selected ordinary field values | Pending review | Pending review | Pending |
| <a id="gap-dupe-07"></a>[GAP-DUPE-07](#trace-gap-dupe-07) | Retire implicit order moves during duplicate resolution | Retire | Configure | Proposed |
| <a id="gap-dupe-08"></a>[GAP-DUPE-08](#trace-gap-dupe-08) | Visit references on a merged Lead | Pending review | Pending review | Pending |
| <a id="gap-dupe-09"></a>[GAP-DUPE-09](#trace-gap-dupe-09) | Reveal request provenance without rerun | Pending review | Pending review | Pending |
| <a id="gap-dupe-10"></a>[GAP-DUPE-10](#trace-gap-dupe-10) | Reveal provider result uniqueness | Pending review | Pending review | Pending |
| <a id="gap-dupe-11"></a>[GAP-DUPE-11](#trace-gap-dupe-11) | Closed deals excluded from automatic duplicate matching | Pending review | Pending review | Pending |
| <a id="gap-dupe-12"></a>[GAP-DUPE-12](#trace-gap-dupe-12) | Default owner when reviewing a Lead merge | Pending review | Pending review | Pending |
| <a id="gap-dupe-13"></a>[GAP-DUPE-13](#trace-gap-dupe-13) | Team handling when Lead ownership changes | Pending review | Pending review | Pending |
| <a id="gap-dupe-14"></a>[GAP-DUPE-14](#trace-gap-dupe-14) | Enforce eligible owner beyond the merge screen | Pending review | Pending review | Pending |
| <a id="gap-dupe-15"></a>[GAP-DUPE-15](#trace-gap-dupe-15) | Merge at most three Leads per reviewed pass | Change | Standard | Proposed |
| <a id="gap-dupe-16"></a>[GAP-DUPE-16](#trace-gap-dupe-16) | Retain one complete address choice | Pending review | Pending review | Pending |
| <a id="gap-dupe-17"></a>[GAP-DUPE-17](#trace-gap-dupe-17) | Select the retained Lead description | Pending review | Pending review | Pending |
| <a id="gap-dupe-18"></a>[GAP-DUPE-18](#trace-gap-dupe-18) | Choose the active Lead priority | Pending review | Pending review | Pending |
| <a id="gap-dupe-19"></a>[GAP-DUPE-19](#trace-gap-dupe-19) | Review tag union without duplication | Pending review | Pending review | Pending |
| <a id="gap-dupe-20"></a>[GAP-DUPE-20](#trace-gap-dupe-20) | Keep loss reasons on their original records | Pending review | Pending review | Pending |
| <a id="gap-dupe-21"></a>[GAP-DUPE-21](#trace-gap-dupe-21) | Separate an owner transfer from a Lead merge | Pending review | Pending review | Pending |
| <a id="gap-dupe-22"></a>[GAP-DUPE-22](#trace-gap-dupe-22) | Separate a team transfer from a Lead merge | Pending review | Pending review | Pending |
| <a id="gap-dupe-23"></a>[GAP-DUPE-23](#trace-gap-dupe-23) | Do not infer a new stage during merge | Pending review | Pending review | Pending |
| <a id="gap-dupe-24"></a>[GAP-DUPE-24](#trace-gap-dupe-24) | Message history and visible provenance | Pending review | Pending review | Pending |
| <a id="gap-dupe-25"></a>[GAP-DUPE-25](#trace-gap-dupe-25) | Retain authorized activity follow-up separately | Pending review | Pending review | Pending |
| <a id="gap-dupe-26"></a>[GAP-DUPE-26](#trace-gap-dupe-26) | File retention without automatic renaming | Pending review | Pending review | Pending |
| <a id="gap-dupe-27"></a>[GAP-DUPE-27](#trace-gap-dupe-27) | Leave meeting links intact on Opportunity duplicates | Pending review | Pending review | Pending |
| <a id="gap-dupe-28"></a>[GAP-DUPE-28](#trace-gap-dupe-28) | Do not move follower subscriptions automatically | Pending review | Pending review | Pending |
| <a id="gap-dupe-29"></a>[GAP-DUPE-29](#trace-gap-dupe-29) | Retained merge audit within reader access | Pending review | Pending review | Pending |
| <a id="gap-dupe-30"></a>[GAP-DUPE-30](#trace-gap-dupe-30) | Merge feedback goes to the operator | Pending review | Pending review | Pending |
| <a id="gap-dupe-31"></a>[GAP-DUPE-31](#trace-gap-dupe-31) | Dispose of duplicates only through reviewed Lead merge | Pending review | Pending review | Pending |
| <a id="gap-dupe-32"></a>[GAP-DUPE-32](#trace-gap-dupe-32) | Retire deferred duplicate deletion during routing | Retire | Configure | Proposed |
| <a id="gap-dupe-33"></a>[GAP-DUPE-33](#trace-gap-dupe-33) | No order writes from duplicate audit notes | Pending review | Pending review | Pending |
| <a id="gap-dupe-34"></a>[GAP-DUPE-34](#trace-gap-dupe-34) | Existing mining provenance only | Pending review | Pending review | Pending |
| <a id="gap-dupe-35"></a>[GAP-DUPE-35](#trace-gap-dupe-35) | Do not recombine reveal metadata | Pending review | Pending review | Pending |
| <a id="gap-dupe-36"></a>[GAP-DUPE-36](#trace-gap-dupe-36) | Partner routing context does not change on merge | Pending review | Pending review | Pending |
| <a id="gap-dupe-37"></a>[GAP-DUPE-37](#trace-gap-dupe-37) | Keep registration provenance coherent | Pending review | Pending review | Pending |
| <a id="gap-dupe-38"></a>[GAP-DUPE-38](#trace-gap-dupe-38) | Enrichment status is not a new provider request | Pending review | Pending review | Pending |
| <a id="gap-dupe-39"></a>[GAP-DUPE-39](#trace-gap-dupe-39) | Union of authorized registration links | Pending review | Pending review | Pending |
| <a id="gap-dupe-40"></a>[GAP-DUPE-40](#trace-gap-dupe-40) | Default selection versus merge eligibility | Pending review | Pending review | Pending |

<a id="assessment-conv"></a>
#### Conversion

Compare the proposed path for qualified leads with decisions on batch conversion, partner actions, and legacy signed links.

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-conv-01"></a>[GAP-CONV-01](#trace-gap-conv-01) | Qualified Lead conversion entry | Change | Configure | Proposed |
| <a id="gap-conv-02"></a>[GAP-CONV-02](#trace-gap-conv-02) | One-way conversion; no repeated type or date writes | Change | Standard | Proposed |
| <a id="gap-conv-03"></a>[GAP-CONV-03](#trace-gap-conv-03) | Confirm customer only on eligible conversion | Change | Configure | Proposed |
| <a id="gap-conv-04"></a>[GAP-CONV-04](#trace-gap-conv-04) | Separate reviewed Lead merge from conversion | Pending review | Pending review | Pending |
| <a id="gap-conv-05"></a>[GAP-CONV-05](#trace-gap-conv-05) | Retire plain multi-select conversion | Retire | Configure | Proposed |
| <a id="gap-conv-06"></a>[GAP-CONV-06](#trace-gap-conv-06) | Optional batch customer mapping ships off | Pending review | Pending review | Pending |
| <a id="gap-conv-07"></a>[GAP-CONV-07](#trace-gap-conv-07) | Partner interest does not convert or change the buyer | Change | Pending review | Pending |
| <a id="gap-conv-08"></a>[GAP-CONV-08](#trace-gap-conv-08) | Retire signed conversion links | Retire | Standard | Proposed |
| <a id="gap-conv-09"></a>[GAP-CONV-09](#trace-gap-conv-09) | Create a direct Opportunity from partner submission | Change | Pending review | Pending |
| <a id="gap-conv-10"></a>[GAP-CONV-10](#trace-gap-conv-10) | Replace the legacy qualification goal only if needed | Pending review | Pending review | Pending |
| <a id="gap-conv-11"></a>[GAP-CONV-11](#trace-gap-conv-11) | No assignment side effects on rejected conversion | Retire | Configure | Proposed |
| <a id="gap-conv-12"></a>[GAP-CONV-12](#trace-gap-conv-12) | Batch owner override ships off | Pending review | Pending review | Pending |
| <a id="gap-conv-13"></a>[GAP-CONV-13](#trace-gap-conv-13) | Authorize partner interest per assigned record and company | Pending review | Pending review | Pending |
| <a id="gap-conv-14"></a>[GAP-CONV-14](#trace-gap-conv-14) | Require partner contact confirmation at submission | Pending review | Pending review | Pending |
| <a id="gap-conv-15"></a>[GAP-CONV-15](#trace-gap-conv-15) | Read-only batch preview for exact duplicate groups | Pending review | Pending review | Pending |
| <a id="gap-conv-16"></a>[GAP-CONV-16](#trace-gap-conv-16) | Show a merge mode only with actionable suggestions | Pending review | Pending review | Pending |
| <a id="gap-conv-17"></a>[GAP-CONV-17](#trace-gap-conv-17) | Remove merge mode when the last suggestion is excluded | Pending review | Pending review | Pending |
| <a id="gap-conv-18"></a>[GAP-CONV-18](#trace-gap-conv-18) | Limit a retained picker to its preview candidates | Pending review | Pending review | Pending |
| <a id="gap-conv-19"></a>[GAP-CONV-19](#trace-gap-conv-19) | Report actual outcomes of any retained batch | Pending review | Pending review | Pending |
| <a id="gap-conv-20"></a>[GAP-CONV-20](#trace-gap-conv-20) | Map or flag team-defined values during conversion | Pending review | Pending review | Pending |
| <a id="gap-conv-21"></a>[GAP-CONV-21](#trace-gap-conv-21) | Unassigned admission and salesperson requirement | Pending review | Pending review | Pending |
| <a id="gap-conv-22"></a>[GAP-CONV-22](#trace-gap-conv-22) | First salesperson team default | Pending review | Pending review | Pending |
| <a id="gap-conv-23"></a>[GAP-CONV-23](#trace-gap-conv-23) | Display owner override control | Pending review | Pending review | Pending |
| <a id="gap-conv-24"></a>[GAP-CONV-24](#trace-gap-conv-24) | Partner interest note and comment policy | Pending review | Pending review | Pending |

<a id="assessment-cust"></a>
#### Customer linkage

Review choices for matching or creating buyers, maintaining shared contact details, and handling enrichment and visitor history.

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-cust-01"></a>[GAP-CUST-01](#trace-gap-cust-01) | Confirm an existing buyer | Change | Configure | Proposed |
| <a id="gap-cust-02"></a>[GAP-CUST-02](#trace-gap-cust-02) | Map new buyer details | Pending review | Pending review | Pending |
| <a id="gap-cust-03"></a>[GAP-CUST-03](#trace-gap-cust-03) | Copy a partial address | Pending review | Pending review | Pending |
| <a id="gap-cust-04"></a>[GAP-CUST-04](#trace-gap-cust-04) | Keep shared contact edits on Contact | Change | Configure | Proposed |
| <a id="gap-cust-05"></a>[GAP-CUST-05](#trace-gap-cust-05) | Scope partner contact edits | Pending review | Pending review | Pending |
| <a id="gap-cust-06"></a>[GAP-CUST-06](#trace-gap-cust-06) | Do not link buyers on a post | Retire | Configure | Proposed |
| <a id="gap-cust-07"></a>[GAP-CUST-07](#trace-gap-cust-07) | Separate website capture from buyer match | Pending review | Pending review | Pending |
| <a id="gap-cust-08"></a>[GAP-CUST-08](#trace-gap-cust-08) | Repoint buyer links on merge | Change | Pending review | Pending |
| <a id="gap-cust-09"></a>[GAP-CUST-09](#trace-gap-cust-09) | Open customer CRM history in Salesforce | Retire | Configure | Proposed |
| <a id="gap-cust-10"></a>[GAP-CUST-10](#trace-gap-cust-10) | Choose whether to enrich companies | Pending review | Pending review | Pending |
| <a id="gap-cust-11"></a>[GAP-CUST-11](#trace-gap-cust-11) | Filter states by country | Pending review | Pending review | Pending |
| <a id="gap-cust-12"></a>[GAP-CUST-12](#trace-gap-cust-12) | Require a mode for enrichment | Pending review | Pending review | Pending |
| <a id="gap-cust-13"></a>[GAP-CUST-13](#trace-gap-cust-13) | Preserve verified Lead coordinates | Pending review | Pending review | Pending |
| <a id="gap-cust-14"></a>[GAP-CUST-14](#trace-gap-cust-14) | Choose whether to geocode Lead addresses | Pending review | Pending review | Pending |
| <a id="gap-cust-15"></a>[GAP-CUST-15](#trace-gap-cust-15) | Do not inherit Lead coordinates on Contact | Pending review | Pending review | Pending |
| <a id="gap-cust-16"></a>[GAP-CUST-16](#trace-gap-cust-16) | Order buyer propagation to event registrations | Pending review | Pending review | Pending |
| <a id="gap-cust-17"></a>[GAP-CUST-17](#trace-gap-cust-17) | Review signed-in chat customer handling | Pending review | Pending review | Pending |
| <a id="gap-cust-18"></a>[GAP-CUST-18](#trace-gap-cust-18) | Handle websites with no scheme | Pending review | Pending review | Pending |
| <a id="gap-cust-19"></a>[GAP-CUST-19](#trace-gap-cust-19) | Confirm shared-email matches | Pending review | Pending review | Pending |
| <a id="gap-cust-20"></a>[GAP-CUST-20](#trace-gap-cust-20) | Keep a linked buyer when no name is supplied | Pending review | Pending review | Pending |
| <a id="gap-cust-21"></a>[GAP-CUST-21](#trace-gap-cust-21) | Require a real name for a new customer | Pending review | Pending review | Pending |
| <a id="gap-cust-22"></a>[GAP-CUST-22](#trace-gap-cust-22) | Do not rename deals when buyer changes | Pending review | Pending review | Pending |
| <a id="gap-cust-23"></a>[GAP-CUST-23](#trace-gap-cust-23) | Keep prospect labels separate from buyer | Pending review | Pending review | Pending |
| <a id="gap-cust-24"></a>[GAP-CUST-24](#trace-gap-cust-24) | Do not overwrite prospect job or website | Pending review | Pending review | Pending |
| <a id="gap-cust-25"></a>[GAP-CUST-25](#trace-gap-cust-25) | Choose language independently of buyer link | Pending review | Pending review | Pending |
| <a id="gap-cust-26"></a>[GAP-CUST-26](#trace-gap-cust-26) | Remove obsolete Contact write warning | Retire | Configure | Proposed |
| <a id="gap-cust-27"></a>[GAP-CUST-27](#trace-gap-cust-27) | Do not resend shared fields on CRM save | Retire | Configure | Proposed |
| <a id="gap-cust-28"></a>[GAP-CUST-28](#trace-gap-cust-28) | Review full Lead contact defaults | Pending review | Pending review | Pending |
| <a id="gap-cust-29"></a>[GAP-CUST-29](#trace-gap-cust-29) | Review full Opportunity contact defaults | Pending review | Pending review | Pending |
| <a id="gap-cust-30"></a>[GAP-CUST-30](#trace-gap-cust-30) | Keep quick entry limited | Pending review | Pending review | Pending |
| <a id="gap-cust-31"></a>[GAP-CUST-31](#trace-gap-cust-31) | Prevent elevated buyer linkage from chatter | Retire | Configure | Proposed |
| <a id="gap-cust-32"></a>[GAP-CUST-32](#trace-gap-cust-32) | Do not create companies from mail suggestions | Pending review | Pending review | Pending |
| <a id="gap-cust-33"></a>[GAP-CUST-33](#trace-gap-cust-33) | Restrict eligible Contact merges | Pending review | Pending review | Pending |
| <a id="gap-cust-34"></a>[GAP-CUST-34](#trace-gap-cust-34) | Require a deliberate Contact survivor | Pending review | Pending review | Pending |
| <a id="gap-cust-35"></a>[GAP-CUST-35](#trace-gap-cust-35) | Protect course-linked duplicate contacts | Pending review | Pending review | Pending |
| <a id="gap-cust-36"></a>[GAP-CUST-36](#trace-gap-cust-36) | Review survivor field values | Pending review | Pending review | Pending |
| <a id="gap-cust-37"></a>[GAP-CUST-37](#trace-gap-cust-37) | Keep Contact address independent of Account | Pending review | Pending review | Pending |
| <a id="gap-cust-38"></a>[GAP-CUST-38](#trace-gap-cust-38) | Do not update Account from Contact address | Pending review | Pending review | Pending |
| <a id="gap-cust-39"></a>[GAP-CUST-39](#trace-gap-cust-39) | Preserve Contact address on reparent | Pending review | Pending review | Pending |
| <a id="gap-cust-40"></a>[GAP-CUST-40](#trace-gap-cust-40) | Do not promote a first Contact address | Pending review | Pending review | Pending |
| <a id="gap-cust-41"></a>[GAP-CUST-41](#trace-gap-cust-41) | Review city-derived address defaults | Pending review | Pending review | Pending |
| <a id="gap-cust-42"></a>[GAP-CUST-42](#trace-gap-cust-42) | Clear a mismatched structured city | Pending review | Pending review | Pending |
| <a id="gap-cust-43"></a>[GAP-CUST-43](#trace-gap-cust-43) | Compose one street line if needed | Pending review | Pending review | Pending |
| <a id="gap-cust-44"></a>[GAP-CUST-44](#trace-gap-cust-44) | Choose a country for phone formatting | Pending review | Pending review | Pending |
| <a id="gap-cust-45"></a>[GAP-CUST-45](#trace-gap-cust-45) | Restrict and log phone unblocking | Pending review | Pending review | Pending |
| <a id="gap-cust-46"></a>[GAP-CUST-46](#trace-gap-cust-46) | Capture visitor keys only when supported | Change | Pending review | Pending |
| <a id="gap-cust-47"></a>[GAP-CUST-47](#trace-gap-cust-47) | Retire Website lookup of CRM contact fields | Retire | Configure | Proposed |
| <a id="gap-cust-48"></a>[GAP-CUST-48](#trace-gap-cust-48) | Retire visitor composer customer creation | Pending review | Pending review | Pending |
| <a id="gap-cust-49"></a>[GAP-CUST-49](#trace-gap-cust-49) | Separate replacement website and Salesforce visit retention | Change | Pending review | Pending |
| <a id="gap-cust-50"></a>[GAP-CUST-50](#trace-gap-cust-50) | Retire Website CRM result counts | Retire | Configure | Proposed |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-cust-51"></a>[GAP-CUST-51](#trace-gap-cust-51) | Count repeat visits for open Leads | Change | Pending review | Pending |
| <a id="gap-cust-52"></a>[GAP-CUST-52](#trace-gap-cust-52) | Retire Odoo assigned-partner customer count | Retire | Configure | Proposed |
| <a id="gap-cust-53"></a>[GAP-CUST-53](#trace-gap-cust-53) | Limit internal partner report totals | Pending review | Pending review | Pending |
| <a id="gap-cust-54"></a>[GAP-CUST-54](#trace-gap-cust-54) | Do not auto-start enrichment on enablement | Pending review | Pending review | Pending |
| <a id="gap-cust-55"></a>[GAP-CUST-55](#trace-gap-cust-55) | Make the enrichment schedule switch effective | Pending review | Pending review | Pending |
| <a id="gap-cust-56"></a>[GAP-CUST-56](#trace-gap-cust-56) | Bound the automatic enrichment lookback | Pending review | Pending review | Pending |
| <a id="gap-cust-57"></a>[GAP-CUST-57](#trace-gap-cust-57) | Hide manual enrichment on unsuitable forms | Pending review | Pending review | Pending |
| <a id="gap-cust-58"></a>[GAP-CUST-58](#trace-gap-cust-58) | Apply bulk enrichment checks per record | Pending review | Pending review | Pending |
| <a id="gap-cust-59"></a>[GAP-CUST-59](#trace-gap-cust-59) | Skip blank, completed and 100% records | Pending review | Pending review | Pending |
| <a id="gap-cust-60"></a>[GAP-CUST-60](#trace-gap-cust-60) | Leave malformed addresses correctable | Pending review | Pending review | Pending |
| <a id="gap-cust-61"></a>[GAP-CUST-61](#trace-gap-cust-61) | Exclude generic email domains | Pending review | Pending review | Pending |
| <a id="gap-cust-62"></a>[GAP-CUST-62](#trace-gap-cust-62) | Distinguish no match from an omitted result | Pending review | Pending review | Pending |
| <a id="gap-cust-63"></a>[GAP-CUST-63](#trace-gap-cust-63) | Stop and surface credit shortages | Pending review | Pending review | Pending |
| <a id="gap-cust-64"></a>[GAP-CUST-64](#trace-gap-cust-64) | Keep provider errors recoverable | Pending review | Pending review | Pending |
| <a id="gap-cust-65"></a>[GAP-CUST-65](#trace-gap-cust-65) | Validate mailbox selling company | Pending review | Pending review | Pending |
| <a id="gap-cust-66"></a>[GAP-CUST-66](#trace-gap-cust-66) | Hold stale mailbox selections | Pending review | Pending review | Pending |
| <a id="gap-cust-67"></a>[GAP-CUST-67](#trace-gap-cust-67) | Confirm permitted mailbox matches | Change | Pending review | Pending |
| <a id="gap-cust-68"></a>[GAP-CUST-68](#trace-gap-cust-68) | Refuse malformed mailbox addresses | Pending review | Pending review | Pending |
| <a id="gap-cust-69"></a>[GAP-CUST-69](#trace-gap-cust-69) | Refuse system addresses as new buyers | Pending review | Pending review | Pending |
| <a id="gap-cust-70"></a>[GAP-CUST-70](#trace-gap-cust-70) | Retire Odoo customer hierarchy count | Retire | Configure | Proposed |
| <a id="gap-cust-71"></a>[GAP-CUST-71](#trace-gap-cust-71) | Show current Contact details without write-back | Change | Configure | Proposed |
| <a id="gap-cust-72"></a>[GAP-CUST-72](#trace-gap-cust-72) | Refresh only eligible portal partner locations | Pending review | Pending review | Pending |
| <a id="gap-cust-73"></a>[GAP-CUST-73](#trace-gap-cust-73) | Handle visitor ID changes after merge | Change | Pending review | Pending |
| <a id="gap-cust-74"></a>[GAP-CUST-74](#trace-gap-cust-74) | Require confirmation before mailbox customer creation | Change | Pending review | Pending |
| <a id="gap-cust-75"></a>[GAP-CUST-75](#trace-gap-cust-75) | Temporary customer identity copy | Pending review | Pending review | Pending |
| <a id="gap-cust-76"></a>[GAP-CUST-76](#trace-gap-cust-76) | Transitional visit count and separate drill-down | Pending review | Pending review | Pending |
| <a id="gap-cust-77"></a>[GAP-CUST-77](#trace-gap-cust-77) | Buyer linkage for settled storefront corrections | Pending review | Pending review | Pending |

<a id="assessment-vis"></a>
#### Record visibility

Review proposed and pending access decisions for CRM records, order summaries, partner and channel data, and administrative actions.

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-vis-001"></a>[GAP-VIS-001](#trace-gap-vis-001) | Own-record and queue access | Change | Configure | Proposed |
| <a id="gap-vis-002"></a>[GAP-VIS-002](#trace-gap-vis-002) | Selling-company isolation | Change | Configure | Proposed |
| <a id="gap-vis-003"></a>[GAP-VIS-003](#trace-gap-vis-003) | Internal team directory read | Change | Configure | Proposed |
| <a id="gap-vis-004"></a>[GAP-VIS-004](#trace-gap-vis-004) | Point of Sale team administration | Change | Configure | Proposed |
| <a id="gap-vis-005"></a>[GAP-VIS-005](#trace-gap-vis-005) | Assigned partner record read | Pending review | Pending review | Pending |
| <a id="gap-vis-006"></a>[GAP-VIS-006](#trace-gap-vis-006) | Dedicated partner updates | Change | Pending review | Pending |
| <a id="gap-vis-007"></a>[GAP-VIS-007](#trace-gap-vis-007) | Personal Pipeline default | Keep | Configure | Proposed |
| <a id="gap-vis-008"></a>[GAP-VIS-008](#trace-gap-vis-008) | Contact grants and lead linking | Change | Configure | Proposed |
| <a id="gap-vis-009"></a>[GAP-VIS-009](#trace-gap-vis-009) | Activity report audience | Change | Configure | Proposed |
| <a id="gap-vis-010"></a>[GAP-VIS-010](#trace-gap-vis-010) | Deployed automation remains unverified | Pending review | Pending review | Pending |
| <a id="gap-vis-011"></a>[GAP-VIS-011](#trace-gap-vis-011) | Archive without marking Lost | Pending review | Pending review | Pending |
| <a id="gap-vis-012"></a>[GAP-VIS-012](#trace-gap-vis-012) | Protected chat origin link | Change | Configure | Proposed |
| <a id="gap-vis-013"></a>[GAP-VIS-013](#trace-gap-vis-013) | Archived team and roster views | Keep | Configure | Proposed |
| <a id="gap-vis-014"></a>[GAP-VIS-014](#trace-gap-vis-014) | Team setup fields and editing | Change | Configure | Proposed |
| <a id="gap-vis-015"></a>[GAP-VIS-015](#trace-gap-vis-015) | Team membership read | Change | Configure | Proposed |
| <a id="gap-vis-016"></a>[GAP-VIS-016](#trace-gap-vis-016) | Team membership maintenance | Change | Configure | Proposed |
| <a id="gap-vis-017"></a>[GAP-VIS-017](#trace-gap-vis-017) | Seller use of Salesforce order tags | Change | Configure | Proposed |
| <a id="gap-vis-018"></a>[GAP-VIS-018](#trace-gap-vis-018) | Salesforce order tag lifecycle | Change | Configure | Proposed |
| <a id="gap-vis-019"></a>[GAP-VIS-019](#trace-gap-vis-019) | Available Pipeline team choices | Pending review | Pending review | Pending |
| <a id="gap-vis-020"></a>[GAP-VIS-020](#trace-gap-vis-020) | Pipeline record membership | Keep | Configure | Proposed |
| <a id="gap-vis-021"></a>[GAP-VIS-021](#trace-gap-vis-021) | Team triage lists | Change | Configure | Proposed |
| <a id="gap-vis-022"></a>[GAP-VIS-022](#trace-gap-vis-022) | Prepare partner forwarding | Change | Pending review | Pending |
| <a id="gap-vis-023"></a>[GAP-VIS-023](#trace-gap-vis-023) | Survey CRM count retirement | Retire | Configure | Proposed |
| <a id="gap-vis-024"></a>[GAP-VIS-024](#trace-gap-vis-024) | Replacement event replay and legacy shortcut retirement | Retire | Configure | Proposed |
| <a id="gap-vis-025"></a>[GAP-VIS-025](#trace-gap-vis-025) | Registration Desk rule visibility | Retire | Configure | Proposed |
| <a id="gap-vis-026"></a>[GAP-VIS-026](#trace-gap-vis-026) | Event eligibility list maintenance | Change | Configure | Proposed |
| <a id="gap-vis-027"></a>[GAP-VIS-027](#trace-gap-vis-027) | Event generation request administration | Retire | Configure | Proposed |
| <a id="gap-vis-028"></a>[GAP-VIS-028](#trace-gap-vis-028) | Registration source-field permissions | Change | Configure | Proposed |
| <a id="gap-vis-029"></a>[GAP-VIS-029](#trace-gap-vis-029) | Independent event registration and attendee grants | Change | Pending review | Pending |
| <a id="gap-vis-030"></a>[GAP-VIS-030](#trace-gap-vis-030) | Chat composer command retirement | Retire | Standard | Proposed |
| <a id="gap-vis-031"></a>[GAP-VIS-031](#trace-gap-vis-031) | Chat Create Lead action retirement | Retire | Standard | Proposed |
| <a id="gap-vis-032"></a>[GAP-VIS-032](#trace-gap-vis-032) | Final chat origin read | Pending review | Pending review | Pending |
| <a id="gap-vis-033"></a>[GAP-VIS-033](#trace-gap-vis-033) | Final chat member list | Pending review | Pending review | Pending |
| <a id="gap-vis-034"></a>[GAP-VIS-034](#trace-gap-vis-034) | Final chat session count | Pending review | Pending review | Pending |
| <a id="gap-vis-035"></a>[GAP-VIS-035](#trace-gap-vis-035) | Final chat session navigation | Pending review | Pending review | Pending |
| <a id="gap-vis-036"></a>[GAP-VIS-036](#trace-gap-vis-036) | Prospect mining request administration | Pending review | Pending review | Pending |
| <a id="gap-vis-037"></a>[GAP-VIS-037](#trace-gap-vis-037) | Mining request result count | Pending review | Pending review | Pending |
| <a id="gap-vis-038"></a>[GAP-VIS-038](#trace-gap-vis-038) | Mining result navigation | Pending review | Pending review | Pending |
| <a id="gap-vis-039"></a>[GAP-VIS-039](#trace-gap-vis-039) | Reveal rule administration | Pending review | Pending review | Pending |
| <a id="gap-vis-040"></a>[GAP-VIS-040](#trace-gap-vis-040) | Broad reveal rule read | Pending review | Pending review | Pending |
| <a id="gap-vis-041"></a>[GAP-VIS-041](#trace-gap-vis-041) | Own and unassigned reveal rule read | Pending review | Pending review | Pending |
| <a id="gap-vis-042"></a>[GAP-VIS-042](#trace-gap-vis-042) | Reveal visit maintenance | Pending review | Pending review | Pending |
| <a id="gap-vis-043"></a>[GAP-VIS-043](#trace-gap-vis-043) | Broad reveal visit read | Pending review | Pending review | Pending |
| <a id="gap-vis-044"></a>[GAP-VIS-044](#trace-gap-vis-044) | Owner-scoped reveal visit read | Pending review | Pending review | Pending |
| <a id="gap-vis-045"></a>[GAP-VIS-045](#trace-gap-vis-045) | Reveal result counts | Pending review | Pending review | Pending |
| <a id="gap-vis-046"></a>[GAP-VIS-046](#trace-gap-vis-046) | Reveal result navigation | Pending review | Pending review | Pending |
| <a id="gap-vis-047"></a>[GAP-VIS-047](#trace-gap-vis-047) | All Teams and empty board stages | Pending review | Pending review | Pending |
| <a id="gap-vis-048"></a>[GAP-VIS-048](#trace-gap-vis-048) | Team setup shortcut | Change | Configure | Proposed |
| <a id="gap-vis-049"></a>[GAP-VIS-049](#trace-gap-vis-049) | Sales and Reporting navigation | Keep | Configure | Proposed |
| <a id="gap-vis-050"></a>[GAP-VIS-050](#trace-gap-vis-050) | CRM configuration navigation | Change | Configure | Proposed |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-vis-051"></a>[GAP-VIS-051](#trace-gap-vis-051) | Contact setup navigation | Change | Configure | Proposed |
| <a id="gap-vis-052"></a>[GAP-VIS-052](#trace-gap-vis-052) | Team setup controls | Change | Configure | Proposed |
| <a id="gap-vis-053"></a>[GAP-VIS-053](#trace-gap-vis-053) | Team report shortcuts | Change | Configure | Proposed |
| <a id="gap-vis-054"></a>[GAP-VIS-054](#trace-gap-vis-054) | Type and conversion report filters | Change | Configure | Proposed |
| <a id="gap-vis-055"></a>[GAP-VIS-055](#trace-gap-vis-055) | Recurring plan setup retirement or replacement | Retire | Configure | Proposed |
| <a id="gap-vis-056"></a>[GAP-VIS-056](#trace-gap-vis-056) | Read of authoritative phone suppression | Pending review | Pending review | Pending |
| <a id="gap-vis-057"></a>[GAP-VIS-057](#trace-gap-vis-057) | Authorized phone suppression removal | Pending review | Pending review | Pending |
| <a id="gap-vis-058"></a>[GAP-VIS-058](#trace-gap-vis-058) | Visitor identity read scope | Retire | Configure | Proposed |
| <a id="gap-vis-059"></a>[GAP-VIS-059](#trace-gap-vis-059) | Tracking-row read scope | Retire | Configure | Proposed |
| <a id="gap-vis-060"></a>[GAP-VIS-060](#trace-gap-vis-060) | Read of retained Lead-linked visits | Pending review | Pending review | Pending |
| <a id="gap-vis-061"></a>[GAP-VIS-061](#trace-gap-vis-061) | Contact opportunity indicator | Change | Configure | Proposed |
| <a id="gap-vis-062"></a>[GAP-VIS-062](#trace-gap-vis-062) | Own Documents internal partner report | Pending review | Pending review | Pending |
| <a id="gap-vis-063"></a>[GAP-VIS-063](#trace-gap-vis-063) | All Documents internal partner report | Pending review | Pending review | Pending |
| <a id="gap-vis-064"></a>[GAP-VIS-064](#trace-gap-vis-064) | Activity read access | Change | Configure | Proposed |
| <a id="gap-vis-065"></a>[GAP-VIS-065](#trace-gap-vis-065) | Activity create access | Change | Configure | Proposed |
| <a id="gap-vis-066"></a>[GAP-VIS-066](#trace-gap-vis-066) | Activity update access | Change | Configure | Proposed |
| <a id="gap-vis-067"></a>[GAP-VIS-067](#trace-gap-vis-067) | Activity delete access | Change | Configure | Proposed |
| <a id="gap-vis-068"></a>[GAP-VIS-068](#trace-gap-vis-068) | CRM activity plan setup | Change | Configure | Proposed |
| <a id="gap-vis-069"></a>[GAP-VIS-069](#trace-gap-vis-069) | Core activity type setup | Change | Configure | Proposed |
| <a id="gap-vis-070"></a>[GAP-VIS-070](#trace-gap-vis-070) | Quote activity-type setup | Pending review | Pending review | Pending |
| <a id="gap-vis-071"></a>[GAP-VIS-071](#trace-gap-vis-071) | Email unblock authority | Pending review | Pending review | Pending |
| <a id="gap-vis-072"></a>[GAP-VIS-072](#trace-gap-vis-072) | Digest report destination | Retire | Pending review | Pending |
| <a id="gap-vis-073"></a>[GAP-VIS-073](#trace-gap-vis-073) | Digest switch and recipient permissions | Retire | Pending review | Pending |
| <a id="gap-vis-074"></a>[GAP-VIS-074](#trace-gap-vis-074) | Text template read access | Pending review | Pending review | Pending |
| <a id="gap-vis-075"></a>[GAP-VIS-075](#trace-gap-vis-075) | Text template maintenance access | Pending review | Pending review | Pending |
| <a id="gap-vis-076"></a>[GAP-VIS-076](#trace-gap-vis-076) | Campaign attribution count | Change | Configure | Proposed |
| <a id="gap-vis-077"></a>[GAP-VIS-077](#trace-gap-vis-077) | Campaign record drill-down | Change | Configure | Proposed |
| <a id="gap-vis-078"></a>[GAP-VIS-078](#trace-gap-vis-078) | Campaign form and card shortcuts | Retire | Configure | Proposed |
| <a id="gap-vis-080"></a>[GAP-VIS-080](#trace-gap-vis-080) | Customer link and draft authority | Change | Configure | Proposed |
| <a id="gap-vis-081"></a>[GAP-VIS-081](#trace-gap-vis-081) | Authorized seller Order access | Change | Pending review | Pending |
| <a id="gap-vis-082"></a>[GAP-VIS-082](#trace-gap-vis-082) | Scope Order-line authorization | Change | Pending review | Pending |
| <a id="gap-vis-083"></a>[GAP-VIS-083](#trace-gap-vis-083) | Company-scoped cross-seller Order access | Change | Pending review | Pending |
| <a id="gap-vis-084"></a>[GAP-VIS-084](#trace-gap-vis-084) | Cross-seller line maintenance | Change | Pending review | Pending |
| <a id="gap-vis-085"></a>[GAP-VIS-085](#trace-gap-vis-085) | Order deletion administration | Change | Pending review | Pending |
| <a id="gap-vis-086"></a>[GAP-VIS-086](#trace-gap-vis-086) | Successor customer Order access | Change | Pending review | Pending |
| <a id="gap-vis-087"></a>[GAP-VIS-087](#trace-gap-vis-087) | Successor customer Order-line access | Change | Pending review | Pending |
| <a id="gap-vis-088"></a>[GAP-VIS-088](#trace-gap-vis-088) | Finance projection read | Change | Pending review | Pending |
| <a id="gap-vis-089"></a>[GAP-VIS-089](#trace-gap-vis-089) | Finance update authority | Change | Pending review | Pending |
| <a id="gap-vis-090"></a>[GAP-VIS-090](#trace-gap-vis-090) | POS lookup and commercial access boundary | Change | Pending review | Pending |
| <a id="gap-vis-091"></a>[GAP-VIS-091](#trace-gap-vis-091) | Active-company order boundary | Change | Pending review | Pending |
| <a id="gap-vis-092"></a>[GAP-VIS-092](#trace-gap-vis-092) | Stale-stage report lookback | Pending review | Pending review | Pending |
| <a id="gap-vis-093"></a>[GAP-VIS-093](#trace-gap-vis-093) | CRM record deletion authority | Change | Configure | Proposed |
| <a id="gap-vis-094"></a>[GAP-VIS-094](#trace-gap-vis-094) | Sales team maintenance authority | Change | Pending review | Pending |
| <a id="gap-vis-095"></a>[GAP-VIS-095](#trace-gap-vis-095) | Activity Analysis report read | Change | Configure | Proposed |
| <a id="gap-vis-096"></a>[GAP-VIS-096](#trace-gap-vis-096) | Stage value read | Change | Configure | Proposed |
| <a id="gap-vis-097"></a>[GAP-VIS-097](#trace-gap-vis-097) | Stage catalogue administration | Change | Configure | Proposed |
| <a id="gap-vis-098"></a>[GAP-VIS-098](#trace-gap-vis-098) | Contact category administration | Change | Configure | Proposed |
| <a id="gap-vis-099"></a>[GAP-VIS-099](#trace-gap-vis-099) | Lost reason catalogue administration | Change | Configure | Proposed |
| <a id="gap-vis-100"></a>[GAP-VIS-100](#trace-gap-vis-100) | Lost reason value read | Change | Configure | Proposed |
| <a id="gap-vis-101"></a>[GAP-VIS-101](#trace-gap-vis-101) | Calendar administrator and private events | Change | Configure | Proposed |

Part 3

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-vis-102"></a>[GAP-VIS-102](#trace-gap-vis-102) | Seller calendar actions and capture | Change | Configure | Proposed |
| <a id="gap-vis-103"></a>[GAP-VIS-103](#trace-gap-vis-103) | Event type value administration | Change | Configure | Proposed |
| <a id="gap-vis-104"></a>[GAP-VIS-104](#trace-gap-vis-104) | Event type value read | Change | Configure | Proposed |
| <a id="gap-vis-105"></a>[GAP-VIS-105](#trace-gap-vis-105) | Task type administration | Change | Configure | Proposed |
| <a id="gap-vis-106"></a>[GAP-VIS-106](#trace-gap-vis-106) | Retire legacy scoring table access | Retire | Configure | Proposed |
| <a id="gap-vis-110"></a>[GAP-VIS-110](#trace-gap-vis-110) | Replace Mark Lost wizard rights | Retire | Configure | Proposed |
| <a id="gap-vis-111"></a>[GAP-VIS-111](#trace-gap-vis-111) | Retire mass-conversion wizard access | Retire | Configure | Proposed |
| <a id="gap-vis-112"></a>[GAP-VIS-112](#trace-gap-vis-112) | Retire Opportunity merge wizard access | Retire | Configure | Proposed |
| <a id="gap-vis-113"></a>[GAP-VIS-113](#trace-gap-vis-113) | Recurring plan administration | Pending review | Pending review | Pending |
| <a id="gap-vis-114"></a>[GAP-VIS-114](#trace-gap-vis-114) | Recurring plan read | Pending review | Pending review | Pending |
| <a id="gap-vis-115"></a>[GAP-VIS-115](#trace-gap-vis-115) | Scoring settings versus execution | Pending review | Pending review | Pending |
| <a id="gap-vis-116"></a>[GAP-VIS-116](#trace-gap-vis-116) | Activity plan read | Pending review | Pending review | Pending |
| <a id="gap-vis-117"></a>[GAP-VIS-117](#trace-gap-vis-117) | Activity plan maintenance | Pending review | Pending review | Pending |
| <a id="gap-vis-118"></a>[GAP-VIS-118](#trace-gap-vis-118) | Activity template read | Pending review | Pending review | Pending |
| <a id="gap-vis-119"></a>[GAP-VIS-119](#trace-gap-vis-119) | Activity template maintenance | Pending review | Pending review | Pending |
| <a id="gap-vis-120"></a>[GAP-VIS-120](#trace-gap-vis-120) | Partner lead list | Pending review | Pending review | Pending |
| <a id="gap-vis-121"></a>[GAP-VIS-121](#trace-gap-vis-121) | Assigned opportunity list | Pending review | Pending review | Pending |
| <a id="gap-vis-122"></a>[GAP-VIS-122](#trace-gap-vis-122) | Partner outcome and activity filters | Pending review | Pending review | Pending |
| <a id="gap-vis-123"></a>[GAP-VIS-123](#trace-gap-vis-123) | Partner detail checks | Pending review | Pending review | Pending |
| <a id="gap-vis-124"></a>[GAP-VIS-124](#trace-gap-vis-124) | Partner grade and navigation | Pending review | Pending review | Pending |
| <a id="gap-vis-125"></a>[GAP-VIS-125](#trace-gap-vis-125) | Partner stage reference versus update | Pending review | Pending review | Pending |
| <a id="gap-vis-126"></a>[GAP-VIS-126](#trace-gap-vis-126) | Partner messages versus deal edits | Pending review | Pending review | Pending |
| <a id="gap-vis-127"></a>[GAP-VIS-127](#trace-gap-vis-127) | Partner links and fallback | Pending review | Pending review | Pending |
| <a id="gap-vis-128"></a>[GAP-VIS-128](#trace-gap-vis-128) | Mailbox sender and keyword search | Change | Pending review | Pending |
| <a id="gap-vis-129"></a>[GAP-VIS-129](#trace-gap-vis-129) | Mailbox contact-panel visibility | Pending review | Pending review | Pending |
| <a id="gap-vis-130"></a>[GAP-VIS-130](#trace-gap-vis-130) | Mailbox operation allowlist | Pending review | Pending review | Pending |
| <a id="gap-vis-131"></a>[GAP-VIS-131](#trace-gap-vis-131) | Mailbox forecast and recurring-revenue display | Pending review | Pending review | Pending |
| <a id="gap-vis-132"></a>[GAP-VIS-132](#trace-gap-vis-132) | My Activities scope | Pending review | Pending review | Pending |
| <a id="gap-vis-133"></a>[GAP-VIS-133](#trace-gap-vis-133) | Activity menu deadline shortcuts | Pending review | Pending review | Pending |
| <a id="gap-vis-134"></a>[GAP-VIS-134](#trace-gap-vis-134) | Opportunity outcome and deadline filters | Pending review | Pending review | Pending |
| <a id="gap-vis-135"></a>[GAP-VIS-135](#trace-gap-vis-135) | Forecast startup scope | Pending review | Pending review | Pending |
| <a id="gap-vis-136"></a>[GAP-VIS-136](#trace-gap-vis-136) | Forecast horizon extension | Pending review | Pending review | Pending |
| <a id="gap-vis-137"></a>[GAP-VIS-137](#trace-gap-vis-137) | Forecast close-date rescheduling | Pending review | Pending review | Pending |
| <a id="gap-vis-138"></a>[GAP-VIS-138](#trace-gap-vis-138) | Pipeline Analysis type filter | Pending review | Pending review | Pending |
| <a id="gap-vis-139"></a>[GAP-VIS-139](#trace-gap-vis-139) | Leads Analysis creation window | Pending review | Pending review | Pending |
| <a id="gap-vis-140"></a>[GAP-VIS-140](#trace-gap-vis-140) | Team pipeline startup filters | Pending review | Pending review | Pending |
| <a id="gap-vis-141"></a>[GAP-VIS-141](#trace-gap-vis-141) | Team Leads Analysis date default | Pending review | Pending review | Pending |
| <a id="gap-vis-142"></a>[GAP-VIS-142](#trace-gap-vis-142) | Global activity report completion window | Pending review | Pending review | Pending |
| <a id="gap-vis-143"></a>[GAP-VIS-143](#trace-gap-vis-143) | Team activity report date scope | Pending review | Pending review | Pending |
| <a id="gap-vis-144"></a>[GAP-VIS-144](#trace-gap-vis-144) | Activity drill-down authorization | Pending review | Pending review | Pending |
| <a id="gap-vis-145"></a>[GAP-VIS-145](#trace-gap-vis-145) | Phone and mobile search | Pending review | Pending review | Pending |
| <a id="gap-vis-146"></a>[GAP-VIS-146](#trace-gap-vis-146) | Private calendar detail masking | Pending review | Pending review | Pending |
| <a id="gap-vis-147"></a>[GAP-VIS-147](#trace-gap-vis-147) | Calendar server modification guard | Pending review | Pending review | Pending |
| <a id="gap-vis-148"></a>[GAP-VIS-148](#trace-gap-vis-148) | Calendar form edit controls | Pending review | Pending review | Pending |
| <a id="gap-vis-149"></a>[GAP-VIS-149](#trace-gap-vis-149) | Calculated-field automation | Pending review | Pending review | Pending |
| <a id="gap-vis-150"></a>[GAP-VIS-150](#trace-gap-vis-150) | Before-delete automation | Pending review | Pending review | Pending |
| <a id="gap-vis-151"></a>[GAP-VIS-151](#trace-gap-vis-151) | Unsaved form automation | Pending review | Pending review | Pending |
| <a id="gap-vis-152"></a>[GAP-VIS-152](#trace-gap-vis-152) | Timed automation boundaries | Pending review | Pending review | Pending |
| <a id="gap-vis-153"></a>[GAP-VIS-153](#trace-gap-vis-153) | Timed-job polling cadence | Pending review | Pending review | Pending |
| <a id="gap-vis-154"></a>[GAP-VIS-154](#trace-gap-vis-154) | Retire or replace inbound webhook | Retire | Pending review | Pending |

Part 4

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-vis-155"></a>[GAP-VIS-155](#trace-gap-vis-155) | Grouped action admission | Pending review | Pending review | Pending |
| <a id="gap-vis-156"></a>[GAP-VIS-156](#trace-gap-vis-156) | Ungrouped action admission | Pending review | Pending review | Pending |
| <a id="gap-vis-157"></a>[GAP-VIS-157](#trace-gap-vis-157) | Action warnings and dispatch | Pending review | Pending review | Pending |
| <a id="gap-vis-158"></a>[GAP-VIS-158](#trace-gap-vis-158) | Action creates a configured record | Pending review | Pending review | Pending |
| <a id="gap-vis-159"></a>[GAP-VIS-159](#trace-gap-vis-159) | Action copies a configured record | Pending review | Pending review | Pending |
| <a id="gap-vis-160"></a>[GAP-VIS-160](#trace-gap-vis-160) | Action updates a form or record | Pending review | Pending review | Pending |
| <a id="gap-vis-161"></a>[GAP-VIS-161](#trace-gap-vis-161) | Action executes configured code | Pending review | Pending review | Pending |
| <a id="gap-vis-162"></a>[GAP-VIS-162](#trace-gap-vis-162) | Ordered child actions | Pending review | Pending review | Pending |
| <a id="gap-vis-163"></a>[GAP-VIS-163](#trace-gap-vis-163) | Recycle administration access | Pending review | Pending review | Pending |
| <a id="gap-vis-164"></a>[GAP-VIS-164](#trace-gap-vis-164) | Recycle scan scope and cutoffs | Pending review | Pending review | Pending |
| <a id="gap-vis-165"></a>[GAP-VIS-165](#trace-gap-vis-165) | Manual recycle queue | Pending review | Pending review | Pending |
| <a id="gap-vis-166"></a>[GAP-VIS-166](#trace-gap-vis-166) | Automatic recycle validation | Pending review | Pending review | Pending |
| <a id="gap-vis-167"></a>[GAP-VIS-167](#trace-gap-vis-167) | Permanent recycle deletion | Pending review | Pending review | Pending |
| <a id="gap-vis-168"></a>[GAP-VIS-168](#trace-gap-vis-168) | Dismiss recycle suggestion | Pending review | Pending review | Pending |
| <a id="gap-vis-169"></a>[GAP-VIS-169](#trace-gap-vis-169) | Restore recycle suggestion | Pending review | Pending review | Pending |
| <a id="gap-vis-170"></a>[GAP-VIS-170](#trace-gap-vis-170) | Clear stale suggestions | Pending review | Pending review | Pending |
| <a id="gap-vis-171"></a>[GAP-VIS-171](#trace-gap-vis-171) | Disable recycle rule and queue | Pending review | Pending review | Pending |
| <a id="gap-vis-172"></a>[GAP-VIS-172](#trace-gap-vis-172) | Manual recycle reminders | Pending review | Pending review | Pending |
| <a id="gap-vis-173"></a>[GAP-VIS-173](#trace-gap-vis-173) | Read-filtered Similar Leads review | Change | Pending review | Pending |
| <a id="gap-vis-174"></a>[GAP-VIS-174](#trace-gap-vis-174) | All-salesperson grant | Change | Configure | Proposed |
| <a id="gap-vis-175"></a>[GAP-VIS-175](#trace-gap-vis-175) | Survey results navigation retirement | Retire | Configure | Proposed |
| <a id="gap-vis-176"></a>[GAP-VIS-176](#trace-gap-vis-176) | Event CRM count retirement | Retire | Configure | Proposed |
| <a id="gap-vis-177"></a>[GAP-VIS-177](#trace-gap-vis-177) | Event CRM navigation retirement | Retire | Configure | Proposed |
| <a id="gap-vis-178"></a>[GAP-VIS-178](#trace-gap-vis-178) | Registration CRM count retirement | Retire | Configure | Proposed |
| <a id="gap-vis-179"></a>[GAP-VIS-179](#trace-gap-vis-179) | Registration CRM navigation retirement | Retire | Configure | Proposed |
| <a id="gap-vis-180"></a>[GAP-VIS-180](#trace-gap-vis-180) | Chatbot CRM count retirement | Retire | Configure | Proposed |
| <a id="gap-vis-181"></a>[GAP-VIS-181](#trace-gap-vis-181) | Chatbot results navigation retirement | Retire | Configure | Proposed |
| <a id="gap-vis-182"></a>[GAP-VIS-182](#trace-gap-vis-182) | Mailing results navigation retirement | Retire | Configure | Proposed |
| <a id="gap-vis-183"></a>[GAP-VIS-183](#trace-gap-vis-183) | Mailing Draft shortcut retirement | Retire | Configure | Proposed |
| <a id="gap-vis-184"></a>[GAP-VIS-184](#trace-gap-vis-184) | Temporary chat origin transcript read | Pending review | Pending review | Pending |
| <a id="gap-vis-185"></a>[GAP-VIS-185](#trace-gap-vis-185) | Temporary chat member list | Pending review | Pending review | Pending |
| <a id="gap-vis-186"></a>[GAP-VIS-186](#trace-gap-vis-186) | Temporary chat session count | Pending review | Pending review | Pending |
| <a id="gap-vis-187"></a>[GAP-VIS-187](#trace-gap-vis-187) | Temporary chat session navigation | Pending review | Pending review | Pending |
| <a id="gap-vis-188"></a>[GAP-VIS-188](#trace-gap-vis-188) | Final chat member add | Pending review | Pending review | Pending |
| <a id="gap-vis-189"></a>[GAP-VIS-189](#trace-gap-vis-189) | Temporary chat member add | Pending review | Pending review | Pending |
| <a id="gap-vis-190"></a>[GAP-VIS-190](#trace-gap-vis-190) | Authority for CRM SMS phone suppression | Pending review | Pending review | Pending |
| <a id="gap-vis-191"></a>[GAP-VIS-191](#trace-gap-vis-191) | Order activity-type setup | Pending review | Pending review | Pending |
| <a id="gap-vis-192"></a>[GAP-VIS-192](#trace-gap-vis-192) | Product activity-type setup | Pending review | Pending review | Pending |

<a id="assessment-quote"></a>
#### Quotation handoff

Compare the choices for requesting a draft, linking orders and projects, and reflecting order status and confirmations on opportunities.

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-quote-01"></a>[GAP-QUOTE-01](#trace-gap-quote-01) | Save one draft without changing the deal | Pending review | Pending review | Pending |
| <a id="gap-quote-02"></a>[GAP-QUOTE-02](#trace-gap-quote-02) | Optional buyer suggestion | Pending review | Pending review | Pending |
| <a id="gap-quote-03"></a>[GAP-QUOTE-03](#trace-gap-quote-03) | Authorized existing-order link | Change | Pending review | Pending |
| <a id="gap-quote-04"></a>[GAP-QUOTE-04](#trace-gap-quote-04) | Viewer-scoped quotation count | Change | Pending review | Pending |
| <a id="gap-quote-05"></a>[GAP-QUOTE-05](#trace-gap-quote-05) | Confirmation and independent expected amount | Change | Pending review | Pending |
| <a id="gap-quote-06"></a>[GAP-QUOTE-06](#trace-gap-quote-06) | Readable default project on a draft | Pending review | Pending review | Pending |
| <a id="gap-quote-07"></a>[GAP-QUOTE-07](#trace-gap-quote-07) | Write or skip the project reinvoiced order | Pending review | Pending review | Pending |
| <a id="gap-quote-08"></a>[GAP-QUOTE-08](#trace-gap-quote-08) | Confirmation guard for event lines in Salesforce | Change | Pending review | Pending |
| <a id="gap-quote-09"></a>[GAP-QUOTE-09](#trace-gap-quote-09) | Server-side eligibility at Salesforce Quote save and retry | Change | Configure | Proposed |
| <a id="gap-quote-10"></a>[GAP-QUOTE-10](#trace-gap-quote-10) | Linked quotations navigation | Pending review | Pending review | Pending |
| <a id="gap-quote-11"></a>[GAP-QUOTE-11](#trace-gap-quote-11) | Confirm creation of a new buyer | Pending review | Pending review | Pending |
| <a id="gap-quote-12"></a>[GAP-QUOTE-12](#trace-gap-quote-12) | Authorized replacement of a linked buyer | Pending review | Pending review | Pending |
| <a id="gap-quote-13"></a>[GAP-QUOTE-13](#trace-gap-quote-13) | Require a buyer before a request | Pending review | Pending review | Pending |
| <a id="gap-quote-14"></a>[GAP-QUOTE-14](#trace-gap-quote-14) | Eligible Opportunity owner as Salesforce Quote seller | Change | Configure | Proposed |
| <a id="gap-quote-15"></a>[GAP-QUOTE-15](#trace-gap-quote-15) | Optional eligible team default on Salesforce Quotes | Change | Configure | Proposed |
| <a id="gap-quote-16"></a>[GAP-QUOTE-16](#trace-gap-quote-16) | Optional global My Quotations view | Pending review | Pending review | Pending |
| <a id="gap-quote-17"></a>[GAP-QUOTE-17](#trace-gap-quote-17) | Explicit project association | Pending review | Pending review | Pending |
| <a id="gap-quote-18"></a>[GAP-QUOTE-18](#trace-gap-quote-18) | Quotation eligibility after Closed Won | Pending review | Pending review | Pending |
| <a id="gap-quote-19"></a>[GAP-QUOTE-19](#trace-gap-quote-19) | Draft prefill and tracking reference | Pending review | Pending review | Pending |
| <a id="gap-quote-20"></a>[GAP-QUOTE-20](#trace-gap-quote-20) | Require explicit Existing selection | Change | Configure | Proposed |
| <a id="gap-quote-21"></a>[GAP-QUOTE-21](#trace-gap-quote-21) | Viewer-scoped linked Order count | Change | Pending review | Pending |
| <a id="gap-quote-22"></a>[GAP-QUOTE-22](#trace-gap-quote-22) | General confirmation-state guard | Change | Pending review | Pending |
| <a id="gap-quote-23"></a>[GAP-QUOTE-23](#trace-gap-quote-23) | Linked orders navigation | Pending review | Pending review | Pending |
| <a id="gap-quote-24"></a>[GAP-QUOTE-24](#trace-gap-quote-24) | Optional cancelled-quotation visibility (nonblocking) | Pending review | Pending review | Pending |
| <a id="gap-quote-25"></a>[GAP-QUOTE-25](#trace-gap-quote-25) | Optional buyer filter on linked orders (nonblocking) | Pending review | Pending review | Pending |
| <a id="gap-quote-26"></a>[GAP-QUOTE-26](#trace-gap-quote-26) | Optional Orders shortcut hiding at zero readable orders | Pending review | Pending review | Pending |
| <a id="gap-quote-27"></a>[GAP-QUOTE-27](#trace-gap-quote-27) | Temporary quotation commands | Pending review | Pending review | Pending |
| <a id="gap-quote-28"></a>[GAP-QUOTE-28](#trace-gap-quote-28) | Temporary confirmation snapshots | Pending review | Pending review | Pending |
| <a id="gap-quote-29"></a>[GAP-QUOTE-29](#trace-gap-quote-29) | Temporary viewer-scoped status collection; [gross reporting is separate](#gap-quote-34) | Pending review | Pending review | Pending |
| <a id="gap-quote-30"></a>[GAP-QUOTE-30](#trace-gap-quote-30) | Temporary existing-order link | Pending review | Pending review | Pending |
| <a id="gap-quote-31"></a>[GAP-QUOTE-31](#trace-gap-quote-31) | Temporary project link | Pending review | Pending review | Pending |
| <a id="gap-quote-32"></a>[GAP-QUOTE-32](#trace-gap-quote-32) | Temporary project default on drafting | Pending review | Pending review | Pending |
| <a id="gap-quote-33"></a>[GAP-QUOTE-33](#trace-gap-quote-33) | Temporary automatic rebilling reference | Pending review | Pending review | Pending |
| <a id="gap-quote-34"></a>[GAP-QUOTE-34](#trace-gap-quote-34) | Viewer-scoped tax-inclusive Order gross report; [counts are separate](#gap-quote-21) | Change | Pending review | Pending |
| <a id="gap-quote-35"></a>[GAP-QUOTE-35](#trace-gap-quote-35) | Same-Order reconfirmation retirement | Pending review | Pending review | Pending |

<a id="assessment-act"></a>
#### Mail, activities and meetings

Review proposals and open choices for email routing, notices, tasks, meetings, texting, and report subscriptions.

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-act-01"></a>[GAP-ACT-01](#trace-gap-act-01) | Duplicate email delivery | Change | Custom | Proposed |
| <a id="gap-act-02"></a>[GAP-ACT-02](#trace-gap-act-02) | Authorized email replies | Change | Custom | Proposed |
| <a id="gap-act-03"></a>[GAP-ACT-03](#trace-gap-act-03) | Creation notice recipients | Pending review | Pending review | Pending |
| <a id="gap-act-04"></a>[GAP-ACT-04](#trace-gap-act-04) | Notice after a Won stage move | Pending review | Pending review | Pending |
| <a id="gap-act-05"></a>[GAP-ACT-05](#trace-gap-act-05) | Reply address for thread notices | Pending review | Pending review | Pending |
| <a id="gap-act-06"></a>[GAP-ACT-06](#trace-gap-act-06) | Calendar context for linked activities | Pending review | Pending review | Pending |
| <a id="gap-act-07"></a>[GAP-ACT-07](#trace-gap-act-07) | Meeting event without a duplicate note | Change | Standard | Proposed |
| <a id="gap-act-08"></a>[GAP-ACT-08](#trace-gap-act-08) | Partner edits to their own activity | Pending review | Pending review | Pending |
| <a id="gap-act-09"></a>[GAP-ACT-09](#trace-gap-act-09) | Single-record CRM SMS | Retire | Pending review | Pending |
| <a id="gap-act-10"></a>[GAP-ACT-10](#trace-gap-act-10) | Visitor SMS recipient ranking | Pending review | Pending review | Pending |
| <a id="gap-act-11"></a>[GAP-ACT-11](#trace-gap-act-11) | Retire mailing-count write-back; decide attribution | Change | Pending review | Pending |
| <a id="gap-act-12"></a>[GAP-ACT-12](#trace-gap-act-12) | Meeting links on CRM deletion | Pending review | Pending review | Pending |
| <a id="gap-act-13"></a>[GAP-ACT-13](#trace-gap-act-13) | Team and membership creator following | Pending review | Pending review | Pending |
| <a id="gap-act-14"></a>[GAP-ACT-14](#trace-gap-act-14) | Seeded team administrator following | Pending review | Pending review | Pending |
| <a id="gap-act-15"></a>[GAP-ACT-15](#trace-gap-act-15) | Team discussion without team edit | Pending review | Pending review | Pending |
| <a id="gap-act-16"></a>[GAP-ACT-16](#trace-gap-act-16) | Retire automatic chat creation backlinks | Retire | Configure | Proposed |
| <a id="gap-act-17"></a>[GAP-ACT-17](#trace-gap-act-17) | Optional independent reveal shortage notice | Pending review | Pending review | Pending |
| <a id="gap-act-18"></a>[GAP-ACT-18](#trace-gap-act-18) | Contact details in creation history | Pending review | Pending review | Pending |
| <a id="gap-act-19"></a>[GAP-ACT-19](#trace-gap-act-19) | Phone number for saved call activities | Pending review | Pending review | Pending |
| <a id="gap-act-20"></a>[GAP-ACT-20](#trace-gap-act-20) | Retire visitor email’s CRM-derived defaults | Retire | Configure | Proposed |
| <a id="gap-act-21"></a>[GAP-ACT-21](#trace-gap-act-21) | Enrichment request and per-record results | Pending review | Pending review | Pending |
| <a id="gap-act-22"></a>[GAP-ACT-22](#trace-gap-act-22) | Replies to automated loop alerts | Pending review | Pending review | Pending |
| <a id="gap-act-23"></a>[GAP-ACT-23](#trace-gap-act-23) | Inbound repetition cap and exemptions | Pending review | Pending review | Pending |
| <a id="gap-act-24"></a>[GAP-ACT-24](#trace-gap-act-24) | Delivery bounce bookkeeping | Pending review | Pending review | Pending |
| <a id="gap-act-25"></a>[GAP-ACT-25](#trace-gap-act-25) | When inbound mail clears a bounce count | Pending review | Pending review | Pending |
| <a id="gap-act-26"></a>[GAP-ACT-26](#trace-gap-act-26) | Route priority for verified replies | Change | Custom | Proposed |
| <a id="gap-act-27"></a>[GAP-ACT-27](#trace-gap-act-27) | Mapped inbox and pinned thread | Pending review | Pending review | Pending |
| <a id="gap-act-28"></a>[GAP-ACT-28](#trace-gap-act-28) | No fallback for an unmapped destination | Change | Custom | Proposed |
| <a id="gap-act-29"></a>[GAP-ACT-29](#trace-gap-act-29) | Prior author on email reply notices | Pending review | Pending review | Pending |
| <a id="gap-act-30"></a>[GAP-ACT-30](#trace-gap-act-30) | Team subscriptions carried to records | Pending review | Pending review | Pending |
| <a id="gap-act-31"></a>[GAP-ACT-31](#trace-gap-act-31) | Notice after a reason-only update | Pending review | Pending review | Pending |
| <a id="gap-act-32"></a>[GAP-ACT-32](#trace-gap-act-32) | Ordinary stage change notice | Pending review | Pending review | Pending |
| <a id="gap-act-33"></a>[GAP-ACT-33](#trace-gap-act-33) | Restored notice trigger | Pending review | Pending review | Pending |
| <a id="gap-act-34"></a>[GAP-ACT-34](#trace-gap-act-34) | Notice after an actual loss | Pending review | Pending review | Pending |
| <a id="gap-act-35"></a>[GAP-ACT-35](#trace-gap-act-35) | History of tracked CRM field edits | Pending review | Pending review | Pending |
| <a id="gap-act-36"></a>[GAP-ACT-36](#trace-gap-act-36) | Automatic owner following | Pending review | Pending review | Pending |
| <a id="gap-act-37"></a>[GAP-ACT-37](#trace-gap-act-37) | Notice to a newly assigned seller | Pending review | Pending review | Pending |
| <a id="gap-act-38"></a>[GAP-ACT-38](#trace-gap-act-38) | Reply address for existing conversations | Pending review | Pending review | Pending |
| <a id="gap-act-39"></a>[GAP-ACT-39](#trace-gap-act-39) | Reply address for new conversations | Pending review | Pending review | Pending |
| <a id="gap-act-40"></a>[GAP-ACT-40](#trace-gap-act-40) | Meeting defaults and reschedule context | Pending review | Pending review | Pending |
| <a id="gap-act-41"></a>[GAP-ACT-41](#trace-gap-act-41) | Meeting action visibility and permission | Pending review | Pending review | Pending |
| <a id="gap-act-42"></a>[GAP-ACT-42](#trace-gap-act-42) | Meeting date without private metadata | Pending review | Pending review | Pending |
| <a id="gap-act-43"></a>[GAP-ACT-43](#trace-gap-act-43) | Single-record meeting scheduling | Change | Standard | Proposed |
| <a id="gap-act-44"></a>[GAP-ACT-44](#trace-gap-act-44) | Meeting participants and defaults | Pending review | Pending review | Pending |
| <a id="gap-act-45"></a>[GAP-ACT-45](#trace-gap-act-45) | Lead and opportunity meeting links | Change | Standard | Proposed |
| <a id="gap-act-46"></a>[GAP-ACT-46](#trace-gap-act-46) | Opportunity meeting search and picker | Change | Configure | Proposed |
| <a id="gap-act-47"></a>[GAP-ACT-47](#trace-gap-act-47) | Standalone calendar defaults | Pending review | Pending review | Pending |
| <a id="gap-act-48"></a>[GAP-ACT-48](#trace-gap-act-48) | Meeting save versus separate follow-up | Pending review | Pending review | Pending |
| <a id="gap-act-49"></a>[GAP-ACT-49](#trace-gap-act-49) | Partner follow-up creation | Pending review | Pending review | Pending |
| <a id="gap-act-50"></a>[GAP-ACT-50](#trace-gap-act-50) | Invalid partner follow-up deadline | Pending review | Pending review | Pending |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-act-51"></a>[GAP-ACT-51](#trace-gap-act-51) | Retain meetings after opportunity deletion | Pending review | Pending review | Pending |
| <a id="gap-act-52"></a>[GAP-ACT-52](#trace-gap-act-52) | Meeting updates versus task updates | Pending review | Pending review | Pending |
| <a id="gap-act-53"></a>[GAP-ACT-53](#trace-gap-act-53) | Task deadline versus meeting time | Pending review | Pending review | Pending |
| <a id="gap-act-54"></a>[GAP-ACT-54](#trace-gap-act-54) | Completion feedback versus meeting notes | Change | Standard | Proposed |
| <a id="gap-act-55"></a>[GAP-ACT-55](#trace-gap-act-55) | Preserve tasks after meeting deletion | Pending review | Pending review | Pending |
| <a id="gap-act-56"></a>[GAP-ACT-56](#trace-gap-act-56) | Separate task and meeting deletion | Pending review | Pending review | Pending |
| <a id="gap-act-57"></a>[GAP-ACT-57](#trace-gap-act-57) | Activity assignment notice | Pending review | Pending review | Pending |
| <a id="gap-act-58"></a>[GAP-ACT-58](#trace-gap-act-58) | Activity ownership does not imply following | Change | Standard | Proposed |
| <a id="gap-act-59"></a>[GAP-ACT-59](#trace-gap-act-59) | Completed and orphaned follow-up | Pending review | Pending review | Pending |
| <a id="gap-act-60"></a>[GAP-ACT-60](#trace-gap-act-60) | Open task scheduling defaults | Pending review | Pending review | Pending |
| <a id="gap-act-61"></a>[GAP-ACT-61](#trace-gap-act-61) | Log completed work without open task | Change | Standard | Proposed |
| <a id="gap-act-62"></a>[GAP-ACT-62](#trace-gap-act-62) | Plan dates and launch history | Pending review | Pending review | Pending |
| <a id="gap-act-63"></a>[GAP-ACT-63](#trace-gap-act-63) | Record-level task urgency | Pending review | Pending review | Pending |
| <a id="gap-act-64"></a>[GAP-ACT-64](#trace-gap-act-64) | My deadlines before other work | Pending review | Pending review | Pending |
| <a id="gap-act-65"></a>[GAP-ACT-65](#trace-gap-act-65) | Selected-record follower preview | Pending review | Pending review | Pending |
| <a id="gap-act-67"></a>[GAP-ACT-67](#trace-gap-act-67) | Selected-record bulk email | Pending review | Pending review | Pending |
| <a id="gap-act-68"></a>[GAP-ACT-68](#trace-gap-act-68) | Lost-row email shortcut | Change | Standard | Proposed |
| <a id="gap-act-69"></a>[GAP-ACT-69](#trace-gap-act-69) | Email marketing consent removal | Pending review | Pending review | Pending |
| <a id="gap-act-70"></a>[GAP-ACT-70](#trace-gap-act-70) | Text marketing consent removal | Pending review | Pending review | Pending |
| <a id="gap-act-71"></a>[GAP-ACT-71](#trace-gap-act-71) | No automatic CRM digest enrollment | Change | Standard | Proposed |
| <a id="gap-act-72"></a>[GAP-ACT-72](#trace-gap-act-72) | Subscribe without granting report access | Change | Configure | Proposed |
| <a id="gap-act-73"></a>[GAP-ACT-73](#trace-gap-act-73) | Stop an in-app report subscription | Change | Standard | Proposed |
| <a id="gap-act-74"></a>[GAP-ACT-74](#trace-gap-act-74) | Scheduled report cadence and audience | Change | Configure | Proposed |
| <a id="gap-act-75"></a>[GAP-ACT-75](#trace-gap-act-75) | Retire CRM-backed visitor texting | Retire | Standard | Proposed |
| <a id="gap-act-76"></a>[GAP-ACT-76](#trace-gap-act-76) | Retire the CRM-based email winner input | Change | Pending review | Pending |
| <a id="gap-act-77"></a>[GAP-ACT-77](#trace-gap-act-77) | Authorized bulk follower additions | Pending review | Pending review | Pending |
| <a id="gap-act-78"></a>[GAP-ACT-78](#trace-gap-act-78) | Scoped bulk follower removal | Pending review | Pending review | Pending |
| <a id="gap-act-79"></a>[GAP-ACT-79](#trace-gap-act-79) | Explicit follower invitation | Pending review | Pending review | Pending |
| <a id="gap-act-80"></a>[GAP-ACT-80](#trace-gap-act-80) | Retire the emailed digest opt-out link | Change | Standard | Proposed |
| <a id="gap-act-81"></a>[GAP-ACT-81](#trace-gap-act-81) | Attribution history after reference retirement | Change | Configure | Proposed |
| <a id="gap-act-82"></a>[GAP-ACT-82](#trace-gap-act-82) | Incoming-message automation triggers | Pending review | Pending review | Pending |
| <a id="gap-act-83"></a>[GAP-ACT-83](#trace-gap-act-83) | Sent-message automation triggers | Pending review | Pending review | Pending |
| <a id="gap-act-84"></a>[GAP-ACT-84](#trace-gap-act-84) | Confirmed internal-note action | Pending review | Pending review | Pending |
| <a id="gap-act-85"></a>[GAP-ACT-85](#trace-gap-act-85) | Confirmed template thread action | Pending review | Pending review | Pending |
| <a id="gap-act-86"></a>[GAP-ACT-86](#trace-gap-act-86) | Confirmed plan or single-task action | Pending review | Pending review | Pending |
| <a id="gap-act-87"></a>[GAP-ACT-87](#trace-gap-act-87) | Logged bulk CRM SMS | Retire | Pending review | Pending |
| <a id="gap-act-88"></a>[GAP-ACT-88](#trace-gap-act-88) | Retire CRM-based visitor SMS admission | Retire | Configure | Proposed |
| <a id="gap-act-89"></a>[GAP-ACT-89](#trace-gap-act-89) | Sender admission at a mapped team inbox | Change | Custom | Proposed |
| <a id="gap-act-90"></a>[GAP-ACT-90](#trace-gap-act-90) | Audience for internal notes and ordinary replies | Pending review | Pending review | Pending |
| <a id="gap-act-95"></a>[GAP-ACT-95](#trace-gap-act-95) | Retire the CRM-based SMS winner input | Change | Pending review | Pending |
| <a id="gap-act-96"></a>[GAP-ACT-96](#trace-gap-act-96) | Transitional exact mailing attribution | Pending review | Pending review | Pending |
| <a id="gap-act-97"></a>[GAP-ACT-97](#trace-gap-act-97) | Temporary reference collection | Pending review | Pending review | Pending |
| <a id="gap-act-98"></a>[GAP-ACT-98](#trace-gap-act-98) | Retire the legacy reveal shortage notice | Retire | Pending review | Pending |

<a id="assessment-plat"></a>
#### Platform and uncataloged

Review choices beyond individual catalog rules, including successor authority, data disposition, cutover and regulatory evidence.

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-plat-01"></a>[GAP-PLAT-01](#trace-gap-plat-01) | Successor calendar capture and legacy connector exit | Pending review | Pending review | Pending |
| <a id="gap-plat-02"></a>[GAP-PLAT-02](#trace-gap-plat-02) | Outgoing automation webhooks | Pending review | Pending review | Pending |
| <a id="gap-plat-03"></a>[GAP-PLAT-03](#trace-gap-plat-03) | CRM mailbox capture | Pending review | Pending review | Pending |
| <a id="gap-plat-04"></a>[GAP-PLAT-04](#trace-gap-plat-04) | Org topology | Pending review | Pending review | Pending |
| <a id="gap-plat-05"></a>[GAP-PLAT-05](#trace-gap-plat-05) | Edition and capacity | Pending review | Pending review | Pending |
| <a id="gap-plat-06"></a>[GAP-PLAT-06](#trace-gap-plat-06) | Field audit and retention | Pending review | Pending review | Pending |
| <a id="gap-plat-07"></a>[GAP-PLAT-07](#trace-gap-plat-07) | Final exchange transport and capacity | Pending review | Pending review | Pending |
| <a id="gap-plat-08"></a>[GAP-PLAT-08](#trace-gap-plat-08) | Temporary reference polling and mapping reconciliation | Pending review | Pending review | Pending |
| <a id="gap-plat-09"></a>[GAP-PLAT-09](#trace-gap-plat-09) | Temporary quotation principal and actor scope | Pending review | Pending review | Pending |
| <a id="gap-plat-10"></a>[GAP-PLAT-10](#trace-gap-plat-10) | Temporary draft status and lost-result recovery | Pending review | Pending review | Pending |
| <a id="gap-plat-11"></a>[GAP-PLAT-11](#trace-gap-plat-11) | Full Odoo estate inventory and fit | Pending review | Pending review | Pending |
| <a id="gap-plat-12"></a>[GAP-PLAT-12](#trace-gap-plat-12) | Conversion onto an existing opportunity | Change | Pending review | Pending |
| <a id="gap-plat-13"></a>[GAP-PLAT-13](#trace-gap-plat-13) | Owner when converting a queued lead | Change | Configure | Proposed |
| <a id="gap-plat-14"></a>[GAP-PLAT-14](#trace-gap-plat-14) | Conversion history access | Pending review | Pending review | Pending |
| <a id="gap-plat-15"></a>[GAP-PLAT-15](#trace-gap-plat-15) | Temporary collector grants and revocation | Pending review | Pending review | Pending |
| <a id="gap-plat-16"></a>[GAP-PLAT-16](#trace-gap-plat-16) | Quotation, order, product and pricing authority | Pending review | Pending review | Pending |
| <a id="gap-plat-17"></a>[GAP-PLAT-17](#trace-gap-plat-17) | Independent business expected amount | Pending review | Pending review | Pending |
| <a id="gap-plat-18"></a>[GAP-PLAT-18](#trace-gap-plat-18) | Initial Order billing release after confirmation; [billing key is separate](#gap-plat-103) | Pending review | Pending review | Pending |
| <a id="gap-plat-19"></a>[GAP-PLAT-19](#trace-gap-plat-19) | Project delivery system adoption and exit | Pending review | Pending review | Pending |
| <a id="gap-plat-20"></a>[GAP-PLAT-20](#trace-gap-plat-20) | Salesforce Order release and fulfilment status | Pending review | Pending review | Pending |
| <a id="gap-plat-21"></a>[GAP-PLAT-21](#trace-gap-plat-21) | Procurement and open commitments | Pending review | Pending review | Pending |
| <a id="gap-plat-22"></a>[GAP-PLAT-22](#trace-gap-plat-22) | Optional storefront Order publication; paid checkout release by commerce only, with [separate original settlement proof](#gap-plat-117) | Pending review | Pending review | Pending |
| <a id="gap-plat-23"></a>[GAP-PLAT-23](#trace-gap-plat-23) | Loyalty, coupons and discount obligations | Pending review | Pending review | Pending |
| <a id="gap-plat-24"></a>[GAP-PLAT-24](#trace-gap-plat-24) | Website routes, submissions and intake files | Pending review | Pending review | Pending |
| <a id="gap-plat-25"></a>[GAP-PLAT-25](#trace-gap-plat-25) | Known visitor attribution | Pending review | Pending review | Pending |
| <a id="gap-plat-26"></a>[GAP-PLAT-26](#trace-gap-plat-26) | Replacement chat intake | Pending review | Pending review | Pending |
| <a id="gap-plat-27"></a>[GAP-PLAT-27](#trace-gap-plat-27) | Optional registration intake and updates | Pending review | Pending review | Pending |
| <a id="gap-plat-28"></a>[GAP-PLAT-28](#trace-gap-plat-28) | Optional eligible survey response intake | Pending review | Pending review | Pending |
| <a id="gap-plat-29"></a>[GAP-PLAT-29](#trace-gap-plat-29) | Email audience, suppression and attribution | Pending review | Pending review | Pending |
| <a id="gap-plat-30"></a>[GAP-PLAT-30](#trace-gap-plat-30) | SMS audience, suppression and delivery | Pending review | Pending review | Pending |
| <a id="gap-plat-31"></a>[GAP-PLAT-31](#trace-gap-plat-31) | Sales company, seller, team and currency-code authority | Pending review | Pending review | Pending |
| <a id="gap-plat-32"></a>[GAP-PLAT-32](#trace-gap-plat-32) | Effective currency rate authority and projection | Pending review | Pending review | Pending |
| <a id="gap-plat-33"></a>[GAP-PLAT-33](#trace-gap-plat-33) | Sales tag and campaign attribution authority | Pending review | Pending review | Pending |
| <a id="gap-plat-34"></a>[GAP-PLAT-34](#trace-gap-plat-34) | Scoped partner portal adoption or retirement | Pending review | Pending review | Pending |
| <a id="gap-plat-35"></a>[GAP-PLAT-35](#trace-gap-plat-35) | Public directory disposition | Pending review | Pending review | Pending |
| <a id="gap-plat-36"></a>[GAP-PLAT-36](#trace-gap-plat-36) | Messaging and discussion service | Pending review | Pending review | Pending |
| <a id="gap-plat-37"></a>[GAP-PLAT-37](#trace-gap-plat-37) | Shared mail gateway and alias continuity | Pending review | Pending review | Pending |
| <a id="gap-plat-38"></a>[GAP-PLAT-38](#trace-gap-plat-38) | Legacy identity, session and signed-link closure | Pending review | Pending review | Pending |
| <a id="gap-plat-39"></a>[GAP-PLAT-39](#trace-gap-plat-39) | Jobs, actions and webhook exit | Pending review | Pending review | Pending |
| <a id="gap-plat-40"></a>[GAP-PLAT-40](#trace-gap-plat-40) | Recycle and retention enforcement | Pending review | Pending review | Pending |
| <a id="gap-plat-41"></a>[GAP-PLAT-41](#trace-gap-plat-41) | Documents, files and independent retrieval | Pending review | Pending review | Pending |
| <a id="gap-plat-42"></a>[GAP-PLAT-42](#trace-gap-plat-42) | Reporting and scheduled exports | Pending review | Pending review | Pending |
| <a id="gap-plat-43"></a>[GAP-PLAT-43](#trace-gap-plat-43) | Independent reveal provider and required traffic | Pending review | Pending review | Pending |
| <a id="gap-plat-44"></a>[GAP-PLAT-44](#trace-gap-plat-44) | Hosting, licence and support exit | Pending review | Pending review | Pending |
| <a id="gap-plat-45"></a>[GAP-PLAT-45](#trace-gap-plat-45) | Per-copy data disposition and independent archive | Pending review | Pending review | Pending |
| <a id="gap-plat-46"></a>[GAP-PLAT-46](#trace-gap-plat-46) | Manufacturing work and parts | Pending review | Pending review | Pending |
| <a id="gap-plat-47"></a>[GAP-PLAT-47](#trace-gap-plat-47) | Retail tills and tenders | Pending review | Pending review | Pending |
| <a id="gap-plat-48"></a>[GAP-PLAT-48](#trace-gap-plat-48) | Employee master disposition | Pending review | Pending review | Pending |
| <a id="gap-plat-49"></a>[GAP-PLAT-49](#trace-gap-plat-49) | Expenses and reimbursement | Pending review | Pending review | Pending |
| <a id="gap-plat-50"></a>[GAP-PLAT-50](#trace-gap-plat-50) | Recruiting records and pipeline | Pending review | Pending review | Pending |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-plat-51"></a>[GAP-PLAT-51](#trace-gap-plat-51) | Fleet assets and obligations | Pending review | Pending review | Pending |
| <a id="gap-plat-52"></a>[GAP-PLAT-52](#trace-gap-plat-52) | Marketing cards and public sharing | Pending review | Pending review | Pending |
| <a id="gap-plat-53"></a>[GAP-PLAT-53](#trace-gap-plat-53) | Personal task tracking disposition | Pending review | Pending review | Pending |
| <a id="gap-plat-54"></a>[GAP-PLAT-54](#trace-gap-plat-54) | Learning and completions disposition | Pending review | Pending review | Pending |
| <a id="gap-plat-55"></a>[GAP-PLAT-55](#trace-gap-plat-55) | Estate inventory and late discoveries | Pending review | Pending review | Pending |
| <a id="gap-plat-56"></a>[GAP-PLAT-56](#trace-gap-plat-56) | Seller invoice, credit and payment status | Pending review | Pending review | Pending |
| <a id="gap-plat-57"></a>[GAP-PLAT-57](#trace-gap-plat-57) | Direct cutover or bounded coexistence | Pending review | Pending review | Pending |
| <a id="gap-plat-58"></a>[GAP-PLAT-58](#trace-gap-plat-58) | Final commercial access | Pending review | Pending review | Pending |
| <a id="gap-plat-59"></a>[GAP-PLAT-59](#trace-gap-plat-59) | Optional chat access contract readiness | Pending review | Pending review | Pending |
| <a id="gap-plat-60"></a>[GAP-PLAT-60](#trace-gap-plat-60) | Exit verification for temporary endpoints and scheduled work | Pending review | Pending review | Pending |
| <a id="gap-plat-61"></a>[GAP-PLAT-61](#trace-gap-plat-61) | Financial history, holds and reconciliation sign-off | Pending review | Pending review | Pending |
| <a id="gap-plat-62"></a>[GAP-PLAT-62](#trace-gap-plat-62) | Repair work and warranty records | Pending review | Pending review | Pending |
| <a id="gap-plat-63"></a>[GAP-PLAT-63](#trace-gap-plat-63) | Restaurant tables and open checks | Pending review | Pending review | Pending |
| <a id="gap-plat-64"></a>[GAP-PLAT-64](#trace-gap-plat-64) | Attendance time and balances | Pending review | Pending review | Pending |
| <a id="gap-plat-65"></a>[GAP-PLAT-65](#trace-gap-plat-65) | Leave balances and requests | Pending review | Pending review | Pending |
| <a id="gap-plat-66"></a>[GAP-PLAT-66](#trace-gap-plat-66) | Skills and qualifications | Pending review | Pending review | Pending |
| <a id="gap-plat-67"></a>[GAP-PLAT-67](#trace-gap-plat-67) | Public vacancy routes | Pending review | Pending review | Pending |
| <a id="gap-plat-68"></a>[GAP-PLAT-68](#trace-gap-plat-68) | Equipment maintenance and commitments | Pending review | Pending review | Pending |
| <a id="gap-plat-69"></a>[GAP-PLAT-69](#trace-gap-plat-69) | Meal orders and commitments | Pending review | Pending review | Pending |
| <a id="gap-plat-70"></a>[GAP-PLAT-70](#trace-gap-plat-70) | Finance ledger adoption and exit | Pending review | Pending review | Pending |
| <a id="gap-plat-71"></a>[GAP-PLAT-71](#trace-gap-plat-71) | Fulfilment domain adoption and shipment exit | Pending review | Pending review | Pending |
| <a id="gap-plat-72"></a>[GAP-PLAT-72](#trace-gap-plat-72) | Storefront, checkout and tender exit | Pending review | Pending review | Pending |
| <a id="gap-plat-73"></a>[GAP-PLAT-73](#trace-gap-plat-73) | Events platform and source booking continuity | Pending review | Pending review | Pending |
| <a id="gap-plat-74"></a>[GAP-PLAT-74](#trace-gap-plat-74) | Survey system and retained responses | Pending review | Pending review | Pending |
| <a id="gap-plat-75"></a>[GAP-PLAT-75](#trace-gap-plat-75) | Optional Recall team reply routing | Pending review | Pending review | Pending |
| <a id="gap-plat-77"></a>[GAP-PLAT-77](#trace-gap-plat-77) | Events source staff and attendee access | Pending review | Pending review | Pending |
| <a id="gap-plat-78"></a>[GAP-PLAT-78](#trace-gap-plat-78) | Survey source questionnaires and response access | Pending review | Pending review | Pending |
| <a id="gap-plat-79"></a>[GAP-PLAT-79](#trace-gap-plat-79) | Ongoing data rights across systems and restores | Pending review | Pending review | Pending |
| <a id="gap-plat-100"></a>[GAP-PLAT-100](#trace-gap-plat-100) | Temporary quotation extension and durable replay | Pending review | Pending review | Pending |
| <a id="gap-plat-101"></a>[GAP-PLAT-101](#trace-gap-plat-101) | Scoped final read identities | Pending review | Pending review | Pending |
| <a id="gap-plat-102"></a>[GAP-PLAT-102](#trace-gap-plat-102) | Controlled manual Finance result | Pending review | Pending review | Pending |
| <a id="gap-plat-103"></a>[GAP-PLAT-103](#trace-gap-plat-103) | Finance billing-key setup and repair | Pending review | Pending review | Pending |
| <a id="gap-plat-104"></a>[GAP-PLAT-104](#trace-gap-plat-104) | Committed billing amendment and cancellation with terminal Finance proof | Pending review | Pending review | Pending |
| <a id="gap-plat-105"></a>[GAP-PLAT-105](#trace-gap-plat-105) | Order–Project link | Pending review | Pending review | Pending |
| <a id="gap-plat-106"></a>[GAP-PLAT-106](#trace-gap-plat-106) | Revisioned project status | Pending review | Pending review | Pending |
| <a id="gap-plat-107"></a>[GAP-PLAT-107](#trace-gap-plat-107) | Approved rebill intake | Pending review | Pending review | Pending |
| <a id="gap-plat-108"></a>[GAP-PLAT-108](#trace-gap-plat-108) | Pre-order stock verification | Pending review | Pending review | Pending |
| <a id="gap-plat-109"></a>[GAP-PLAT-109](#trace-gap-plat-109) | Pre-order carrier-price verification | Pending review | Pending review | Pending |
| <a id="gap-plat-110"></a>[GAP-PLAT-110](#trace-gap-plat-110) | Optional seller loyalty redemption | Pending review | Pending review | Pending |
| <a id="gap-plat-111"></a>[GAP-PLAT-111](#trace-gap-plat-111) | Controlled Finance source for the [Order gross report](#gap-quote-34) | Pending review | Pending review | Pending |
| <a id="gap-plat-112"></a>[GAP-PLAT-112](#trace-gap-plat-112) | Order-triggered project and task generation | Pending review | Pending review | Pending |
| <a id="gap-plat-113"></a>[GAP-PLAT-113](#trace-gap-plat-113) | Customer invoice access | Pending review | Pending review | Pending |
| <a id="gap-plat-114"></a>[GAP-PLAT-114](#trace-gap-plat-114) | Online invoice payment and [callback exit](target-integration-architecture.md#legacy-invoice-callbacks-exit) | Pending review | Pending review | Pending |
| <a id="gap-plat-115"></a>[GAP-PLAT-115](#trace-gap-plat-115) | Outsourced-service Order-to-purchase handoff | Pending review | Pending review | Pending |
| <a id="gap-plat-116"></a>[GAP-PLAT-116](#trace-gap-plat-116) | Delivered-quantity invoice control | Pending review | Pending review | Pending |
| <a id="gap-plat-117"></a>[GAP-PLAT-117](#trace-gap-plat-117) | Original storefront settlement projection or manual proof | Pending review | Pending review | Pending |
| <a id="gap-plat-118"></a>[GAP-PLAT-118](#trace-gap-plat-118) | Settled storefront booking provisioning | Pending review | Pending review | Pending |
| <a id="gap-plat-120"></a>[GAP-PLAT-120](#trace-gap-plat-120) | Seller quote customer signature ([exit](target-integration-architecture.md#legacy-quote-signature-exit)) | Pending review | Pending review | Pending |
| <a id="gap-plat-121"></a>[GAP-PLAT-121](#trace-gap-plat-121) | Seller quote prepayment ([exit](target-integration-architecture.md#legacy-quote-prepayment-exit)) | Pending review | Pending review | Pending |
| <a id="gap-plat-122"></a>[GAP-PLAT-122](#trace-gap-plat-122) | Quote-time fiscal policy by entity and type | Pending review | Pending review | Pending |

Part 3

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-plat-127"></a>[GAP-PLAT-127](#trace-gap-plat-127) | Settled storefront buyer or registration correction exchange | Pending review | Pending review | Pending |
| <a id="gap-plat-128"></a>[GAP-PLAT-128](#trace-gap-plat-128) | Seller quotation [issued links, views and actions](target-integration-architecture.md#legacy-quote-links-exit) | Pending review | Pending review | Pending |

### Direct fits

These proposals use standard Salesforce capabilities without changing the assessed outcome.

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-stage-02"></a>[GAP-STAGE-02](#trace-gap-stage-02) | Lead status rather than Opportunity stage | Keep | Standard | Proposed |
| <a id="gap-score-05"></a>[GAP-SCORE-05](#trace-gap-score-05) | Opportunity Probability bounds | Keep | Standard | Proposed |
| <a id="gap-dupe-04"></a>[GAP-DUPE-04](#trace-gap-dupe-04) | Minimum two Leads for merge | Keep | Standard | Proposed |
| <a id="gap-act-66"></a>[GAP-ACT-66](#trace-gap-act-66) | Single-record email composer | Keep | Standard | Proposed |

### Design and catalog trace

Select a gap ID in the assessment to open its design and catalog trace. Select the same ID in the trace to return to the assessment. Design and rule IDs link to their source documents. `See` points to the gap that owns the rule assignment.

<a id="trace-lead"></a>
#### Lead and opportunity creation trace

Compare catalog rules for entry defaults, channel intake, and imports with the corresponding workflow and contract proposals.

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-lead-001"></a>[GAP-LEAD-001](#gap-lead-001) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-001](current-state/business-rules-catalog.md#crm-br-001) |
| <a id="trace-gap-lead-002"></a>[GAP-LEAD-002](#gap-lead-002) | [HLD-01](high-level-design.md#hld-01); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-002](current-state/business-rules-catalog.md#crm-br-002); [CRM-BR-225](current-state/business-rules-catalog.md#crm-br-225) |
| <a id="trace-gap-lead-003"></a>[GAP-LEAD-003](#gap-lead-003) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-003](current-state/business-rules-catalog.md#crm-br-003); [CRM-BR-004](current-state/business-rules-catalog.md#crm-br-004); [CRM-BR-176](current-state/business-rules-catalog.md#crm-br-176) |
| <a id="trace-gap-lead-004"></a>[GAP-LEAD-004](#gap-lead-004) | [HLD-13](high-level-design.md#hld-13); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-191](current-state/business-rules-catalog.md#crm-br-191) |
| <a id="trace-gap-lead-005"></a>[GAP-LEAD-005](#gap-lead-005) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-005](current-state/business-rules-catalog.md#crm-br-005); [CRM-BR-201](current-state/business-rules-catalog.md#crm-br-201) |
| <a id="trace-gap-lead-006"></a>[GAP-LEAD-006](#gap-lead-006) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-006](current-state/business-rules-catalog.md#crm-br-006) |
| <a id="trace-gap-lead-007"></a>[GAP-LEAD-007](#gap-lead-007) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-007](current-state/business-rules-catalog.md#crm-br-007); [CRM-BR-196](current-state/business-rules-catalog.md#crm-br-196); [CRM-BR-200](current-state/business-rules-catalog.md#crm-br-200) |
| <a id="trace-gap-lead-008"></a>[GAP-LEAD-008](#gap-lead-008) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-008](current-state/business-rules-catalog.md#crm-br-008) |
| <a id="trace-gap-lead-009"></a>[GAP-LEAD-009](#gap-lead-009) | [INT-41](target-integration-architecture.md#int-41); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-009](current-state/business-rules-catalog.md#crm-br-009) |
| <a id="trace-gap-lead-010"></a>[GAP-LEAD-010](#gap-lead-010) | [HLD-01](high-level-design.md#hld-01); [INT-41](target-integration-architecture.md#int-41) | [CRM-BR-010](current-state/business-rules-catalog.md#crm-br-010) |
| <a id="trace-gap-lead-011"></a>[GAP-LEAD-011](#gap-lead-011) | [INT-41](target-integration-architecture.md#int-41); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-011](current-state/business-rules-catalog.md#crm-br-011) |
| <a id="trace-gap-lead-012"></a>[GAP-LEAD-012](#gap-lead-012) | [INT-43](target-integration-architecture.md#int-43); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-012](current-state/business-rules-catalog.md#crm-br-012) |
| <a id="trace-gap-lead-013"></a>[GAP-LEAD-013](#gap-lead-013) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-013](current-state/business-rules-catalog.md#crm-br-013) |
| <a id="trace-gap-lead-014"></a>[GAP-LEAD-014](#gap-lead-014) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-014](current-state/business-rules-catalog.md#crm-br-014) |
| <a id="trace-gap-lead-015"></a>[GAP-LEAD-015](#gap-lead-015) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-015](current-state/business-rules-catalog.md#crm-br-015) |
| <a id="trace-gap-lead-016"></a>[GAP-LEAD-016](#gap-lead-016) | [INT-03](target-integration-architecture.md#int-03); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-016](current-state/business-rules-catalog.md#crm-br-016) |
| <a id="trace-gap-lead-017"></a>[GAP-LEAD-017](#gap-lead-017) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-017](current-state/business-rules-catalog.md#crm-br-017) |
| <a id="trace-gap-lead-018"></a>[GAP-LEAD-018](#gap-lead-018) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-018](current-state/business-rules-catalog.md#crm-br-018) |
| <a id="trace-gap-lead-019"></a>[GAP-LEAD-019](#gap-lead-019) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-020](current-state/business-rules-catalog.md#crm-br-020) |
| <a id="trace-gap-lead-020"></a>[GAP-LEAD-020](#gap-lead-020) | [HLD-04](high-level-design.md#hld-04); [HLD-01](high-level-design.md#hld-01); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-021](current-state/business-rules-catalog.md#crm-br-021) |
| <a id="trace-gap-lead-021"></a>[GAP-LEAD-021](#gap-lead-021) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-022](current-state/business-rules-catalog.md#crm-br-022) |
| <a id="trace-gap-lead-022"></a>[GAP-LEAD-022](#gap-lead-022) | [ARC-03](target-state-architecture.md#arc-03); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-131](current-state/business-rules-catalog.md#crm-br-131) |
| <a id="trace-gap-lead-023"></a>[GAP-LEAD-023](#gap-lead-023) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-132](current-state/business-rules-catalog.md#crm-br-132) |
| <a id="trace-gap-lead-024"></a>[GAP-LEAD-024](#gap-lead-024) | [INT-43](target-integration-architecture.md#int-43); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-133](current-state/business-rules-catalog.md#crm-br-133) |
| <a id="trace-gap-lead-025"></a>[GAP-LEAD-025](#gap-lead-025) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-139](current-state/business-rules-catalog.md#crm-br-139) |
| <a id="trace-gap-lead-026"></a>[GAP-LEAD-026](#gap-lead-026) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-140](current-state/business-rules-catalog.md#crm-br-140); [CRM-BR-141](current-state/business-rules-catalog.md#crm-br-141) |
| <a id="trace-gap-lead-027"></a>[GAP-LEAD-027](#gap-lead-027) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | See [GAP-LEAD-026](#gap-lead-026) |
| <a id="trace-gap-lead-028"></a>[GAP-LEAD-028](#gap-lead-028) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-142](current-state/business-rules-catalog.md#crm-br-142) |
| <a id="trace-gap-lead-029"></a>[GAP-LEAD-029](#gap-lead-029) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-143](current-state/business-rules-catalog.md#crm-br-143) |
| <a id="trace-gap-lead-030"></a>[GAP-LEAD-030](#gap-lead-030) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-144](current-state/business-rules-catalog.md#crm-br-144) |
| <a id="trace-gap-lead-031"></a>[GAP-LEAD-031](#gap-lead-031) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-145](current-state/business-rules-catalog.md#crm-br-145) |
| <a id="trace-gap-lead-032"></a>[GAP-LEAD-032](#gap-lead-032) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-146](current-state/business-rules-catalog.md#crm-br-146) |
| <a id="trace-gap-lead-033"></a>[GAP-LEAD-033](#gap-lead-033) | [INT-60](target-integration-architecture.md#int-60); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-147](current-state/business-rules-catalog.md#crm-br-147) |
| <a id="trace-gap-lead-034"></a>[GAP-LEAD-034](#gap-lead-034) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-148](current-state/business-rules-catalog.md#crm-br-148) |
| <a id="trace-gap-lead-035"></a>[GAP-LEAD-035](#gap-lead-035) | [INT-01](target-integration-architecture.md#int-01); [INT-44](target-integration-architecture.md#int-44); [INT-45](target-integration-architecture.md#int-45) | [CRM-BR-151](current-state/business-rules-catalog.md#crm-br-151) |
| <a id="trace-gap-lead-036"></a>[GAP-LEAD-036](#gap-lead-036) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-152](current-state/business-rules-catalog.md#crm-br-152) |
| <a id="trace-gap-lead-037"></a>[GAP-LEAD-037](#gap-lead-037) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-153](current-state/business-rules-catalog.md#crm-br-153) |
| <a id="trace-gap-lead-038"></a>[GAP-LEAD-038](#gap-lead-038) | [HLD-01](high-level-design.md#hld-01); [INT-41](target-integration-architecture.md#int-41) | [CRM-BR-155](current-state/business-rules-catalog.md#crm-br-155) |
| <a id="trace-gap-lead-039"></a>[GAP-LEAD-039](#gap-lead-039) | [INT-41](target-integration-architecture.md#int-41); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-156](current-state/business-rules-catalog.md#crm-br-156) |
| <a id="trace-gap-lead-040"></a>[GAP-LEAD-040](#gap-lead-040) | [ARC-03](target-state-architecture.md#arc-03); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-157](current-state/business-rules-catalog.md#crm-br-157) |
| <a id="trace-gap-lead-041"></a>[GAP-LEAD-041](#gap-lead-041) | [ARC-03](target-state-architecture.md#arc-03); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-158](current-state/business-rules-catalog.md#crm-br-158) |
| <a id="trace-gap-lead-042"></a>[GAP-LEAD-042](#gap-lead-042) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-159](current-state/business-rules-catalog.md#crm-br-159) |
| <a id="trace-gap-lead-043"></a>[GAP-LEAD-043](#gap-lead-043) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-160](current-state/business-rules-catalog.md#crm-br-160) |
| <a id="trace-gap-lead-044"></a>[GAP-LEAD-044](#gap-lead-044) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-161](current-state/business-rules-catalog.md#crm-br-161) |
| <a id="trace-gap-lead-045"></a>[GAP-LEAD-045](#gap-lead-045) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-162](current-state/business-rules-catalog.md#crm-br-162) |
| <a id="trace-gap-lead-046"></a>[GAP-LEAD-046](#gap-lead-046) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-163](current-state/business-rules-catalog.md#crm-br-163) |
| <a id="trace-gap-lead-047"></a>[GAP-LEAD-047](#gap-lead-047) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-164](current-state/business-rules-catalog.md#crm-br-164) |
| <a id="trace-gap-lead-048"></a>[GAP-LEAD-048](#gap-lead-048) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-165](current-state/business-rules-catalog.md#crm-br-165) |
| <a id="trace-gap-lead-049"></a>[GAP-LEAD-049](#gap-lead-049) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-166](current-state/business-rules-catalog.md#crm-br-166) |
| <a id="trace-gap-lead-050"></a>[GAP-LEAD-050](#gap-lead-050) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-167](current-state/business-rules-catalog.md#crm-br-167) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-lead-051"></a>[GAP-LEAD-051](#gap-lead-051) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-168](current-state/business-rules-catalog.md#crm-br-168) |
| <a id="trace-gap-lead-052"></a>[GAP-LEAD-052](#gap-lead-052) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-169](current-state/business-rules-catalog.md#crm-br-169) |
| <a id="trace-gap-lead-053"></a>[GAP-LEAD-053](#gap-lead-053) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-170](current-state/business-rules-catalog.md#crm-br-170) |
| <a id="trace-gap-lead-054"></a>[GAP-LEAD-054](#gap-lead-054) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-171](current-state/business-rules-catalog.md#crm-br-171) |
| <a id="trace-gap-lead-055"></a>[GAP-LEAD-055](#gap-lead-055) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-172](current-state/business-rules-catalog.md#crm-br-172) |
| <a id="trace-gap-lead-056"></a>[GAP-LEAD-056](#gap-lead-056) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-173](current-state/business-rules-catalog.md#crm-br-173) |
| <a id="trace-gap-lead-057"></a>[GAP-LEAD-057](#gap-lead-057) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-174](current-state/business-rules-catalog.md#crm-br-174) |
| <a id="trace-gap-lead-058"></a>[GAP-LEAD-058](#gap-lead-058) | [INT-47](target-integration-architecture.md#int-47); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-175](current-state/business-rules-catalog.md#crm-br-175) |
| <a id="trace-gap-lead-059"></a>[GAP-LEAD-059](#gap-lead-059) | [HLD-02](high-level-design.md#hld-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-177](current-state/business-rules-catalog.md#crm-br-177) |
| <a id="trace-gap-lead-060"></a>[GAP-LEAD-060](#gap-lead-060) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-178](current-state/business-rules-catalog.md#crm-br-178) |
| <a id="trace-gap-lead-061"></a>[GAP-LEAD-061](#gap-lead-061) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-179](current-state/business-rules-catalog.md#crm-br-179) |
| <a id="trace-gap-lead-062"></a>[GAP-LEAD-062](#gap-lead-062) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-180](current-state/business-rules-catalog.md#crm-br-180) |
| <a id="trace-gap-lead-063"></a>[GAP-LEAD-063](#gap-lead-063) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-181](current-state/business-rules-catalog.md#crm-br-181) |
| <a id="trace-gap-lead-064"></a>[GAP-LEAD-064](#gap-lead-064) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-182](current-state/business-rules-catalog.md#crm-br-182) |
| <a id="trace-gap-lead-065"></a>[GAP-LEAD-065](#gap-lead-065) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-183](current-state/business-rules-catalog.md#crm-br-183) |
| <a id="trace-gap-lead-066"></a>[GAP-LEAD-066](#gap-lead-066) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-184](current-state/business-rules-catalog.md#crm-br-184) |
| <a id="trace-gap-lead-067"></a>[GAP-LEAD-067](#gap-lead-067) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-185](current-state/business-rules-catalog.md#crm-br-185) |
| <a id="trace-gap-lead-068"></a>[GAP-LEAD-068](#gap-lead-068) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-186](current-state/business-rules-catalog.md#crm-br-186) |
| <a id="trace-gap-lead-069"></a>[GAP-LEAD-069](#gap-lead-069) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-187](current-state/business-rules-catalog.md#crm-br-187) |
| <a id="trace-gap-lead-070"></a>[GAP-LEAD-070](#gap-lead-070) | [HLD-12](high-level-design.md#hld-12); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-188](current-state/business-rules-catalog.md#crm-br-188) |
| <a id="trace-gap-lead-071"></a>[GAP-LEAD-071](#gap-lead-071) | [HLD-12](high-level-design.md#hld-12); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-189](current-state/business-rules-catalog.md#crm-br-189) |
| <a id="trace-gap-lead-072"></a>[GAP-LEAD-072](#gap-lead-072) | [HLD-01](high-level-design.md#hld-01); [HLD-07](high-level-design.md#hld-07); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-190](current-state/business-rules-catalog.md#crm-br-190) |
| <a id="trace-gap-lead-073"></a>[GAP-LEAD-073](#gap-lead-073) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-192](current-state/business-rules-catalog.md#crm-br-192) |
| <a id="trace-gap-lead-074"></a>[GAP-LEAD-074](#gap-lead-074) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-193](current-state/business-rules-catalog.md#crm-br-193) |
| <a id="trace-gap-lead-075"></a>[GAP-LEAD-075](#gap-lead-075) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-194](current-state/business-rules-catalog.md#crm-br-194) |
| <a id="trace-gap-lead-076"></a>[GAP-LEAD-076](#gap-lead-076) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-195](current-state/business-rules-catalog.md#crm-br-195) |
| <a id="trace-gap-lead-077"></a>[GAP-LEAD-077](#gap-lead-077) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-197](current-state/business-rules-catalog.md#crm-br-197) |
| <a id="trace-gap-lead-078"></a>[GAP-LEAD-078](#gap-lead-078) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-198](current-state/business-rules-catalog.md#crm-br-198) |
| <a id="trace-gap-lead-079"></a>[GAP-LEAD-079](#gap-lead-079) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-199](current-state/business-rules-catalog.md#crm-br-199) |
| <a id="trace-gap-lead-080"></a>[GAP-LEAD-080](#gap-lead-080) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-202](current-state/business-rules-catalog.md#crm-br-202) |
| <a id="trace-gap-lead-081"></a>[GAP-LEAD-081](#gap-lead-081) | [INT-14](target-integration-architecture.md#int-14); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-203](current-state/business-rules-catalog.md#crm-br-203) |
| <a id="trace-gap-lead-082"></a>[GAP-LEAD-082](#gap-lead-082) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-204](current-state/business-rules-catalog.md#crm-br-204) |
| <a id="trace-gap-lead-083"></a>[GAP-LEAD-083](#gap-lead-083) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-205](current-state/business-rules-catalog.md#crm-br-205) |
| <a id="trace-gap-lead-084"></a>[GAP-LEAD-084](#gap-lead-084) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-206](current-state/business-rules-catalog.md#crm-br-206) |
| <a id="trace-gap-lead-085"></a>[GAP-LEAD-085](#gap-lead-085) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-207](current-state/business-rules-catalog.md#crm-br-207) |
| <a id="trace-gap-lead-086"></a>[GAP-LEAD-086](#gap-lead-086) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-209](current-state/business-rules-catalog.md#crm-br-209) |
| <a id="trace-gap-lead-087"></a>[GAP-LEAD-087](#gap-lead-087) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-210](current-state/business-rules-catalog.md#crm-br-210) |
| <a id="trace-gap-lead-088"></a>[GAP-LEAD-088](#gap-lead-088) | [INT-13](target-integration-architecture.md#int-13); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-211](current-state/business-rules-catalog.md#crm-br-211) |
| <a id="trace-gap-lead-089"></a>[GAP-LEAD-089](#gap-lead-089) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-212](current-state/business-rules-catalog.md#crm-br-212) |
| <a id="trace-gap-lead-090"></a>[GAP-LEAD-090](#gap-lead-090) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-213](current-state/business-rules-catalog.md#crm-br-213) |
| <a id="trace-gap-lead-091"></a>[GAP-LEAD-091](#gap-lead-091) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-214](current-state/business-rules-catalog.md#crm-br-214) |
| <a id="trace-gap-lead-092"></a>[GAP-LEAD-092](#gap-lead-092) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-215](current-state/business-rules-catalog.md#crm-br-215) |
| <a id="trace-gap-lead-093"></a>[GAP-LEAD-093](#gap-lead-093) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-216](current-state/business-rules-catalog.md#crm-br-216) |
| <a id="trace-gap-lead-094"></a>[GAP-LEAD-094](#gap-lead-094) | [INT-03](target-integration-architecture.md#int-03); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-217](current-state/business-rules-catalog.md#crm-br-217) |
| <a id="trace-gap-lead-095"></a>[GAP-LEAD-095](#gap-lead-095) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-218](current-state/business-rules-catalog.md#crm-br-218) |
| <a id="trace-gap-lead-096"></a>[GAP-LEAD-096](#gap-lead-096) | [INT-45](target-integration-architecture.md#int-45); [INT-02](target-integration-architecture.md#int-02) | [CRM-BR-219](current-state/business-rules-catalog.md#crm-br-219) |
| <a id="trace-gap-lead-097"></a>[GAP-LEAD-097](#gap-lead-097) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-220](current-state/business-rules-catalog.md#crm-br-220) |
| <a id="trace-gap-lead-098"></a>[GAP-LEAD-098](#gap-lead-098) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-221](current-state/business-rules-catalog.md#crm-br-221) |
| <a id="trace-gap-lead-099"></a>[GAP-LEAD-099](#gap-lead-099) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-222](current-state/business-rules-catalog.md#crm-br-222) |
| <a id="trace-gap-lead-100"></a>[GAP-LEAD-100](#gap-lead-100) | [HLD-01](high-level-design.md#hld-01); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-223](current-state/business-rules-catalog.md#crm-br-223); [CRM-BR-224](current-state/business-rules-catalog.md#crm-br-224) |

Part 3

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-lead-101"></a>[GAP-LEAD-101](#gap-lead-101) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-226](current-state/business-rules-catalog.md#crm-br-226) |
| <a id="trace-gap-lead-102"></a>[GAP-LEAD-102](#gap-lead-102) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-227](current-state/business-rules-catalog.md#crm-br-227) |
| <a id="trace-gap-lead-103"></a>[GAP-LEAD-103](#gap-lead-103) | [HLD-13](high-level-design.md#hld-13); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-228](current-state/business-rules-catalog.md#crm-br-228) |
| <a id="trace-gap-lead-104"></a>[GAP-LEAD-104](#gap-lead-104) | [HLD-10](high-level-design.md#hld-10); [ARC-03](target-state-architecture.md#arc-03); [INT-10](target-integration-architecture.md#int-10) | [CRM-BR-737](current-state/business-rules-catalog.md#crm-br-737) |
| <a id="trace-gap-lead-105"></a>[GAP-LEAD-105](#gap-lead-105) | [INT-09](target-integration-architecture.md#int-09); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-738](current-state/business-rules-catalog.md#crm-br-738) |
| <a id="trace-gap-lead-106"></a>[GAP-LEAD-106](#gap-lead-106) | [INT-14](target-integration-architecture.md#int-14); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-208](current-state/business-rules-catalog.md#crm-br-208) |
| <a id="trace-gap-lead-120"></a>[GAP-LEAD-120](#gap-lead-120) | [INT-43](target-integration-architecture.md#int-43); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-134](current-state/business-rules-catalog.md#crm-br-134) |
| <a id="trace-gap-lead-121"></a>[GAP-LEAD-121](#gap-lead-121) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-135](current-state/business-rules-catalog.md#crm-br-135) |
| <a id="trace-gap-lead-122"></a>[GAP-LEAD-122](#gap-lead-122) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-136](current-state/business-rules-catalog.md#crm-br-136) |
| <a id="trace-gap-lead-123"></a>[GAP-LEAD-123](#gap-lead-123) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-137](current-state/business-rules-catalog.md#crm-br-137); [CRM-BR-138](current-state/business-rules-catalog.md#crm-br-138) |
| <a id="trace-gap-lead-124"></a>[GAP-LEAD-124](#gap-lead-124) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-149](current-state/business-rules-catalog.md#crm-br-149) |
| <a id="trace-gap-lead-125"></a>[GAP-LEAD-125](#gap-lead-125) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-150](current-state/business-rules-catalog.md#crm-br-150) |
| <a id="trace-gap-lead-126"></a>[GAP-LEAD-126](#gap-lead-126) | [INT-01](target-integration-architecture.md#int-01); [INT-44](target-integration-architecture.md#int-44); [INT-45](target-integration-architecture.md#int-45) | See [GAP-LEAD-008](#gap-lead-008) |
| <a id="trace-gap-lead-127"></a>[GAP-LEAD-127](#gap-lead-127) | [INT-41](target-integration-architecture.md#int-41); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-154](current-state/business-rules-catalog.md#crm-br-154) |
| <a id="trace-gap-lead-128"></a>[GAP-LEAD-128](#gap-lead-128) | [INT-13](target-integration-architecture.md#int-13); [HLD-01](high-level-design.md#hld-01) | See [GAP-LEAD-088](#gap-lead-088) |
| <a id="trace-gap-lead-129"></a>[GAP-LEAD-129](#gap-lead-129) | [INT-05](target-integration-architecture.md#int-05); [INT-41](target-integration-architecture.md#int-41) | See [GAP-LEAD-009](#gap-lead-009) |
| <a id="trace-gap-lead-130"></a>[GAP-LEAD-130](#gap-lead-130) | [INT-06](target-integration-architecture.md#int-06); [INT-42](target-integration-architecture.md#int-42) | See [GAP-LEAD-013](#gap-lead-013) |
| <a id="trace-gap-lead-131"></a>[GAP-LEAD-131](#gap-lead-131) | [INT-07](target-integration-architecture.md#int-07); [INT-43](target-integration-architecture.md#int-43) | See [GAP-LEAD-012](#gap-lead-012) |
| <a id="trace-gap-lead-132"></a>[GAP-LEAD-132](#gap-lead-132) | [INT-12](target-integration-architecture.md#int-12) | See [GAP-LEAD-104](#gap-lead-104) |
| <a id="trace-gap-lead-133"></a>[GAP-LEAD-133](#gap-lead-133) | [INT-28](target-integration-architecture.md#int-28); [INT-45](target-integration-architecture.md#int-45) | See [GAP-LEAD-096](#gap-lead-096) |
| <a id="trace-gap-lead-134"></a>[GAP-LEAD-134](#gap-lead-134) | [INT-30](target-integration-architecture.md#int-30); [INT-47](target-integration-architecture.md#int-47) | See [GAP-LEAD-018](#gap-lead-018) |
| <a id="trace-gap-lead-135"></a>[GAP-LEAD-135](#gap-lead-135) | [INT-05](target-integration-architecture.md#int-05); [INT-41](target-integration-architecture.md#int-41) | See [GAP-LEAD-011](#gap-lead-011) |
| <a id="trace-gap-lead-136"></a>[GAP-LEAD-136](#gap-lead-136) | [INT-05](target-integration-architecture.md#int-05); [INT-41](target-integration-architecture.md#int-41) | See [GAP-LEAD-127](#gap-lead-127) |
| <a id="trace-gap-lead-137"></a>[GAP-LEAD-137](#gap-lead-137) | [INT-06](target-integration-architecture.md#int-06); [INT-42](target-integration-architecture.md#int-42) | See [GAP-LEAD-015](#gap-lead-015) |
| <a id="trace-gap-lead-138"></a>[GAP-LEAD-138](#gap-lead-138) | [INT-06](target-integration-architecture.md#int-06); [INT-42](target-integration-architecture.md#int-42) | See [GAP-LEAD-015](#gap-lead-015) |
| <a id="trace-gap-lead-139"></a>[GAP-LEAD-139](#gap-lead-139) | [INT-06](target-integration-architecture.md#int-06); [INT-42](target-integration-architecture.md#int-42) | See [GAP-LEAD-014](#gap-lead-014) |
| <a id="trace-gap-lead-140"></a>[GAP-LEAD-140](#gap-lead-140) | [INT-06](target-integration-architecture.md#int-06); [INT-42](target-integration-architecture.md#int-42) | See [GAP-LEAD-025](#gap-lead-025) |
| <a id="trace-gap-lead-141"></a>[GAP-LEAD-141](#gap-lead-141) | [INT-06](target-integration-architecture.md#int-06); [INT-42](target-integration-architecture.md#int-42) | See [GAP-LEAD-029](#gap-lead-029) |
| <a id="trace-gap-lead-142"></a>[GAP-LEAD-142](#gap-lead-142) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01) | See [GAP-LEAD-033](#gap-lead-033) |

<a id="trace-stage"></a>
#### Stage transitions trace

Use the linked rules to check stage setup, time in stage, and partner changes against the proposed workflow and access checks.

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-stage-01"></a>[GAP-STAGE-01](#gap-stage-01) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-023](current-state/business-rules-catalog.md#crm-br-023) |
| <a id="trace-gap-stage-02"></a>[GAP-STAGE-02](#gap-stage-02) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-024](current-state/business-rules-catalog.md#crm-br-024) |
| <a id="trace-gap-stage-03"></a>[GAP-STAGE-03](#gap-stage-03) | [HLD-02](high-level-design.md#hld-02); [HLD-03](high-level-design.md#hld-03); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-025](current-state/business-rules-catalog.md#crm-br-025) |
| <a id="trace-gap-stage-04"></a>[GAP-STAGE-04](#gap-stage-04) | [HLD-02](high-level-design.md#hld-02); [HLD-12](high-level-design.md#hld-12); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-026](current-state/business-rules-catalog.md#crm-br-026) |
| <a id="trace-gap-stage-05"></a>[GAP-STAGE-05](#gap-stage-05) | [HLD-02](high-level-design.md#hld-02); [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-027](current-state/business-rules-catalog.md#crm-br-027) |
| <a id="trace-gap-stage-06"></a>[GAP-STAGE-06](#gap-stage-06) | [HLD-02](high-level-design.md#hld-02); [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-028](current-state/business-rules-catalog.md#crm-br-028) |
| <a id="trace-gap-stage-07"></a>[GAP-STAGE-07](#gap-stage-07) | [INT-10](target-integration-architecture.md#int-10); [HLD-02](high-level-design.md#hld-02); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-029](current-state/business-rules-catalog.md#crm-br-029) |
| <a id="trace-gap-stage-08"></a>[GAP-STAGE-08](#gap-stage-08) | [INT-10](target-integration-architecture.md#int-10); [HLD-02](high-level-design.md#hld-02); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-229](current-state/business-rules-catalog.md#crm-br-229) |
| <a id="trace-gap-stage-09"></a>[GAP-STAGE-09](#gap-stage-09) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-230](current-state/business-rules-catalog.md#crm-br-230) |
| <a id="trace-gap-stage-10"></a>[GAP-STAGE-10](#gap-stage-10) | [HLD-02](high-level-design.md#hld-02); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-231](current-state/business-rules-catalog.md#crm-br-231) |
| <a id="trace-gap-stage-11"></a>[GAP-STAGE-11](#gap-stage-11) | [HLD-02](high-level-design.md#hld-02); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-232](current-state/business-rules-catalog.md#crm-br-232) |
| <a id="trace-gap-stage-12"></a>[GAP-STAGE-12](#gap-stage-12) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-233](current-state/business-rules-catalog.md#crm-br-233) |
| <a id="trace-gap-stage-13"></a>[GAP-STAGE-13](#gap-stage-13) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-234](current-state/business-rules-catalog.md#crm-br-234) |
| <a id="trace-gap-stage-14"></a>[GAP-STAGE-14](#gap-stage-14) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-235](current-state/business-rules-catalog.md#crm-br-235) |
| <a id="trace-gap-stage-15"></a>[GAP-STAGE-15](#gap-stage-15) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-236](current-state/business-rules-catalog.md#crm-br-236) |
| <a id="trace-gap-stage-16"></a>[GAP-STAGE-16](#gap-stage-16) | [HLD-02](high-level-design.md#hld-02); [HLD-12](high-level-design.md#hld-12); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-237](current-state/business-rules-catalog.md#crm-br-237) |
| <a id="trace-gap-stage-17"></a>[GAP-STAGE-17](#gap-stage-17) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-238](current-state/business-rules-catalog.md#crm-br-238) |
| <a id="trace-gap-stage-18"></a>[GAP-STAGE-18](#gap-stage-18) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-239](current-state/business-rules-catalog.md#crm-br-239) |
| <a id="trace-gap-stage-19"></a>[GAP-STAGE-19](#gap-stage-19) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-240](current-state/business-rules-catalog.md#crm-br-240) |
| <a id="trace-gap-stage-20"></a>[GAP-STAGE-20](#gap-stage-20) | [INT-10](target-integration-architecture.md#int-10); [HLD-02](high-level-design.md#hld-02); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-241](current-state/business-rules-catalog.md#crm-br-241) |
| <a id="trace-gap-stage-21"></a>[GAP-STAGE-21](#gap-stage-21) | [HLD-13](high-level-design.md#hld-13); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-242](current-state/business-rules-catalog.md#crm-br-242) |
| <a id="trace-gap-stage-22"></a>[GAP-STAGE-22](#gap-stage-22) | [HLD-02](high-level-design.md#hld-02); [HLD-13](high-level-design.md#hld-13) | See [GAP-STAGE-01](#gap-stage-01) |

<a id="trace-outc"></a>
#### Won and lost outcomes trace

Follow the links from legacy closure and loss-reason rules to the proposed lifecycle, outcome reports, and handling of signed shortcuts.

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-outc-01"></a>[GAP-OUTC-01](#gap-outc-01) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-030](current-state/business-rules-catalog.md#crm-br-030) |
| <a id="trace-gap-outc-02"></a>[GAP-OUTC-02](#gap-outc-02) | [HLD-03](high-level-design.md#hld-03); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-031](current-state/business-rules-catalog.md#crm-br-031) |
| <a id="trace-gap-outc-03"></a>[GAP-OUTC-03](#gap-outc-03) | [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-032](current-state/business-rules-catalog.md#crm-br-032) |
| <a id="trace-gap-outc-04"></a>[GAP-OUTC-04](#gap-outc-04) | [HLD-03](high-level-design.md#hld-03); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-033](current-state/business-rules-catalog.md#crm-br-033) |
| <a id="trace-gap-outc-05"></a>[GAP-OUTC-05](#gap-outc-05) | [HLD-03](high-level-design.md#hld-03); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-035](current-state/business-rules-catalog.md#crm-br-035) |
| <a id="trace-gap-outc-06"></a>[GAP-OUTC-06](#gap-outc-06) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-036](current-state/business-rules-catalog.md#crm-br-036) |
| <a id="trace-gap-outc-07"></a>[GAP-OUTC-07](#gap-outc-07) | [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-037](current-state/business-rules-catalog.md#crm-br-037) |
| <a id="trace-gap-outc-08"></a>[GAP-OUTC-08](#gap-outc-08) | [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-038](current-state/business-rules-catalog.md#crm-br-038); [CRM-BR-251](current-state/business-rules-catalog.md#crm-br-251) |
| <a id="trace-gap-outc-09"></a>[GAP-OUTC-09](#gap-outc-09) | [INT-25](target-integration-architecture.md#int-25); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-039](current-state/business-rules-catalog.md#crm-br-039); [CRM-BR-040](current-state/business-rules-catalog.md#crm-br-040) |
| <a id="trace-gap-outc-10"></a>[GAP-OUTC-10](#gap-outc-10) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-041](current-state/business-rules-catalog.md#crm-br-041) |
| <a id="trace-gap-outc-11"></a>[GAP-OUTC-11](#gap-outc-11) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-243](current-state/business-rules-catalog.md#crm-br-243) |
| <a id="trace-gap-outc-12"></a>[GAP-OUTC-12](#gap-outc-12) | [HLD-12](high-level-design.md#hld-12); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-244](current-state/business-rules-catalog.md#crm-br-244) |
| <a id="trace-gap-outc-13"></a>[GAP-OUTC-13](#gap-outc-13) | [HLD-03](high-level-design.md#hld-03); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-245](current-state/business-rules-catalog.md#crm-br-245) |
| <a id="trace-gap-outc-14"></a>[GAP-OUTC-14](#gap-outc-14) | [HLD-03](high-level-design.md#hld-03); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-246](current-state/business-rules-catalog.md#crm-br-246); [CRM-BR-247](current-state/business-rules-catalog.md#crm-br-247) |
| <a id="trace-gap-outc-15"></a>[GAP-OUTC-15](#gap-outc-15) | [HLD-03](high-level-design.md#hld-03); [HLD-09](high-level-design.md#hld-09); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-248](current-state/business-rules-catalog.md#crm-br-248) |
| <a id="trace-gap-outc-16"></a>[GAP-OUTC-16](#gap-outc-16) | [HLD-12](high-level-design.md#hld-12); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-253](current-state/business-rules-catalog.md#crm-br-253); [CRM-BR-254](current-state/business-rules-catalog.md#crm-br-254) |
| <a id="trace-gap-outc-17"></a>[GAP-OUTC-17](#gap-outc-17) | [HLD-03](high-level-design.md#hld-03); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-255](current-state/business-rules-catalog.md#crm-br-255) |
| <a id="trace-gap-outc-18"></a>[GAP-OUTC-18](#gap-outc-18) | [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-034](current-state/business-rules-catalog.md#crm-br-034) |
| <a id="trace-gap-outc-19"></a>[GAP-OUTC-19](#gap-outc-19) | [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-250](current-state/business-rules-catalog.md#crm-br-250) |
| <a id="trace-gap-outc-20"></a>[GAP-OUTC-20](#gap-outc-20) | [HLD-03](high-level-design.md#hld-03); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-249](current-state/business-rules-catalog.md#crm-br-249) |
| <a id="trace-gap-outc-21"></a>[GAP-OUTC-21](#gap-outc-21) | [HLD-03](high-level-design.md#hld-03); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-252](current-state/business-rules-catalog.md#crm-br-252) |

<a id="trace-asgn"></a>
#### Assignment and reassignment trace

Trace team membership, automatic allocation, and partner assignment rules to the proposed routing and access design.

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-asgn-01"></a>[GAP-ASGN-01](#gap-asgn-01) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-042](current-state/business-rules-catalog.md#crm-br-042) |
| <a id="trace-gap-asgn-02"></a>[GAP-ASGN-02](#gap-asgn-02) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-043](current-state/business-rules-catalog.md#crm-br-043) |
| <a id="trace-gap-asgn-03"></a>[GAP-ASGN-03](#gap-asgn-03) | [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-044](current-state/business-rules-catalog.md#crm-br-044) |
| <a id="trace-gap-asgn-04"></a>[GAP-ASGN-04](#gap-asgn-04) | [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-045](current-state/business-rules-catalog.md#crm-br-045) |
| <a id="trace-gap-asgn-05"></a>[GAP-ASGN-05](#gap-asgn-05) | [HLD-04](high-level-design.md#hld-04); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-046](current-state/business-rules-catalog.md#crm-br-046) |
| <a id="trace-gap-asgn-06"></a>[GAP-ASGN-06](#gap-asgn-06) | [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-047](current-state/business-rules-catalog.md#crm-br-047); [CRM-BR-258](current-state/business-rules-catalog.md#crm-br-258) |
| <a id="trace-gap-asgn-07"></a>[GAP-ASGN-07](#gap-asgn-07) | [HLD-04](high-level-design.md#hld-04); [INT-02](target-integration-architecture.md#int-02); [INT-41](target-integration-architecture.md#int-41) | [CRM-BR-048](current-state/business-rules-catalog.md#crm-br-048) |
| <a id="trace-gap-asgn-08"></a>[GAP-ASGN-08](#gap-asgn-08) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049); [CRM-BR-282](current-state/business-rules-catalog.md#crm-br-282); [CRM-BR-284](current-state/business-rules-catalog.md#crm-br-284); [CRM-BR-285](current-state/business-rules-catalog.md#crm-br-285); [CRM-BR-286](current-state/business-rules-catalog.md#crm-br-286); [CRM-BR-287](current-state/business-rules-catalog.md#crm-br-287); [CRM-BR-288](current-state/business-rules-catalog.md#crm-br-288); [CRM-BR-289](current-state/business-rules-catalog.md#crm-br-289) |
| <a id="trace-gap-asgn-09"></a>[GAP-ASGN-09](#gap-asgn-09) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-052](current-state/business-rules-catalog.md#crm-br-052) |
| <a id="trace-gap-asgn-10"></a>[GAP-ASGN-10](#gap-asgn-10) | [HLD-04](high-level-design.md#hld-04); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-053](current-state/business-rules-catalog.md#crm-br-053) |
| <a id="trace-gap-asgn-11"></a>[GAP-ASGN-11](#gap-asgn-11) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-054](current-state/business-rules-catalog.md#crm-br-054) |
| <a id="trace-gap-asgn-12"></a>[GAP-ASGN-12](#gap-asgn-12) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-057](current-state/business-rules-catalog.md#crm-br-057) |
| <a id="trace-gap-asgn-13"></a>[GAP-ASGN-13](#gap-asgn-13) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-058](current-state/business-rules-catalog.md#crm-br-058) |
| <a id="trace-gap-asgn-14"></a>[GAP-ASGN-14](#gap-asgn-14) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-059](current-state/business-rules-catalog.md#crm-br-059) |
| <a id="trace-gap-asgn-15"></a>[GAP-ASGN-15](#gap-asgn-15) | [HLD-04](high-level-design.md#hld-04); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-256](current-state/business-rules-catalog.md#crm-br-256) |
| <a id="trace-gap-asgn-16"></a>[GAP-ASGN-16](#gap-asgn-16) | [HLD-04](high-level-design.md#hld-04); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-257](current-state/business-rules-catalog.md#crm-br-257) |
| <a id="trace-gap-asgn-18"></a>[GAP-ASGN-18](#gap-asgn-18) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-259](current-state/business-rules-catalog.md#crm-br-259) |
| <a id="trace-gap-asgn-19"></a>[GAP-ASGN-19](#gap-asgn-19) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-260](current-state/business-rules-catalog.md#crm-br-260) |
| <a id="trace-gap-asgn-20"></a>[GAP-ASGN-20](#gap-asgn-20) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-261](current-state/business-rules-catalog.md#crm-br-261) |
| <a id="trace-gap-asgn-21"></a>[GAP-ASGN-21](#gap-asgn-21) | [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-262](current-state/business-rules-catalog.md#crm-br-262) |
| <a id="trace-gap-asgn-22"></a>[GAP-ASGN-22](#gap-asgn-22) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-263](current-state/business-rules-catalog.md#crm-br-263) |
| <a id="trace-gap-asgn-23"></a>[GAP-ASGN-23](#gap-asgn-23) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-264](current-state/business-rules-catalog.md#crm-br-264) |
| <a id="trace-gap-asgn-24"></a>[GAP-ASGN-24](#gap-asgn-24) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-265](current-state/business-rules-catalog.md#crm-br-265) |
| <a id="trace-gap-asgn-25"></a>[GAP-ASGN-25](#gap-asgn-25) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-266](current-state/business-rules-catalog.md#crm-br-266) |
| <a id="trace-gap-asgn-26"></a>[GAP-ASGN-26](#gap-asgn-26) | [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-267](current-state/business-rules-catalog.md#crm-br-267) |
| <a id="trace-gap-asgn-27"></a>[GAP-ASGN-27](#gap-asgn-27) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-268](current-state/business-rules-catalog.md#crm-br-268) |
| <a id="trace-gap-asgn-28"></a>[GAP-ASGN-28](#gap-asgn-28) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-269](current-state/business-rules-catalog.md#crm-br-269) |
| <a id="trace-gap-asgn-29"></a>[GAP-ASGN-29](#gap-asgn-29) | [HLD-04](high-level-design.md#hld-04); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-270](current-state/business-rules-catalog.md#crm-br-270) |
| <a id="trace-gap-asgn-30"></a>[GAP-ASGN-30](#gap-asgn-30) | [HLD-04](high-level-design.md#hld-04); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-271](current-state/business-rules-catalog.md#crm-br-271) |
| <a id="trace-gap-asgn-31"></a>[GAP-ASGN-31](#gap-asgn-31) | [HLD-04](high-level-design.md#hld-04); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-272](current-state/business-rules-catalog.md#crm-br-272) |
| <a id="trace-gap-asgn-32"></a>[GAP-ASGN-32](#gap-asgn-32) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-273](current-state/business-rules-catalog.md#crm-br-273) |
| <a id="trace-gap-asgn-33"></a>[GAP-ASGN-33](#gap-asgn-33) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-274](current-state/business-rules-catalog.md#crm-br-274) |
| <a id="trace-gap-asgn-34"></a>[GAP-ASGN-34](#gap-asgn-34) | [HLD-04](high-level-design.md#hld-04); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-275](current-state/business-rules-catalog.md#crm-br-275) |
| <a id="trace-gap-asgn-35"></a>[GAP-ASGN-35](#gap-asgn-35) | [HLD-12](high-level-design.md#hld-12); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-277](current-state/business-rules-catalog.md#crm-br-277) |
| <a id="trace-gap-asgn-36"></a>[GAP-ASGN-36](#gap-asgn-36) | [HLD-04](high-level-design.md#hld-04); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-279](current-state/business-rules-catalog.md#crm-br-279) |
| <a id="trace-gap-asgn-37"></a>[GAP-ASGN-37](#gap-asgn-37) | [HLD-04](high-level-design.md#hld-04); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-280](current-state/business-rules-catalog.md#crm-br-280) |
| <a id="trace-gap-asgn-38"></a>[GAP-ASGN-38](#gap-asgn-38) | [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-281](current-state/business-rules-catalog.md#crm-br-281) |
| <a id="trace-gap-asgn-39"></a>[GAP-ASGN-39](#gap-asgn-39) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-292](current-state/business-rules-catalog.md#crm-br-292) |
| <a id="trace-gap-asgn-40"></a>[GAP-ASGN-40](#gap-asgn-40) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-296](current-state/business-rules-catalog.md#crm-br-296) |
| <a id="trace-gap-asgn-41"></a>[GAP-ASGN-41](#gap-asgn-41) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-297](current-state/business-rules-catalog.md#crm-br-297) |
| <a id="trace-gap-asgn-42"></a>[GAP-ASGN-42](#gap-asgn-42) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-298](current-state/business-rules-catalog.md#crm-br-298) |
| <a id="trace-gap-asgn-43"></a>[GAP-ASGN-43](#gap-asgn-43) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-299](current-state/business-rules-catalog.md#crm-br-299) |
| <a id="trace-gap-asgn-44"></a>[GAP-ASGN-44](#gap-asgn-44) | [HLD-04](high-level-design.md#hld-04); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-300](current-state/business-rules-catalog.md#crm-br-300) |
| <a id="trace-gap-asgn-45"></a>[GAP-ASGN-45](#gap-asgn-45) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-301](current-state/business-rules-catalog.md#crm-br-301) |
| <a id="trace-gap-asgn-46"></a>[GAP-ASGN-46](#gap-asgn-46) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-302](current-state/business-rules-catalog.md#crm-br-302) |
| <a id="trace-gap-asgn-47"></a>[GAP-ASGN-47](#gap-asgn-47) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-303](current-state/business-rules-catalog.md#crm-br-303) |
| <a id="trace-gap-asgn-48"></a>[GAP-ASGN-48](#gap-asgn-48) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-304](current-state/business-rules-catalog.md#crm-br-304) |
| <a id="trace-gap-asgn-49"></a>[GAP-ASGN-49](#gap-asgn-49) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-305](current-state/business-rules-catalog.md#crm-br-305) |
| <a id="trace-gap-asgn-50"></a>[GAP-ASGN-50](#gap-asgn-50) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-306](current-state/business-rules-catalog.md#crm-br-306) |
| <a id="trace-gap-asgn-51"></a>[GAP-ASGN-51](#gap-asgn-51) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-307](current-state/business-rules-catalog.md#crm-br-307) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-asgn-52"></a>[GAP-ASGN-52](#gap-asgn-52) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-308](current-state/business-rules-catalog.md#crm-br-308) |
| <a id="trace-gap-asgn-53"></a>[GAP-ASGN-53](#gap-asgn-53) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-310](current-state/business-rules-catalog.md#crm-br-310); [CRM-BR-311](current-state/business-rules-catalog.md#crm-br-311); [CRM-BR-312](current-state/business-rules-catalog.md#crm-br-312) |
| <a id="trace-gap-asgn-54"></a>[GAP-ASGN-54](#gap-asgn-54) | [INT-10](target-integration-architecture.md#int-10); [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-313](current-state/business-rules-catalog.md#crm-br-313) |
| <a id="trace-gap-asgn-55"></a>[GAP-ASGN-55](#gap-asgn-55) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01); [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-314](current-state/business-rules-catalog.md#crm-br-314) |
| <a id="trace-gap-asgn-56"></a>[GAP-ASGN-56](#gap-asgn-56) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-315](current-state/business-rules-catalog.md#crm-br-315) |
| <a id="trace-gap-asgn-57"></a>[GAP-ASGN-57](#gap-asgn-57) | [HLD-12](high-level-design.md#hld-12); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-317](current-state/business-rules-catalog.md#crm-br-317) |
| <a id="trace-gap-asgn-58"></a>[GAP-ASGN-58](#gap-asgn-58) | [HLD-04](high-level-design.md#hld-04); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-318](current-state/business-rules-catalog.md#crm-br-318) |
| <a id="trace-gap-asgn-59"></a>[GAP-ASGN-59](#gap-asgn-59) | [HLD-04](high-level-design.md#hld-04); [INT-01](target-integration-architecture.md#int-01) | [CRM-BR-739](current-state/business-rules-catalog.md#crm-br-739) |
| <a id="trace-gap-asgn-60"></a>[GAP-ASGN-60](#gap-asgn-60) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-050](current-state/business-rules-catalog.md#crm-br-050); [CRM-BR-283](current-state/business-rules-catalog.md#crm-br-283) |
| <a id="trace-gap-asgn-61"></a>[GAP-ASGN-61](#gap-asgn-61) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-051](current-state/business-rules-catalog.md#crm-br-051); [CRM-BR-290](current-state/business-rules-catalog.md#crm-br-290) |
| <a id="trace-gap-asgn-62"></a>[GAP-ASGN-62](#gap-asgn-62) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-291](current-state/business-rules-catalog.md#crm-br-291) |
| <a id="trace-gap-asgn-63"></a>[GAP-ASGN-63](#gap-asgn-63) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-055](current-state/business-rules-catalog.md#crm-br-055); [CRM-BR-056](current-state/business-rules-catalog.md#crm-br-056) |
| <a id="trace-gap-asgn-64"></a>[GAP-ASGN-64](#gap-asgn-64) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-293](current-state/business-rules-catalog.md#crm-br-293); [CRM-BR-294](current-state/business-rules-catalog.md#crm-br-294); [CRM-BR-295](current-state/business-rules-catalog.md#crm-br-295) |
| <a id="trace-gap-asgn-65"></a>[GAP-ASGN-65](#gap-asgn-65) | [HLD-12](high-level-design.md#hld-12); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-276](current-state/business-rules-catalog.md#crm-br-276) |
| <a id="trace-gap-asgn-66"></a>[GAP-ASGN-66](#gap-asgn-66) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-309](current-state/business-rules-catalog.md#crm-br-309) |
| <a id="trace-gap-asgn-67"></a>[GAP-ASGN-67](#gap-asgn-67) | [HLD-04](high-level-design.md#hld-04) | See [GAP-ASGN-08](#gap-asgn-08) |

<a id="trace-score"></a>
#### Scoring and probability trace

Check the legacy scoring inputs, probability rules, and recurring revenue calculations against the proposed scoring and reporting design.

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-score-01"></a>[GAP-SCORE-01](#gap-score-01) | [HLD-05](high-level-design.md#hld-05); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-061](current-state/business-rules-catalog.md#crm-br-061) |
| <a id="trace-gap-score-02"></a>[GAP-SCORE-02](#gap-score-02) | [HLD-05](high-level-design.md#hld-05); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-063](current-state/business-rules-catalog.md#crm-br-063); [CRM-BR-065](current-state/business-rules-catalog.md#crm-br-065) |
| <a id="trace-gap-score-03"></a>[GAP-SCORE-03](#gap-score-03) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-064](current-state/business-rules-catalog.md#crm-br-064) |
| <a id="trace-gap-score-04"></a>[GAP-SCORE-04](#gap-score-04) | [HLD-12](high-level-design.md#hld-12); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-067](current-state/business-rules-catalog.md#crm-br-067) |
| <a id="trace-gap-score-05"></a>[GAP-SCORE-05](#gap-score-05) | [HLD-05](high-level-design.md#hld-05); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-068](current-state/business-rules-catalog.md#crm-br-068) |
| <a id="trace-gap-score-06"></a>[GAP-SCORE-06](#gap-score-06) | [HLD-02](high-level-design.md#hld-02); [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-069](current-state/business-rules-catalog.md#crm-br-069) |
| <a id="trace-gap-score-07"></a>[GAP-SCORE-07](#gap-score-07) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-320](current-state/business-rules-catalog.md#crm-br-320) |
| <a id="trace-gap-score-08"></a>[GAP-SCORE-08](#gap-score-08) | [HLD-05](high-level-design.md#hld-05); [HLD-03](high-level-design.md#hld-03); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-329](current-state/business-rules-catalog.md#crm-br-329) |
| <a id="trace-gap-score-09"></a>[GAP-SCORE-09](#gap-score-09) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-331](current-state/business-rules-catalog.md#crm-br-331) |
| <a id="trace-gap-score-10"></a>[GAP-SCORE-10](#gap-score-10) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-332](current-state/business-rules-catalog.md#crm-br-332) |
| <a id="trace-gap-score-11"></a>[GAP-SCORE-11](#gap-score-11) | [HLD-05](high-level-design.md#hld-05); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-333](current-state/business-rules-catalog.md#crm-br-333) |
| <a id="trace-gap-score-12"></a>[GAP-SCORE-12](#gap-score-12) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-334](current-state/business-rules-catalog.md#crm-br-334) |
| <a id="trace-gap-score-13"></a>[GAP-SCORE-13](#gap-score-13) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-335](current-state/business-rules-catalog.md#crm-br-335) |
| <a id="trace-gap-score-14"></a>[GAP-SCORE-14](#gap-score-14) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-336](current-state/business-rules-catalog.md#crm-br-336) |
| <a id="trace-gap-score-15"></a>[GAP-SCORE-15](#gap-score-15) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-337](current-state/business-rules-catalog.md#crm-br-337) |
| <a id="trace-gap-score-16"></a>[GAP-SCORE-16](#gap-score-16) | [HLD-02](high-level-design.md#hld-02); [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-338](current-state/business-rules-catalog.md#crm-br-338) |
| <a id="trace-gap-score-17"></a>[GAP-SCORE-17](#gap-score-17) | [HLD-02](high-level-design.md#hld-02); [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-339](current-state/business-rules-catalog.md#crm-br-339) |
| <a id="trace-gap-score-18"></a>[GAP-SCORE-18](#gap-score-18) | [HLD-12](high-level-design.md#hld-12) | [CRM-BR-340](current-state/business-rules-catalog.md#crm-br-340) |
| <a id="trace-gap-score-19"></a>[GAP-SCORE-19](#gap-score-19) | [HLD-12](high-level-design.md#hld-12); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-343](current-state/business-rules-catalog.md#crm-br-343) |
| <a id="trace-gap-score-20"></a>[GAP-SCORE-20](#gap-score-20) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-062](current-state/business-rules-catalog.md#crm-br-062); [CRM-BR-330](current-state/business-rules-catalog.md#crm-br-330) |
| <a id="trace-gap-score-21"></a>[GAP-SCORE-21](#gap-score-21) | [HLD-05](high-level-design.md#hld-05); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-066](current-state/business-rules-catalog.md#crm-br-066) |
| <a id="trace-gap-score-22"></a>[GAP-SCORE-22](#gap-score-22) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-319](current-state/business-rules-catalog.md#crm-br-319); [CRM-BR-321](current-state/business-rules-catalog.md#crm-br-321) |
| <a id="trace-gap-score-23"></a>[GAP-SCORE-23](#gap-score-23) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-322](current-state/business-rules-catalog.md#crm-br-322) |
| <a id="trace-gap-score-24"></a>[GAP-SCORE-24](#gap-score-24) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-323](current-state/business-rules-catalog.md#crm-br-323) |
| <a id="trace-gap-score-25"></a>[GAP-SCORE-25](#gap-score-25) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-324](current-state/business-rules-catalog.md#crm-br-324) |
| <a id="trace-gap-score-26"></a>[GAP-SCORE-26](#gap-score-26) | [HLD-05](high-level-design.md#hld-05); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-325](current-state/business-rules-catalog.md#crm-br-325) |
| <a id="trace-gap-score-27"></a>[GAP-SCORE-27](#gap-score-27) | [HLD-05](high-level-design.md#hld-05); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-326](current-state/business-rules-catalog.md#crm-br-326) |
| <a id="trace-gap-score-28"></a>[GAP-SCORE-28](#gap-score-28) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-327](current-state/business-rules-catalog.md#crm-br-327) |
| <a id="trace-gap-score-29"></a>[GAP-SCORE-29](#gap-score-29) | [HLD-05](high-level-design.md#hld-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-328](current-state/business-rules-catalog.md#crm-br-328) |
| <a id="trace-gap-score-30"></a>[GAP-SCORE-30](#gap-score-30) | [HLD-12](high-level-design.md#hld-12); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-341](current-state/business-rules-catalog.md#crm-br-341) |
| <a id="trace-gap-score-31"></a>[GAP-SCORE-31](#gap-score-31) | [HLD-12](high-level-design.md#hld-12); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-342](current-state/business-rules-catalog.md#crm-br-342) |
| <a id="trace-gap-score-32"></a>[GAP-SCORE-32](#gap-score-32) | [HLD-12](high-level-design.md#hld-12) | [CRM-BR-344](current-state/business-rules-catalog.md#crm-br-344) |
| <a id="trace-gap-score-33"></a>[GAP-SCORE-33](#gap-score-33) | [HLD-12](high-level-design.md#hld-12) | [CRM-BR-345](current-state/business-rules-catalog.md#crm-br-345) |
| <a id="trace-gap-score-34"></a>[GAP-SCORE-34](#gap-score-34) | [HLD-12](high-level-design.md#hld-12) | [CRM-BR-346](current-state/business-rules-catalog.md#crm-br-346) |
| <a id="trace-gap-score-35"></a>[GAP-SCORE-35](#gap-score-35) | [HLD-12](high-level-design.md#hld-12); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-347](current-state/business-rules-catalog.md#crm-br-347) |
| <a id="trace-gap-score-36"></a>[GAP-SCORE-36](#gap-score-36) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-348](current-state/business-rules-catalog.md#crm-br-348) |
| <a id="trace-gap-score-37"></a>[GAP-SCORE-37](#gap-score-37) | [HLD-12](high-level-design.md#hld-12); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-349](current-state/business-rules-catalog.md#crm-br-349) |
| <a id="trace-gap-score-38"></a>[GAP-SCORE-38](#gap-score-38) | [HLD-12](high-level-design.md#hld-12) | [CRM-BR-350](current-state/business-rules-catalog.md#crm-br-350) |
| <a id="trace-gap-score-39"></a>[GAP-SCORE-39](#gap-score-39) | [HLD-12](high-level-design.md#hld-12) | [CRM-BR-351](current-state/business-rules-catalog.md#crm-br-351) |
| <a id="trace-gap-score-40"></a>[GAP-SCORE-40](#gap-score-40) | [HLD-12](high-level-design.md#hld-12) | [CRM-BR-352](current-state/business-rules-catalog.md#crm-br-352) |
| <a id="trace-gap-score-41"></a>[GAP-SCORE-41](#gap-score-41) | [HLD-12](high-level-design.md#hld-12) | [CRM-BR-353](current-state/business-rules-catalog.md#crm-br-353) |
| <a id="trace-gap-score-42"></a>[GAP-SCORE-42](#gap-score-42) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-354](current-state/business-rules-catalog.md#crm-br-354) |
| <a id="trace-gap-score-43"></a>[GAP-SCORE-43](#gap-score-43) | [HLD-12](high-level-design.md#hld-12) | See [GAP-SCORE-40](#gap-score-40) |
| <a id="trace-gap-score-44"></a>[GAP-SCORE-44](#gap-score-44) | [ARC-01](target-state-architecture.md#arc-01); [ARC-03](target-state-architecture.md#arc-03); [HLD-12](high-level-design.md#hld-12); [INT-46](target-integration-architecture.md#int-46) | Not applicable |
| <a id="trace-gap-score-45"></a>[GAP-SCORE-45](#gap-score-45) | [HLD-12](high-level-design.md#hld-12); [HLD-07](high-level-design.md#hld-07); [INT-17](target-integration-architecture.md#int-17); [HLD-05](high-level-design.md#hld-05) | See [GAP-SCORE-01](#gap-score-01); See [GAP-SCORE-04](#gap-score-04); See [GAP-SCORE-05](#gap-score-05) |

<a id="trace-dupe"></a>
#### Duplicate detection and merge trace

Trace duplicate matching and merge rules to the proposed design, including decisions on retained field values and related records.

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-dupe-01"></a>[GAP-DUPE-01](#gap-dupe-01) | [HLD-06](high-level-design.md#hld-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-070](current-state/business-rules-catalog.md#crm-br-070); [CRM-BR-356](current-state/business-rules-catalog.md#crm-br-356) |
| <a id="trace-gap-dupe-02"></a>[GAP-DUPE-02](#gap-dupe-02) | [HLD-06](high-level-design.md#hld-06); [HLD-04](high-level-design.md#hld-04); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-071](current-state/business-rules-catalog.md#crm-br-071) |
| <a id="trace-gap-dupe-03"></a>[GAP-DUPE-03](#gap-dupe-03) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-366](current-state/business-rules-catalog.md#crm-br-366) |
| <a id="trace-gap-dupe-04"></a>[GAP-DUPE-04](#gap-dupe-04) | [HLD-06](high-level-design.md#hld-06); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-073](current-state/business-rules-catalog.md#crm-br-073) |
| <a id="trace-gap-dupe-05"></a>[GAP-DUPE-05](#gap-dupe-05) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-074](current-state/business-rules-catalog.md#crm-br-074) |
| <a id="trace-gap-dupe-06"></a>[GAP-DUPE-06](#gap-dupe-06) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-075](current-state/business-rules-catalog.md#crm-br-075) |
| <a id="trace-gap-dupe-07"></a>[GAP-DUPE-07](#gap-dupe-07) | [HLD-06](high-level-design.md#hld-06); [HLD-10](high-level-design.md#hld-10); [INT-39](target-integration-architecture.md#int-39) | [CRM-BR-076](current-state/business-rules-catalog.md#crm-br-076) |
| <a id="trace-gap-dupe-08"></a>[GAP-DUPE-08](#gap-dupe-08) | [HLD-06](high-level-design.md#hld-06); [INT-44](target-integration-architecture.md#int-44); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-077](current-state/business-rules-catalog.md#crm-br-077) |
| <a id="trace-gap-dupe-09"></a>[GAP-DUPE-09](#gap-dupe-09) | [INT-47](target-integration-architecture.md#int-47); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-078](current-state/business-rules-catalog.md#crm-br-078) |
| <a id="trace-gap-dupe-10"></a>[GAP-DUPE-10](#gap-dupe-10) | [INT-47](target-integration-architecture.md#int-47); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-355](current-state/business-rules-catalog.md#crm-br-355) |
| <a id="trace-gap-dupe-11"></a>[GAP-DUPE-11](#gap-dupe-11) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-357](current-state/business-rules-catalog.md#crm-br-357) |
| <a id="trace-gap-dupe-12"></a>[GAP-DUPE-12](#gap-dupe-12) | [HLD-06](high-level-design.md#hld-06); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-358](current-state/business-rules-catalog.md#crm-br-358) |
| <a id="trace-gap-dupe-13"></a>[GAP-DUPE-13](#gap-dupe-13) | [HLD-06](high-level-design.md#hld-06); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-359](current-state/business-rules-catalog.md#crm-br-359) |
| <a id="trace-gap-dupe-14"></a>[GAP-DUPE-14](#gap-dupe-14) | [HLD-06](high-level-design.md#hld-06); [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-360](current-state/business-rules-catalog.md#crm-br-360) |
| <a id="trace-gap-dupe-15"></a>[GAP-DUPE-15](#gap-dupe-15) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-361](current-state/business-rules-catalog.md#crm-br-361) |
| <a id="trace-gap-dupe-16"></a>[GAP-DUPE-16](#gap-dupe-16) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-362](current-state/business-rules-catalog.md#crm-br-362) |
| <a id="trace-gap-dupe-17"></a>[GAP-DUPE-17](#gap-dupe-17) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-363](current-state/business-rules-catalog.md#crm-br-363) |
| <a id="trace-gap-dupe-18"></a>[GAP-DUPE-18](#gap-dupe-18) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-364](current-state/business-rules-catalog.md#crm-br-364) |
| <a id="trace-gap-dupe-19"></a>[GAP-DUPE-19](#gap-dupe-19) | [HLD-06](high-level-design.md#hld-06); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-365](current-state/business-rules-catalog.md#crm-br-365) |
| <a id="trace-gap-dupe-20"></a>[GAP-DUPE-20](#gap-dupe-20) | [HLD-06](high-level-design.md#hld-06); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-367](current-state/business-rules-catalog.md#crm-br-367) |
| <a id="trace-gap-dupe-21"></a>[GAP-DUPE-21](#gap-dupe-21) | [HLD-06](high-level-design.md#hld-06); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-368](current-state/business-rules-catalog.md#crm-br-368) |
| <a id="trace-gap-dupe-22"></a>[GAP-DUPE-22](#gap-dupe-22) | [HLD-06](high-level-design.md#hld-06); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-369](current-state/business-rules-catalog.md#crm-br-369) |
| <a id="trace-gap-dupe-23"></a>[GAP-DUPE-23](#gap-dupe-23) | [HLD-06](high-level-design.md#hld-06); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-370](current-state/business-rules-catalog.md#crm-br-370) |
| <a id="trace-gap-dupe-24"></a>[GAP-DUPE-24](#gap-dupe-24) | [HLD-06](high-level-design.md#hld-06); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-371](current-state/business-rules-catalog.md#crm-br-371) |
| <a id="trace-gap-dupe-25"></a>[GAP-DUPE-25](#gap-dupe-25) | [HLD-06](high-level-design.md#hld-06); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-372](current-state/business-rules-catalog.md#crm-br-372) |
| <a id="trace-gap-dupe-26"></a>[GAP-DUPE-26](#gap-dupe-26) | [HLD-06](high-level-design.md#hld-06); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-373](current-state/business-rules-catalog.md#crm-br-373) |
| <a id="trace-gap-dupe-27"></a>[GAP-DUPE-27](#gap-dupe-27) | [HLD-06](high-level-design.md#hld-06); [HLD-11](high-level-design.md#hld-11); [INT-04](target-integration-architecture.md#int-04) | [CRM-BR-374](current-state/business-rules-catalog.md#crm-br-374) |
| <a id="trace-gap-dupe-28"></a>[GAP-DUPE-28](#gap-dupe-28) | [HLD-06](high-level-design.md#hld-06); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-375](current-state/business-rules-catalog.md#crm-br-375) |
| <a id="trace-gap-dupe-29"></a>[GAP-DUPE-29](#gap-dupe-29) | [HLD-06](high-level-design.md#hld-06); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-376](current-state/business-rules-catalog.md#crm-br-376) |
| <a id="trace-gap-dupe-30"></a>[GAP-DUPE-30](#gap-dupe-30) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-377](current-state/business-rules-catalog.md#crm-br-377) |
| <a id="trace-gap-dupe-31"></a>[GAP-DUPE-31](#gap-dupe-31) | [HLD-06](high-level-design.md#hld-06); [INT-41](target-integration-architecture.md#int-41); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-378](current-state/business-rules-catalog.md#crm-br-378) |
| <a id="trace-gap-dupe-32"></a>[GAP-DUPE-32](#gap-dupe-32) | [HLD-04](high-level-design.md#hld-04); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-379](current-state/business-rules-catalog.md#crm-br-379) |
| <a id="trace-gap-dupe-33"></a>[GAP-DUPE-33](#gap-dupe-33) | [HLD-06](high-level-design.md#hld-06); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-380](current-state/business-rules-catalog.md#crm-br-380) |
| <a id="trace-gap-dupe-34"></a>[GAP-DUPE-34](#gap-dupe-34) | [HLD-06](high-level-design.md#hld-06); [INT-08](target-integration-architecture.md#int-08) | [CRM-BR-381](current-state/business-rules-catalog.md#crm-br-381) |
| <a id="trace-gap-dupe-35"></a>[GAP-DUPE-35](#gap-dupe-35) | [INT-47](target-integration-architecture.md#int-47); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-382](current-state/business-rules-catalog.md#crm-br-382) |
| <a id="trace-gap-dupe-36"></a>[GAP-DUPE-36](#gap-dupe-36) | [HLD-06](high-level-design.md#hld-06); [INT-10](target-integration-architecture.md#int-10); [INT-11](target-integration-architecture.md#int-11) | [CRM-BR-383](current-state/business-rules-catalog.md#crm-br-383) |
| <a id="trace-gap-dupe-37"></a>[GAP-DUPE-37](#gap-dupe-37) | [HLD-06](high-level-design.md#hld-06); [INT-42](target-integration-architecture.md#int-42) | [CRM-BR-384](current-state/business-rules-catalog.md#crm-br-384) |
| <a id="trace-gap-dupe-38"></a>[GAP-DUPE-38](#gap-dupe-38) | [HLD-06](high-level-design.md#hld-06); [INT-09](target-integration-architecture.md#int-09) | [CRM-BR-385](current-state/business-rules-catalog.md#crm-br-385) |
| <a id="trace-gap-dupe-39"></a>[GAP-DUPE-39](#gap-dupe-39) | [HLD-06](high-level-design.md#hld-06); [INT-42](target-integration-architecture.md#int-42) | [CRM-BR-386](current-state/business-rules-catalog.md#crm-br-386) |
| <a id="trace-gap-dupe-40"></a>[GAP-DUPE-40](#gap-dupe-40) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-072](current-state/business-rules-catalog.md#crm-br-072) |

<a id="trace-conv"></a>
#### Conversion trace

Follow the legacy rules for direct, batch, and signed-link conversion and partner acceptance to the proposed workflow or interface decisions.

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-conv-01"></a>[GAP-CONV-01](#gap-conv-01) | [HLD-07](high-level-design.md#hld-07); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-079](current-state/business-rules-catalog.md#crm-br-079) |
| <a id="trace-gap-conv-02"></a>[GAP-CONV-02](#gap-conv-02) | [HLD-07](high-level-design.md#hld-07); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-080](current-state/business-rules-catalog.md#crm-br-080) |
| <a id="trace-gap-conv-03"></a>[GAP-CONV-03](#gap-conv-03) | [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-081](current-state/business-rules-catalog.md#crm-br-081) |
| <a id="trace-gap-conv-04"></a>[GAP-CONV-04](#gap-conv-04) | [HLD-07](high-level-design.md#hld-07); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-082](current-state/business-rules-catalog.md#crm-br-082) |
| <a id="trace-gap-conv-05"></a>[GAP-CONV-05](#gap-conv-05) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-394](current-state/business-rules-catalog.md#crm-br-394); [CRM-BR-400](current-state/business-rules-catalog.md#crm-br-400) |
| <a id="trace-gap-conv-06"></a>[GAP-CONV-06](#gap-conv-06) | [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-084](current-state/business-rules-catalog.md#crm-br-084) |
| <a id="trace-gap-conv-07"></a>[GAP-CONV-07](#gap-conv-07) | [INT-10](target-integration-architecture.md#int-10); [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-085](current-state/business-rules-catalog.md#crm-br-085) |
| <a id="trace-gap-conv-08"></a>[GAP-CONV-08](#gap-conv-08) | [INT-25](target-integration-architecture.md#int-25); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-086](current-state/business-rules-catalog.md#crm-br-086) |
| <a id="trace-gap-conv-09"></a>[GAP-CONV-09](#gap-conv-09) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-387](current-state/business-rules-catalog.md#crm-br-387) |
| <a id="trace-gap-conv-10"></a>[GAP-CONV-10](#gap-conv-10) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-388](current-state/business-rules-catalog.md#crm-br-388) |
| <a id="trace-gap-conv-11"></a>[GAP-CONV-11](#gap-conv-11) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-389](current-state/business-rules-catalog.md#crm-br-389) |
| <a id="trace-gap-conv-12"></a>[GAP-CONV-12](#gap-conv-12) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-390](current-state/business-rules-catalog.md#crm-br-390) |
| <a id="trace-gap-conv-13"></a>[GAP-CONV-13](#gap-conv-13) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-391](current-state/business-rules-catalog.md#crm-br-391) |
| <a id="trace-gap-conv-14"></a>[GAP-CONV-14](#gap-conv-14) | [INT-10](target-integration-architecture.md#int-10); [HLD-07](high-level-design.md#hld-07); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-393](current-state/business-rules-catalog.md#crm-br-393) |
| <a id="trace-gap-conv-15"></a>[GAP-CONV-15](#gap-conv-15) | [HLD-07](high-level-design.md#hld-07); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-395](current-state/business-rules-catalog.md#crm-br-395) |
| <a id="trace-gap-conv-16"></a>[GAP-CONV-16](#gap-conv-16) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-396](current-state/business-rules-catalog.md#crm-br-396) |
| <a id="trace-gap-conv-17"></a>[GAP-CONV-17](#gap-conv-17) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-397](current-state/business-rules-catalog.md#crm-br-397) |
| <a id="trace-gap-conv-18"></a>[GAP-CONV-18](#gap-conv-18) | [HLD-07](high-level-design.md#hld-07); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-398](current-state/business-rules-catalog.md#crm-br-398) |
| <a id="trace-gap-conv-19"></a>[GAP-CONV-19](#gap-conv-19) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-401](current-state/business-rules-catalog.md#crm-br-401) |
| <a id="trace-gap-conv-20"></a>[GAP-CONV-20](#gap-conv-20) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-402](current-state/business-rules-catalog.md#crm-br-402) |
| <a id="trace-gap-conv-21"></a>[GAP-CONV-21](#gap-conv-21) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-083](current-state/business-rules-catalog.md#crm-br-083) |
| <a id="trace-gap-conv-22"></a>[GAP-CONV-22](#gap-conv-22) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-399](current-state/business-rules-catalog.md#crm-br-399) |
| <a id="trace-gap-conv-23"></a>[GAP-CONV-23](#gap-conv-23) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-736](current-state/business-rules-catalog.md#crm-br-736) |
| <a id="trace-gap-conv-24"></a>[GAP-CONV-24](#gap-conv-24) | [INT-10](target-integration-architecture.md#int-10); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-392](current-state/business-rules-catalog.md#crm-br-392) |

<a id="trace-cust"></a>
#### Customer linkage trace

Trace buyer matching, contact updates, and enrichment rules to the owning workflow and interfaces.

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-cust-01"></a>[GAP-CUST-01](#gap-cust-01) | [HLD-08](high-level-design.md#hld-08); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-087](current-state/business-rules-catalog.md#crm-br-087) |
| <a id="trace-gap-cust-02"></a>[GAP-CUST-02](#gap-cust-02) | [HLD-08](high-level-design.md#hld-08); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-088](current-state/business-rules-catalog.md#crm-br-088) |
| <a id="trace-gap-cust-03"></a>[GAP-CUST-03](#gap-cust-03) | [HLD-08](high-level-design.md#hld-08); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-089](current-state/business-rules-catalog.md#crm-br-089) |
| <a id="trace-gap-cust-04"></a>[GAP-CUST-04](#gap-cust-04) | [HLD-08](high-level-design.md#hld-08); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-090](current-state/business-rules-catalog.md#crm-br-090) |
| <a id="trace-gap-cust-05"></a>[GAP-CUST-05](#gap-cust-05) | [INT-10](target-integration-architecture.md#int-10); [HLD-08](high-level-design.md#hld-08); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-091](current-state/business-rules-catalog.md#crm-br-091) |
| <a id="trace-gap-cust-06"></a>[GAP-CUST-06](#gap-cust-06) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-092](current-state/business-rules-catalog.md#crm-br-092) |
| <a id="trace-gap-cust-07"></a>[GAP-CUST-07](#gap-cust-07) | [INT-01](target-integration-architecture.md#int-01); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-093](current-state/business-rules-catalog.md#crm-br-093) |
| <a id="trace-gap-cust-08"></a>[GAP-CUST-08](#gap-cust-08) | [HLD-06](high-level-design.md#hld-06); [HLD-08](high-level-design.md#hld-08); [HLD-10](high-level-design.md#hld-10); [INT-37](target-integration-architecture.md#int-37) | [CRM-BR-094](current-state/business-rules-catalog.md#crm-br-094) |
| <a id="trace-gap-cust-09"></a>[GAP-CUST-09](#gap-cust-09) | [INT-34](target-integration-architecture.md#int-34); [HLD-08](high-level-design.md#hld-08); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-095](current-state/business-rules-catalog.md#crm-br-095) |
| <a id="trace-gap-cust-10"></a>[GAP-CUST-10](#gap-cust-10) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-096](current-state/business-rules-catalog.md#crm-br-096) |
| <a id="trace-gap-cust-11"></a>[GAP-CUST-11](#gap-cust-11) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-403](current-state/business-rules-catalog.md#crm-br-403) |
| <a id="trace-gap-cust-12"></a>[GAP-CUST-12](#gap-cust-12) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-404](current-state/business-rules-catalog.md#crm-br-404) |
| <a id="trace-gap-cust-13"></a>[GAP-CUST-13](#gap-cust-13) | [INT-11](target-integration-architecture.md#int-11); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-405](current-state/business-rules-catalog.md#crm-br-405) |
| <a id="trace-gap-cust-14"></a>[GAP-CUST-14](#gap-cust-14) | [INT-11](target-integration-architecture.md#int-11); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-406](current-state/business-rules-catalog.md#crm-br-406) |
| <a id="trace-gap-cust-15"></a>[GAP-CUST-15](#gap-cust-15) | [INT-11](target-integration-architecture.md#int-11); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-407](current-state/business-rules-catalog.md#crm-br-407) |
| <a id="trace-gap-cust-16"></a>[GAP-CUST-16](#gap-cust-16) | [INT-60](target-integration-architecture.md#int-60); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-409](current-state/business-rules-catalog.md#crm-br-409) |
| <a id="trace-gap-cust-17"></a>[GAP-CUST-17](#gap-cust-17) | [INT-41](target-integration-architecture.md#int-41); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-410](current-state/business-rules-catalog.md#crm-br-410) |
| <a id="trace-gap-cust-18"></a>[GAP-CUST-18](#gap-cust-18) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-411](current-state/business-rules-catalog.md#crm-br-411) |
| <a id="trace-gap-cust-19"></a>[GAP-CUST-19](#gap-cust-19) | [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-412](current-state/business-rules-catalog.md#crm-br-412) |
| <a id="trace-gap-cust-20"></a>[GAP-CUST-20](#gap-cust-20) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-413](current-state/business-rules-catalog.md#crm-br-413) |
| <a id="trace-gap-cust-21"></a>[GAP-CUST-21](#gap-cust-21) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-414](current-state/business-rules-catalog.md#crm-br-414) |
| <a id="trace-gap-cust-22"></a>[GAP-CUST-22](#gap-cust-22) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-415](current-state/business-rules-catalog.md#crm-br-415) |
| <a id="trace-gap-cust-23"></a>[GAP-CUST-23](#gap-cust-23) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-416](current-state/business-rules-catalog.md#crm-br-416) |
| <a id="trace-gap-cust-24"></a>[GAP-CUST-24](#gap-cust-24) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-417](current-state/business-rules-catalog.md#crm-br-417) |
| <a id="trace-gap-cust-25"></a>[GAP-CUST-25](#gap-cust-25) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-418](current-state/business-rules-catalog.md#crm-br-418) |
| <a id="trace-gap-cust-26"></a>[GAP-CUST-26](#gap-cust-26) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-420](current-state/business-rules-catalog.md#crm-br-420) |
| <a id="trace-gap-cust-27"></a>[GAP-CUST-27](#gap-cust-27) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-421](current-state/business-rules-catalog.md#crm-br-421) |
| <a id="trace-gap-cust-28"></a>[GAP-CUST-28](#gap-cust-28) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-422](current-state/business-rules-catalog.md#crm-br-422) |
| <a id="trace-gap-cust-29"></a>[GAP-CUST-29](#gap-cust-29) | [HLD-08](high-level-design.md#hld-08); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-423](current-state/business-rules-catalog.md#crm-br-423) |
| <a id="trace-gap-cust-30"></a>[GAP-CUST-30](#gap-cust-30) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-424](current-state/business-rules-catalog.md#crm-br-424) |
| <a id="trace-gap-cust-31"></a>[GAP-CUST-31](#gap-cust-31) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-425](current-state/business-rules-catalog.md#crm-br-425) |
| <a id="trace-gap-cust-32"></a>[GAP-CUST-32](#gap-cust-32) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-426](current-state/business-rules-catalog.md#crm-br-426) |
| <a id="trace-gap-cust-33"></a>[GAP-CUST-33](#gap-cust-33) | [HLD-06](high-level-design.md#hld-06); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-427](current-state/business-rules-catalog.md#crm-br-427) |
| <a id="trace-gap-cust-34"></a>[GAP-CUST-34](#gap-cust-34) | [HLD-06](high-level-design.md#hld-06); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-428](current-state/business-rules-catalog.md#crm-br-428) |
| <a id="trace-gap-cust-35"></a>[GAP-CUST-35](#gap-cust-35) | [HLD-06](high-level-design.md#hld-06); [ARC-02](target-state-architecture.md#arc-02) | [CRM-BR-429](current-state/business-rules-catalog.md#crm-br-429) |
| <a id="trace-gap-cust-36"></a>[GAP-CUST-36](#gap-cust-36) | [HLD-06](high-level-design.md#hld-06); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-430](current-state/business-rules-catalog.md#crm-br-430) |
| <a id="trace-gap-cust-37"></a>[GAP-CUST-37](#gap-cust-37) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-431](current-state/business-rules-catalog.md#crm-br-431) |
| <a id="trace-gap-cust-38"></a>[GAP-CUST-38](#gap-cust-38) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-432](current-state/business-rules-catalog.md#crm-br-432) |
| <a id="trace-gap-cust-39"></a>[GAP-CUST-39](#gap-cust-39) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-433](current-state/business-rules-catalog.md#crm-br-433) |
| <a id="trace-gap-cust-40"></a>[GAP-CUST-40](#gap-cust-40) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-434](current-state/business-rules-catalog.md#crm-br-434) |
| <a id="trace-gap-cust-41"></a>[GAP-CUST-41](#gap-cust-41) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-435](current-state/business-rules-catalog.md#crm-br-435) |
| <a id="trace-gap-cust-42"></a>[GAP-CUST-42](#gap-cust-42) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-436](current-state/business-rules-catalog.md#crm-br-436) |
| <a id="trace-gap-cust-43"></a>[GAP-CUST-43](#gap-cust-43) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-437](current-state/business-rules-catalog.md#crm-br-437) |
| <a id="trace-gap-cust-44"></a>[GAP-CUST-44](#gap-cust-44) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-438](current-state/business-rules-catalog.md#crm-br-438) |
| <a id="trace-gap-cust-45"></a>[GAP-CUST-45](#gap-cust-45) | [HLD-08](high-level-design.md#hld-08); [INT-23](target-integration-architecture.md#int-23) | [CRM-BR-439](current-state/business-rules-catalog.md#crm-br-439) |
| <a id="trace-gap-cust-46"></a>[GAP-CUST-46](#gap-cust-46) | [INT-44](target-integration-architecture.md#int-44); [INT-01](target-integration-architecture.md#int-01); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-440](current-state/business-rules-catalog.md#crm-br-440) |
| <a id="trace-gap-cust-47"></a>[GAP-CUST-47](#gap-cust-47) | [INT-32](target-integration-architecture.md#int-32); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-441](current-state/business-rules-catalog.md#crm-br-441) |
| <a id="trace-gap-cust-48"></a>[GAP-CUST-48](#gap-cust-48) | [INT-27](target-integration-architecture.md#int-27); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-442](current-state/business-rules-catalog.md#crm-br-442) |
| <a id="trace-gap-cust-49"></a>[GAP-CUST-49](#gap-cust-49) | [INT-44](target-integration-architecture.md#int-44); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-443](current-state/business-rules-catalog.md#crm-br-443) |
| <a id="trace-gap-cust-50"></a>[GAP-CUST-50](#gap-cust-50) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-445](current-state/business-rules-catalog.md#crm-br-445) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-cust-51"></a>[GAP-CUST-51](#gap-cust-51) | [INT-44](target-integration-architecture.md#int-44); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-446](current-state/business-rules-catalog.md#crm-br-446) |
| <a id="trace-gap-cust-52"></a>[GAP-CUST-52](#gap-cust-52) | [INT-34](target-integration-architecture.md#int-34); [HLD-08](high-level-design.md#hld-08); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-448](current-state/business-rules-catalog.md#crm-br-448) |
| <a id="trace-gap-cust-53"></a>[GAP-CUST-53](#gap-cust-53) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-449](current-state/business-rules-catalog.md#crm-br-449) |
| <a id="trace-gap-cust-54"></a>[GAP-CUST-54](#gap-cust-54) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-450](current-state/business-rules-catalog.md#crm-br-450) |
| <a id="trace-gap-cust-55"></a>[GAP-CUST-55](#gap-cust-55) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-451](current-state/business-rules-catalog.md#crm-br-451) |
| <a id="trace-gap-cust-56"></a>[GAP-CUST-56](#gap-cust-56) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-452](current-state/business-rules-catalog.md#crm-br-452) |
| <a id="trace-gap-cust-57"></a>[GAP-CUST-57](#gap-cust-57) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-453](current-state/business-rules-catalog.md#crm-br-453) |
| <a id="trace-gap-cust-58"></a>[GAP-CUST-58](#gap-cust-58) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-454](current-state/business-rules-catalog.md#crm-br-454) |
| <a id="trace-gap-cust-59"></a>[GAP-CUST-59](#gap-cust-59) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-455](current-state/business-rules-catalog.md#crm-br-455) |
| <a id="trace-gap-cust-60"></a>[GAP-CUST-60](#gap-cust-60) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-456](current-state/business-rules-catalog.md#crm-br-456) |
| <a id="trace-gap-cust-61"></a>[GAP-CUST-61](#gap-cust-61) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-457](current-state/business-rules-catalog.md#crm-br-457) |
| <a id="trace-gap-cust-62"></a>[GAP-CUST-62](#gap-cust-62) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-458](current-state/business-rules-catalog.md#crm-br-458) |
| <a id="trace-gap-cust-63"></a>[GAP-CUST-63](#gap-cust-63) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-459](current-state/business-rules-catalog.md#crm-br-459) |
| <a id="trace-gap-cust-64"></a>[GAP-CUST-64](#gap-cust-64) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-460](current-state/business-rules-catalog.md#crm-br-460) |
| <a id="trace-gap-cust-65"></a>[GAP-CUST-65](#gap-cust-65) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-461](current-state/business-rules-catalog.md#crm-br-461) |
| <a id="trace-gap-cust-66"></a>[GAP-CUST-66](#gap-cust-66) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-462](current-state/business-rules-catalog.md#crm-br-462) |
| <a id="trace-gap-cust-67"></a>[GAP-CUST-67](#gap-cust-67) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-463](current-state/business-rules-catalog.md#crm-br-463) |
| <a id="trace-gap-cust-68"></a>[GAP-CUST-68](#gap-cust-68) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-465](current-state/business-rules-catalog.md#crm-br-465) |
| <a id="trace-gap-cust-69"></a>[GAP-CUST-69](#gap-cust-69) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-466](current-state/business-rules-catalog.md#crm-br-466) |
| <a id="trace-gap-cust-70"></a>[GAP-CUST-70](#gap-cust-70) | [INT-34](target-integration-architecture.md#int-34); [HLD-08](high-level-design.md#hld-08); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-740](current-state/business-rules-catalog.md#crm-br-740) |
| <a id="trace-gap-cust-71"></a>[GAP-CUST-71](#gap-cust-71) | [HLD-08](high-level-design.md#hld-08); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-419](current-state/business-rules-catalog.md#crm-br-419) |
| <a id="trace-gap-cust-72"></a>[GAP-CUST-72](#gap-cust-72) | [INT-11](target-integration-architecture.md#int-11); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-408](current-state/business-rules-catalog.md#crm-br-408) |
| <a id="trace-gap-cust-73"></a>[GAP-CUST-73](#gap-cust-73) | [INT-44](target-integration-architecture.md#int-44); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-444](current-state/business-rules-catalog.md#crm-br-444) |
| <a id="trace-gap-cust-74"></a>[GAP-CUST-74](#gap-cust-74) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-464](current-state/business-rules-catalog.md#crm-br-464) |
| <a id="trace-gap-cust-75"></a>[GAP-CUST-75](#gap-cust-75) | [INT-15](target-integration-architecture.md#int-15); [HLD-08](high-level-design.md#hld-08) | See [GAP-CUST-02](#gap-cust-02) |
| <a id="trace-gap-cust-76"></a>[GAP-CUST-76](#gap-cust-76) | [INT-21](target-integration-architecture.md#int-21); [INT-44](target-integration-architecture.md#int-44) | See [GAP-CUST-51](#gap-cust-51) |
| <a id="trace-gap-cust-77"></a>[GAP-CUST-77](#gap-cust-77) | [HLD-08](high-level-design.md#hld-08); [INT-65](target-integration-architecture.md#int-65) | See [GAP-CUST-16](#gap-cust-16) |

<a id="trace-vis"></a>
#### Record visibility trace

Trace legacy grants and restrictions to the proposed sharing, reporting, and interface designs that govern access.

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-vis-001"></a>[GAP-VIS-001](#gap-vis-001) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-097](current-state/business-rules-catalog.md#crm-br-097) |
| <a id="trace-gap-vis-002"></a>[GAP-VIS-002](#gap-vis-002) | [HLD-09](high-level-design.md#hld-09); [ARC-01](target-state-architecture.md#arc-01) | [CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099) |
| <a id="trace-gap-vis-003"></a>[GAP-VIS-003](#gap-vis-003) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-100](current-state/business-rules-catalog.md#crm-br-100) |
| <a id="trace-gap-vis-004"></a>[GAP-VIS-004](#gap-vis-004) | [HLD-09](high-level-design.md#hld-09); [ARC-02](target-state-architecture.md#arc-02) | [CRM-BR-101](current-state/business-rules-catalog.md#crm-br-101) |
| <a id="trace-gap-vis-005"></a>[GAP-VIS-005](#gap-vis-005) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-102](current-state/business-rules-catalog.md#crm-br-102) |
| <a id="trace-gap-vis-006"></a>[GAP-VIS-006](#gap-vis-006) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-103](current-state/business-rules-catalog.md#crm-br-103) |
| <a id="trace-gap-vis-007"></a>[GAP-VIS-007](#gap-vis-007) | [HLD-09](high-level-design.md#hld-09); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-104](current-state/business-rules-catalog.md#crm-br-104) |
| <a id="trace-gap-vis-008"></a>[GAP-VIS-008](#gap-vis-008) | [HLD-09](high-level-design.md#hld-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-106](current-state/business-rules-catalog.md#crm-br-106) |
| <a id="trace-gap-vis-009"></a>[GAP-VIS-009](#gap-vis-009) | [HLD-09](high-level-design.md#hld-09); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-107](current-state/business-rules-catalog.md#crm-br-107) |
| <a id="trace-gap-vis-010"></a>[GAP-VIS-010](#gap-vis-010) | [HLD-13](high-level-design.md#hld-13); [INT-31](target-integration-architecture.md#int-31) | [CRM-BR-108](current-state/business-rules-catalog.md#crm-br-108) |
| <a id="trace-gap-vis-011"></a>[GAP-VIS-011](#gap-vis-011) | [HLD-03](high-level-design.md#hld-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-109](current-state/business-rules-catalog.md#crm-br-109) |
| <a id="trace-gap-vis-012"></a>[GAP-VIS-012](#gap-vis-012) | [INT-41](target-integration-architecture.md#int-41); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-110](current-state/business-rules-catalog.md#crm-br-110); [CRM-BR-559](current-state/business-rules-catalog.md#crm-br-559) |
| <a id="trace-gap-vis-013"></a>[GAP-VIS-013](#gap-vis-013) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-467](current-state/business-rules-catalog.md#crm-br-467) |
| <a id="trace-gap-vis-014"></a>[GAP-VIS-014](#gap-vis-014) | [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-468](current-state/business-rules-catalog.md#crm-br-468) |
| <a id="trace-gap-vis-015"></a>[GAP-VIS-015](#gap-vis-015) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-469](current-state/business-rules-catalog.md#crm-br-469) |
| <a id="trace-gap-vis-016"></a>[GAP-VIS-016](#gap-vis-016) | [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-470](current-state/business-rules-catalog.md#crm-br-470) |
| <a id="trace-gap-vis-017"></a>[GAP-VIS-017](#gap-vis-017) | [ARC-03](target-state-architecture.md#arc-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-471](current-state/business-rules-catalog.md#crm-br-471) |
| <a id="trace-gap-vis-018"></a>[GAP-VIS-018](#gap-vis-018) | [ARC-03](target-state-architecture.md#arc-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-472](current-state/business-rules-catalog.md#crm-br-472) |
| <a id="trace-gap-vis-019"></a>[GAP-VIS-019](#gap-vis-019) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-473](current-state/business-rules-catalog.md#crm-br-473) |
| <a id="trace-gap-vis-020"></a>[GAP-VIS-020](#gap-vis-020) | [HLD-09](high-level-design.md#hld-09); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-474](current-state/business-rules-catalog.md#crm-br-474) |
| <a id="trace-gap-vis-021"></a>[GAP-VIS-021](#gap-vis-021) | [HLD-04](high-level-design.md#hld-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-475](current-state/business-rules-catalog.md#crm-br-475) |
| <a id="trace-gap-vis-022"></a>[GAP-VIS-022](#gap-vis-022) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-476](current-state/business-rules-catalog.md#crm-br-476) |
| <a id="trace-gap-vis-023"></a>[GAP-VIS-023](#gap-vis-023) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-477](current-state/business-rules-catalog.md#crm-br-477) |
| <a id="trace-gap-vis-024"></a>[GAP-VIS-024](#gap-vis-024) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-479](current-state/business-rules-catalog.md#crm-br-479) |
| <a id="trace-gap-vis-025"></a>[GAP-VIS-025](#gap-vis-025) | [INT-42](target-integration-architecture.md#int-42); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-480](current-state/business-rules-catalog.md#crm-br-480) |
| <a id="trace-gap-vis-026"></a>[GAP-VIS-026](#gap-vis-026) | [INT-42](target-integration-architecture.md#int-42); [HLD-01](high-level-design.md#hld-01); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-481](current-state/business-rules-catalog.md#crm-br-481) |
| <a id="trace-gap-vis-027"></a>[GAP-VIS-027](#gap-vis-027) | [INT-42](target-integration-architecture.md#int-42); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-482](current-state/business-rules-catalog.md#crm-br-482) |
| <a id="trace-gap-vis-028"></a>[GAP-VIS-028](#gap-vis-028) | [INT-42](target-integration-architecture.md#int-42); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-483](current-state/business-rules-catalog.md#crm-br-483) |
| <a id="trace-gap-vis-029"></a>[GAP-VIS-029](#gap-vis-029) | [INT-42](target-integration-architecture.md#int-42); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-488](current-state/business-rules-catalog.md#crm-br-488) |
| <a id="trace-gap-vis-030"></a>[GAP-VIS-030](#gap-vis-030) | [HLD-01](high-level-design.md#hld-01); [INT-41](target-integration-architecture.md#int-41) | [CRM-BR-489](current-state/business-rules-catalog.md#crm-br-489) |
| <a id="trace-gap-vis-031"></a>[GAP-VIS-031](#gap-vis-031) | [HLD-01](high-level-design.md#hld-01); [INT-41](target-integration-architecture.md#int-41) | [CRM-BR-490](current-state/business-rules-catalog.md#crm-br-490) |
| <a id="trace-gap-vis-032"></a>[GAP-VIS-032](#gap-vis-032) | [INT-41](target-integration-architecture.md#int-41); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-491](current-state/business-rules-catalog.md#crm-br-491) |
| <a id="trace-gap-vis-033"></a>[GAP-VIS-033](#gap-vis-033) | [INT-41](target-integration-architecture.md#int-41); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-492](current-state/business-rules-catalog.md#crm-br-492) |
| <a id="trace-gap-vis-034"></a>[GAP-VIS-034](#gap-vis-034) | [INT-41](target-integration-architecture.md#int-41); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-495](current-state/business-rules-catalog.md#crm-br-495) |
| <a id="trace-gap-vis-035"></a>[GAP-VIS-035](#gap-vis-035) | [INT-41](target-integration-architecture.md#int-41); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-496](current-state/business-rules-catalog.md#crm-br-496) |
| <a id="trace-gap-vis-036"></a>[GAP-VIS-036](#gap-vis-036) | [INT-08](target-integration-architecture.md#int-08); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-497](current-state/business-rules-catalog.md#crm-br-497) |
| <a id="trace-gap-vis-037"></a>[GAP-VIS-037](#gap-vis-037) | [INT-08](target-integration-architecture.md#int-08); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-498](current-state/business-rules-catalog.md#crm-br-498) |
| <a id="trace-gap-vis-038"></a>[GAP-VIS-038](#gap-vis-038) | [INT-08](target-integration-architecture.md#int-08); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-499](current-state/business-rules-catalog.md#crm-br-499) |
| <a id="trace-gap-vis-039"></a>[GAP-VIS-039](#gap-vis-039) | [INT-47](target-integration-architecture.md#int-47); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-500](current-state/business-rules-catalog.md#crm-br-500) |
| <a id="trace-gap-vis-040"></a>[GAP-VIS-040](#gap-vis-040) | [INT-47](target-integration-architecture.md#int-47); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-501](current-state/business-rules-catalog.md#crm-br-501) |
| <a id="trace-gap-vis-041"></a>[GAP-VIS-041](#gap-vis-041) | [INT-47](target-integration-architecture.md#int-47); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-502](current-state/business-rules-catalog.md#crm-br-502) |
| <a id="trace-gap-vis-042"></a>[GAP-VIS-042](#gap-vis-042) | [INT-47](target-integration-architecture.md#int-47); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-503](current-state/business-rules-catalog.md#crm-br-503) |
| <a id="trace-gap-vis-043"></a>[GAP-VIS-043](#gap-vis-043) | [INT-47](target-integration-architecture.md#int-47); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-504](current-state/business-rules-catalog.md#crm-br-504) |
| <a id="trace-gap-vis-044"></a>[GAP-VIS-044](#gap-vis-044) | [INT-47](target-integration-architecture.md#int-47); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-505](current-state/business-rules-catalog.md#crm-br-505) |
| <a id="trace-gap-vis-045"></a>[GAP-VIS-045](#gap-vis-045) | [INT-47](target-integration-architecture.md#int-47); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-506](current-state/business-rules-catalog.md#crm-br-506) |
| <a id="trace-gap-vis-046"></a>[GAP-VIS-046](#gap-vis-046) | [INT-47](target-integration-architecture.md#int-47); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-507](current-state/business-rules-catalog.md#crm-br-507) |
| <a id="trace-gap-vis-047"></a>[GAP-VIS-047](#gap-vis-047) | [HLD-02](high-level-design.md#hld-02); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-508](current-state/business-rules-catalog.md#crm-br-508) |
| <a id="trace-gap-vis-048"></a>[GAP-VIS-048](#gap-vis-048) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-509](current-state/business-rules-catalog.md#crm-br-509) |
| <a id="trace-gap-vis-049"></a>[GAP-VIS-049](#gap-vis-049) | [HLD-09](high-level-design.md#hld-09); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-510](current-state/business-rules-catalog.md#crm-br-510) |
| <a id="trace-gap-vis-050"></a>[GAP-VIS-050](#gap-vis-050) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-511](current-state/business-rules-catalog.md#crm-br-511) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-vis-051"></a>[GAP-VIS-051](#gap-vis-051) | [HLD-09](high-level-design.md#hld-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-512](current-state/business-rules-catalog.md#crm-br-512) |
| <a id="trace-gap-vis-052"></a>[GAP-VIS-052](#gap-vis-052) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-513](current-state/business-rules-catalog.md#crm-br-513) |
| <a id="trace-gap-vis-053"></a>[GAP-VIS-053](#gap-vis-053) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-514](current-state/business-rules-catalog.md#crm-br-514) |
| <a id="trace-gap-vis-054"></a>[GAP-VIS-054](#gap-vis-054) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-515](current-state/business-rules-catalog.md#crm-br-515) |
| <a id="trace-gap-vis-055"></a>[GAP-VIS-055](#gap-vis-055) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-516](current-state/business-rules-catalog.md#crm-br-516) |
| <a id="trace-gap-vis-056"></a>[GAP-VIS-056](#gap-vis-056) | [HLD-09](high-level-design.md#hld-09); [INT-23](target-integration-architecture.md#int-23) | [CRM-BR-517](current-state/business-rules-catalog.md#crm-br-517) |
| <a id="trace-gap-vis-057"></a>[GAP-VIS-057](#gap-vis-057) | [INT-23](target-integration-architecture.md#int-23); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-518](current-state/business-rules-catalog.md#crm-br-518) |
| <a id="trace-gap-vis-058"></a>[GAP-VIS-058](#gap-vis-058) | [HLD-09](high-level-design.md#hld-09); [INT-44](target-integration-architecture.md#int-44) | [CRM-BR-519](current-state/business-rules-catalog.md#crm-br-519) |
| <a id="trace-gap-vis-059"></a>[GAP-VIS-059](#gap-vis-059) | [HLD-09](high-level-design.md#hld-09); [INT-44](target-integration-architecture.md#int-44) | [CRM-BR-520](current-state/business-rules-catalog.md#crm-br-520) |
| <a id="trace-gap-vis-060"></a>[GAP-VIS-060](#gap-vis-060) | [INT-44](target-integration-architecture.md#int-44); [HLD-09](high-level-design.md#hld-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-521](current-state/business-rules-catalog.md#crm-br-521) |
| <a id="trace-gap-vis-061"></a>[GAP-VIS-061](#gap-vis-061) | [HLD-09](high-level-design.md#hld-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-522](current-state/business-rules-catalog.md#crm-br-522) |
| <a id="trace-gap-vis-062"></a>[GAP-VIS-062](#gap-vis-062) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-523](current-state/business-rules-catalog.md#crm-br-523) |
| <a id="trace-gap-vis-063"></a>[GAP-VIS-063](#gap-vis-063) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-524](current-state/business-rules-catalog.md#crm-br-524) |
| <a id="trace-gap-vis-064"></a>[GAP-VIS-064](#gap-vis-064) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-525](current-state/business-rules-catalog.md#crm-br-525) |
| <a id="trace-gap-vis-065"></a>[GAP-VIS-065](#gap-vis-065) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-526](current-state/business-rules-catalog.md#crm-br-526) |
| <a id="trace-gap-vis-066"></a>[GAP-VIS-066](#gap-vis-066) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-527](current-state/business-rules-catalog.md#crm-br-527) |
| <a id="trace-gap-vis-067"></a>[GAP-VIS-067](#gap-vis-067) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-528](current-state/business-rules-catalog.md#crm-br-528) |
| <a id="trace-gap-vis-068"></a>[GAP-VIS-068](#gap-vis-068) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-529](current-state/business-rules-catalog.md#crm-br-529) |
| <a id="trace-gap-vis-069"></a>[GAP-VIS-069](#gap-vis-069) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-530](current-state/business-rules-catalog.md#crm-br-530) |
| <a id="trace-gap-vis-070"></a>[GAP-VIS-070](#gap-vis-070) | [HLD-11](high-level-design.md#hld-11); [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-531](current-state/business-rules-catalog.md#crm-br-531) |
| <a id="trace-gap-vis-071"></a>[GAP-VIS-071](#gap-vis-071) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-532](current-state/business-rules-catalog.md#crm-br-532) |
| <a id="trace-gap-vis-072"></a>[GAP-VIS-072](#gap-vis-072) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-533](current-state/business-rules-catalog.md#crm-br-533) |
| <a id="trace-gap-vis-073"></a>[GAP-VIS-073](#gap-vis-073) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-534](current-state/business-rules-catalog.md#crm-br-534) |
| <a id="trace-gap-vis-074"></a>[GAP-VIS-074](#gap-vis-074) | [INT-23](target-integration-architecture.md#int-23); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-535](current-state/business-rules-catalog.md#crm-br-535) |
| <a id="trace-gap-vis-075"></a>[GAP-VIS-075](#gap-vis-075) | [INT-23](target-integration-architecture.md#int-23); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-536](current-state/business-rules-catalog.md#crm-br-536) |
| <a id="trace-gap-vis-076"></a>[GAP-VIS-076](#gap-vis-076) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09); [INT-45](target-integration-architecture.md#int-45) | [CRM-BR-537](current-state/business-rules-catalog.md#crm-br-537) |
| <a id="trace-gap-vis-077"></a>[GAP-VIS-077](#gap-vis-077) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-538](current-state/business-rules-catalog.md#crm-br-538) |
| <a id="trace-gap-vis-078"></a>[GAP-VIS-078](#gap-vis-078) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-540](current-state/business-rules-catalog.md#crm-br-540); [CRM-BR-541](current-state/business-rules-catalog.md#crm-br-541) |
| <a id="trace-gap-vis-080"></a>[GAP-VIS-080](#gap-vis-080) | [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-543](current-state/business-rules-catalog.md#crm-br-543) |
| <a id="trace-gap-vis-081"></a>[GAP-VIS-081](#gap-vis-081) | [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-544](current-state/business-rules-catalog.md#crm-br-544) |
| <a id="trace-gap-vis-082"></a>[GAP-VIS-082](#gap-vis-082) | [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-545](current-state/business-rules-catalog.md#crm-br-545) |
| <a id="trace-gap-vis-083"></a>[GAP-VIS-083](#gap-vis-083) | [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-546](current-state/business-rules-catalog.md#crm-br-546) |
| <a id="trace-gap-vis-084"></a>[GAP-VIS-084](#gap-vis-084) | [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-547](current-state/business-rules-catalog.md#crm-br-547) |
| <a id="trace-gap-vis-085"></a>[GAP-VIS-085](#gap-vis-085) | [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-548](current-state/business-rules-catalog.md#crm-br-548) |
| <a id="trace-gap-vis-086"></a>[GAP-VIS-086](#gap-vis-086) | [INT-61](target-integration-architecture.md#int-61); [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-549](current-state/business-rules-catalog.md#crm-br-549) |
| <a id="trace-gap-vis-087"></a>[GAP-VIS-087](#gap-vis-087) | [INT-61](target-integration-architecture.md#int-61); [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-550](current-state/business-rules-catalog.md#crm-br-550) |
| <a id="trace-gap-vis-088"></a>[GAP-VIS-088](#gap-vis-088) | [INT-37](target-integration-architecture.md#int-37); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-551](current-state/business-rules-catalog.md#crm-br-551) |
| <a id="trace-gap-vis-089"></a>[GAP-VIS-089](#gap-vis-089) | [INT-38](target-integration-architecture.md#int-38); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-552](current-state/business-rules-catalog.md#crm-br-552) |
| <a id="trace-gap-vis-090"></a>[GAP-VIS-090](#gap-vis-090) | [INT-61](target-integration-architecture.md#int-61); [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-553](current-state/business-rules-catalog.md#crm-br-553) |
| <a id="trace-gap-vis-091"></a>[GAP-VIS-091](#gap-vis-091) | [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-554](current-state/business-rules-catalog.md#crm-br-554) |
| <a id="trace-gap-vis-092"></a>[GAP-VIS-092](#gap-vis-092) | [HLD-02](high-level-design.md#hld-02); [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-555](current-state/business-rules-catalog.md#crm-br-555) |
| <a id="trace-gap-vis-093"></a>[GAP-VIS-093](#gap-vis-093) | [HLD-09](high-level-design.md#hld-09); [HLD-03](high-level-design.md#hld-03); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-556](current-state/business-rules-catalog.md#crm-br-556) |
| <a id="trace-gap-vis-094"></a>[GAP-VIS-094](#gap-vis-094) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-557](current-state/business-rules-catalog.md#crm-br-557) |
| <a id="trace-gap-vis-095"></a>[GAP-VIS-095](#gap-vis-095) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-558](current-state/business-rules-catalog.md#crm-br-558) |
| <a id="trace-gap-vis-096"></a>[GAP-VIS-096](#gap-vis-096) | [HLD-02](high-level-design.md#hld-02); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-560](current-state/business-rules-catalog.md#crm-br-560) |
| <a id="trace-gap-vis-097"></a>[GAP-VIS-097](#gap-vis-097) | [HLD-02](high-level-design.md#hld-02); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-561](current-state/business-rules-catalog.md#crm-br-561) |
| <a id="trace-gap-vis-098"></a>[GAP-VIS-098](#gap-vis-098) | [HLD-08](high-level-design.md#hld-08); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-562](current-state/business-rules-catalog.md#crm-br-562) |
| <a id="trace-gap-vis-099"></a>[GAP-VIS-099](#gap-vis-099) | [HLD-03](high-level-design.md#hld-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-563](current-state/business-rules-catalog.md#crm-br-563) |
| <a id="trace-gap-vis-100"></a>[GAP-VIS-100](#gap-vis-100) | [HLD-03](high-level-design.md#hld-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-564](current-state/business-rules-catalog.md#crm-br-564) |
| <a id="trace-gap-vis-101"></a>[GAP-VIS-101](#gap-vis-101) | [HLD-11](high-level-design.md#hld-11); [INT-04](target-integration-architecture.md#int-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-565](current-state/business-rules-catalog.md#crm-br-565) |

Part 3

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-vis-102"></a>[GAP-VIS-102](#gap-vis-102) | [HLD-11](high-level-design.md#hld-11); [INT-04](target-integration-architecture.md#int-04); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-566](current-state/business-rules-catalog.md#crm-br-566) |
| <a id="trace-gap-vis-103"></a>[GAP-VIS-103](#gap-vis-103) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-567](current-state/business-rules-catalog.md#crm-br-567) |
| <a id="trace-gap-vis-104"></a>[GAP-VIS-104](#gap-vis-104) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-568](current-state/business-rules-catalog.md#crm-br-568) |
| <a id="trace-gap-vis-105"></a>[GAP-VIS-105](#gap-vis-105) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-569](current-state/business-rules-catalog.md#crm-br-569) |
| <a id="trace-gap-vis-106"></a>[GAP-VIS-106](#gap-vis-106) | [HLD-05](high-level-design.md#hld-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-570](current-state/business-rules-catalog.md#crm-br-570); [CRM-BR-571](current-state/business-rules-catalog.md#crm-br-571); [CRM-BR-572](current-state/business-rules-catalog.md#crm-br-572); [CRM-BR-573](current-state/business-rules-catalog.md#crm-br-573) |
| <a id="trace-gap-vis-110"></a>[GAP-VIS-110](#gap-vis-110) | [HLD-03](high-level-design.md#hld-03); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-574](current-state/business-rules-catalog.md#crm-br-574) |
| <a id="trace-gap-vis-111"></a>[GAP-VIS-111](#gap-vis-111) | [HLD-07](high-level-design.md#hld-07); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-575](current-state/business-rules-catalog.md#crm-br-575) |
| <a id="trace-gap-vis-112"></a>[GAP-VIS-112](#gap-vis-112) | [HLD-06](high-level-design.md#hld-06); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-576](current-state/business-rules-catalog.md#crm-br-576) |
| <a id="trace-gap-vis-113"></a>[GAP-VIS-113](#gap-vis-113) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-577](current-state/business-rules-catalog.md#crm-br-577) |
| <a id="trace-gap-vis-114"></a>[GAP-VIS-114](#gap-vis-114) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-578](current-state/business-rules-catalog.md#crm-br-578) |
| <a id="trace-gap-vis-115"></a>[GAP-VIS-115](#gap-vis-115) | [HLD-05](high-level-design.md#hld-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-579](current-state/business-rules-catalog.md#crm-br-579) |
| <a id="trace-gap-vis-116"></a>[GAP-VIS-116](#gap-vis-116) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-580](current-state/business-rules-catalog.md#crm-br-580) |
| <a id="trace-gap-vis-117"></a>[GAP-VIS-117](#gap-vis-117) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-581](current-state/business-rules-catalog.md#crm-br-581) |
| <a id="trace-gap-vis-118"></a>[GAP-VIS-118](#gap-vis-118) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-582](current-state/business-rules-catalog.md#crm-br-582) |
| <a id="trace-gap-vis-119"></a>[GAP-VIS-119](#gap-vis-119) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-583](current-state/business-rules-catalog.md#crm-br-583) |
| <a id="trace-gap-vis-120"></a>[GAP-VIS-120](#gap-vis-120) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-584](current-state/business-rules-catalog.md#crm-br-584) |
| <a id="trace-gap-vis-121"></a>[GAP-VIS-121](#gap-vis-121) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-585](current-state/business-rules-catalog.md#crm-br-585) |
| <a id="trace-gap-vis-122"></a>[GAP-VIS-122](#gap-vis-122) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-586](current-state/business-rules-catalog.md#crm-br-586) |
| <a id="trace-gap-vis-123"></a>[GAP-VIS-123](#gap-vis-123) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-587](current-state/business-rules-catalog.md#crm-br-587) |
| <a id="trace-gap-vis-124"></a>[GAP-VIS-124](#gap-vis-124) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-588](current-state/business-rules-catalog.md#crm-br-588) |
| <a id="trace-gap-vis-125"></a>[GAP-VIS-125](#gap-vis-125) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-589](current-state/business-rules-catalog.md#crm-br-589) |
| <a id="trace-gap-vis-126"></a>[GAP-VIS-126](#gap-vis-126) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-590](current-state/business-rules-catalog.md#crm-br-590) |
| <a id="trace-gap-vis-127"></a>[GAP-VIS-127](#gap-vis-127) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-591](current-state/business-rules-catalog.md#crm-br-591) |
| <a id="trace-gap-vis-128"></a>[GAP-VIS-128](#gap-vis-128) | [INT-03](target-integration-architecture.md#int-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-592](current-state/business-rules-catalog.md#crm-br-592) |
| <a id="trace-gap-vis-129"></a>[GAP-VIS-129](#gap-vis-129) | [INT-03](target-integration-architecture.md#int-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-593](current-state/business-rules-catalog.md#crm-br-593) |
| <a id="trace-gap-vis-130"></a>[GAP-VIS-130](#gap-vis-130) | [INT-03](target-integration-architecture.md#int-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-594](current-state/business-rules-catalog.md#crm-br-594) |
| <a id="trace-gap-vis-131"></a>[GAP-VIS-131](#gap-vis-131) | [INT-03](target-integration-architecture.md#int-03); [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-595](current-state/business-rules-catalog.md#crm-br-595) |
| <a id="trace-gap-vis-132"></a>[GAP-VIS-132](#gap-vis-132) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-596](current-state/business-rules-catalog.md#crm-br-596) |
| <a id="trace-gap-vis-133"></a>[GAP-VIS-133](#gap-vis-133) | [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-597](current-state/business-rules-catalog.md#crm-br-597) |
| <a id="trace-gap-vis-134"></a>[GAP-VIS-134](#gap-vis-134) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-598](current-state/business-rules-catalog.md#crm-br-598) |
| <a id="trace-gap-vis-135"></a>[GAP-VIS-135](#gap-vis-135) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-599](current-state/business-rules-catalog.md#crm-br-599) |
| <a id="trace-gap-vis-136"></a>[GAP-VIS-136](#gap-vis-136) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-600](current-state/business-rules-catalog.md#crm-br-600) |
| <a id="trace-gap-vis-137"></a>[GAP-VIS-137](#gap-vis-137) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-601](current-state/business-rules-catalog.md#crm-br-601) |
| <a id="trace-gap-vis-138"></a>[GAP-VIS-138](#gap-vis-138) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-602](current-state/business-rules-catalog.md#crm-br-602) |
| <a id="trace-gap-vis-139"></a>[GAP-VIS-139](#gap-vis-139) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-603](current-state/business-rules-catalog.md#crm-br-603) |
| <a id="trace-gap-vis-140"></a>[GAP-VIS-140](#gap-vis-140) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-604](current-state/business-rules-catalog.md#crm-br-604) |
| <a id="trace-gap-vis-141"></a>[GAP-VIS-141](#gap-vis-141) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-605](current-state/business-rules-catalog.md#crm-br-605) |
| <a id="trace-gap-vis-142"></a>[GAP-VIS-142](#gap-vis-142) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-606](current-state/business-rules-catalog.md#crm-br-606) |
| <a id="trace-gap-vis-143"></a>[GAP-VIS-143](#gap-vis-143) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-607](current-state/business-rules-catalog.md#crm-br-607) |
| <a id="trace-gap-vis-144"></a>[GAP-VIS-144](#gap-vis-144) | [HLD-12](high-level-design.md#hld-12); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-608](current-state/business-rules-catalog.md#crm-br-608) |
| <a id="trace-gap-vis-145"></a>[GAP-VIS-145](#gap-vis-145) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-609](current-state/business-rules-catalog.md#crm-br-609) |
| <a id="trace-gap-vis-146"></a>[GAP-VIS-146](#gap-vis-146) | [INT-04](target-integration-architecture.md#int-04); [HLD-11](high-level-design.md#hld-11); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-610](current-state/business-rules-catalog.md#crm-br-610) |
| <a id="trace-gap-vis-147"></a>[GAP-VIS-147](#gap-vis-147) | [INT-04](target-integration-architecture.md#int-04); [HLD-09](high-level-design.md#hld-09); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-611](current-state/business-rules-catalog.md#crm-br-611) |
| <a id="trace-gap-vis-148"></a>[GAP-VIS-148](#gap-vis-148) | [HLD-09](high-level-design.md#hld-09); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-612](current-state/business-rules-catalog.md#crm-br-612) |
| <a id="trace-gap-vis-149"></a>[GAP-VIS-149](#gap-vis-149) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-613](current-state/business-rules-catalog.md#crm-br-613) |
| <a id="trace-gap-vis-150"></a>[GAP-VIS-150](#gap-vis-150) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-614](current-state/business-rules-catalog.md#crm-br-614) |
| <a id="trace-gap-vis-151"></a>[GAP-VIS-151](#gap-vis-151) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-615](current-state/business-rules-catalog.md#crm-br-615) |
| <a id="trace-gap-vis-152"></a>[GAP-VIS-152](#gap-vis-152) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-616](current-state/business-rules-catalog.md#crm-br-616) |
| <a id="trace-gap-vis-153"></a>[GAP-VIS-153](#gap-vis-153) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-617](current-state/business-rules-catalog.md#crm-br-617) |
| <a id="trace-gap-vis-154"></a>[GAP-VIS-154](#gap-vis-154) | [INT-24](target-integration-architecture.md#int-24); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-618](current-state/business-rules-catalog.md#crm-br-618) |

Part 4

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-vis-155"></a>[GAP-VIS-155](#gap-vis-155) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-619](current-state/business-rules-catalog.md#crm-br-619) |
| <a id="trace-gap-vis-156"></a>[GAP-VIS-156](#gap-vis-156) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-620](current-state/business-rules-catalog.md#crm-br-620) |
| <a id="trace-gap-vis-157"></a>[GAP-VIS-157](#gap-vis-157) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-621](current-state/business-rules-catalog.md#crm-br-621) |
| <a id="trace-gap-vis-158"></a>[GAP-VIS-158](#gap-vis-158) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-622](current-state/business-rules-catalog.md#crm-br-622) |
| <a id="trace-gap-vis-159"></a>[GAP-VIS-159](#gap-vis-159) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-623](current-state/business-rules-catalog.md#crm-br-623) |
| <a id="trace-gap-vis-160"></a>[GAP-VIS-160](#gap-vis-160) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-624](current-state/business-rules-catalog.md#crm-br-624) |
| <a id="trace-gap-vis-161"></a>[GAP-VIS-161](#gap-vis-161) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-625](current-state/business-rules-catalog.md#crm-br-625) |
| <a id="trace-gap-vis-162"></a>[GAP-VIS-162](#gap-vis-162) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-626](current-state/business-rules-catalog.md#crm-br-626) |
| <a id="trace-gap-vis-163"></a>[GAP-VIS-163](#gap-vis-163) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-627](current-state/business-rules-catalog.md#crm-br-627) |
| <a id="trace-gap-vis-164"></a>[GAP-VIS-164](#gap-vis-164) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-628](current-state/business-rules-catalog.md#crm-br-628) |
| <a id="trace-gap-vis-165"></a>[GAP-VIS-165](#gap-vis-165) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-629](current-state/business-rules-catalog.md#crm-br-629) |
| <a id="trace-gap-vis-166"></a>[GAP-VIS-166](#gap-vis-166) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-630](current-state/business-rules-catalog.md#crm-br-630) |
| <a id="trace-gap-vis-167"></a>[GAP-VIS-167](#gap-vis-167) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-631](current-state/business-rules-catalog.md#crm-br-631) |
| <a id="trace-gap-vis-168"></a>[GAP-VIS-168](#gap-vis-168) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-632](current-state/business-rules-catalog.md#crm-br-632) |
| <a id="trace-gap-vis-169"></a>[GAP-VIS-169](#gap-vis-169) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-633](current-state/business-rules-catalog.md#crm-br-633) |
| <a id="trace-gap-vis-170"></a>[GAP-VIS-170](#gap-vis-170) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-634](current-state/business-rules-catalog.md#crm-br-634) |
| <a id="trace-gap-vis-171"></a>[GAP-VIS-171](#gap-vis-171) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-635](current-state/business-rules-catalog.md#crm-br-635) |
| <a id="trace-gap-vis-172"></a>[GAP-VIS-172](#gap-vis-172) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-636](current-state/business-rules-catalog.md#crm-br-636) |
| <a id="trace-gap-vis-173"></a>[GAP-VIS-173](#gap-vis-173) | [HLD-06](high-level-design.md#hld-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-741](current-state/business-rules-catalog.md#crm-br-741) |
| <a id="trace-gap-vis-174"></a>[GAP-VIS-174](#gap-vis-174) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-098](current-state/business-rules-catalog.md#crm-br-098) |
| <a id="trace-gap-vis-175"></a>[GAP-VIS-175](#gap-vis-175) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-43](target-integration-architecture.md#int-43) | [CRM-BR-478](current-state/business-rules-catalog.md#crm-br-478) |
| <a id="trace-gap-vis-176"></a>[GAP-VIS-176](#gap-vis-176) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-42](target-integration-architecture.md#int-42) | [CRM-BR-484](current-state/business-rules-catalog.md#crm-br-484) |
| <a id="trace-gap-vis-177"></a>[GAP-VIS-177](#gap-vis-177) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-42](target-integration-architecture.md#int-42) | [CRM-BR-485](current-state/business-rules-catalog.md#crm-br-485) |
| <a id="trace-gap-vis-178"></a>[GAP-VIS-178](#gap-vis-178) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-42](target-integration-architecture.md#int-42) | [CRM-BR-486](current-state/business-rules-catalog.md#crm-br-486) |
| <a id="trace-gap-vis-179"></a>[GAP-VIS-179](#gap-vis-179) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-42](target-integration-architecture.md#int-42) | [CRM-BR-487](current-state/business-rules-catalog.md#crm-br-487) |
| <a id="trace-gap-vis-180"></a>[GAP-VIS-180](#gap-vis-180) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-41](target-integration-architecture.md#int-41) | [CRM-BR-493](current-state/business-rules-catalog.md#crm-br-493) |
| <a id="trace-gap-vis-181"></a>[GAP-VIS-181](#gap-vis-181) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-41](target-integration-architecture.md#int-41) | [CRM-BR-494](current-state/business-rules-catalog.md#crm-br-494) |
| <a id="trace-gap-vis-182"></a>[GAP-VIS-182](#gap-vis-182) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-45](target-integration-architecture.md#int-45) | [CRM-BR-539](current-state/business-rules-catalog.md#crm-br-539) |
| <a id="trace-gap-vis-183"></a>[GAP-VIS-183](#gap-vis-183) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12); [INT-45](target-integration-architecture.md#int-45) | [CRM-BR-542](current-state/business-rules-catalog.md#crm-br-542) |
| <a id="trace-gap-vis-184"></a>[GAP-VIS-184](#gap-vis-184) | [INT-35](target-integration-architecture.md#int-35); [INT-41](target-integration-architecture.md#int-41) | See [GAP-VIS-032](#gap-vis-032) |
| <a id="trace-gap-vis-185"></a>[GAP-VIS-185](#gap-vis-185) | [INT-35](target-integration-architecture.md#int-35); [INT-41](target-integration-architecture.md#int-41) | See [GAP-VIS-033](#gap-vis-033) |
| <a id="trace-gap-vis-186"></a>[GAP-VIS-186](#gap-vis-186) | [INT-35](target-integration-architecture.md#int-35); [INT-41](target-integration-architecture.md#int-41) | See [GAP-VIS-034](#gap-vis-034) |
| <a id="trace-gap-vis-187"></a>[GAP-VIS-187](#gap-vis-187) | [INT-35](target-integration-architecture.md#int-35); [INT-41](target-integration-architecture.md#int-41) | See [GAP-VIS-035](#gap-vis-035) |
| <a id="trace-gap-vis-188"></a>[GAP-VIS-188](#gap-vis-188) | [INT-41](target-integration-architecture.md#int-41); [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | See [GAP-VIS-033](#gap-vis-033) |
| <a id="trace-gap-vis-189"></a>[GAP-VIS-189](#gap-vis-189) | [INT-35](target-integration-architecture.md#int-35); [INT-41](target-integration-architecture.md#int-41) | See [GAP-VIS-033](#gap-vis-033) |
| <a id="trace-gap-vis-190"></a>[GAP-VIS-190](#gap-vis-190) | [INT-23](target-integration-architecture.md#int-23); [ARC-03](target-state-architecture.md#sender-authority); [HLD-09](high-level-design.md#hld-09); [HLD-11](high-level-design.md#hld-11) | Not applicable |
| <a id="trace-gap-vis-191"></a>[GAP-VIS-191](#gap-vis-191) | [HLD-11](high-level-design.md#hld-11); [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | See [GAP-VIS-070](#gap-vis-070) |
| <a id="trace-gap-vis-192"></a>[GAP-VIS-192](#gap-vis-192) | [HLD-11](high-level-design.md#hld-11); [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | See [GAP-VIS-070](#gap-vis-070) |

<a id="trace-quote"></a>
#### Quotation handoff trace

Trace the legacy buyer, draft, confirmation, order, and project rules to the proposed handoff workflow and interface contracts.

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-quote-01"></a>[GAP-QUOTE-01](#gap-quote-01) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-111](current-state/business-rules-catalog.md#crm-br-111) |
| <a id="trace-gap-quote-02"></a>[GAP-QUOTE-02](#gap-quote-02) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-112](current-state/business-rules-catalog.md#crm-br-112) |
| <a id="trace-gap-quote-03"></a>[GAP-QUOTE-03](#gap-quote-03) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-113](current-state/business-rules-catalog.md#crm-br-113); [CRM-BR-647](current-state/business-rules-catalog.md#crm-br-647) |
| <a id="trace-gap-quote-04"></a>[GAP-QUOTE-04](#gap-quote-04) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-114](current-state/business-rules-catalog.md#crm-br-114) |
| <a id="trace-gap-quote-05"></a>[GAP-QUOTE-05](#gap-quote-05) | [HLD-10](high-level-design.md#hld-10); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-116](current-state/business-rules-catalog.md#crm-br-116) |
| <a id="trace-gap-quote-06"></a>[GAP-QUOTE-06](#gap-quote-06) | [HLD-10](high-level-design.md#hld-10); [INT-39](target-integration-architecture.md#int-39) | [CRM-BR-117](current-state/business-rules-catalog.md#crm-br-117) |
| <a id="trace-gap-quote-07"></a>[GAP-QUOTE-07](#gap-quote-07) | [HLD-10](high-level-design.md#hld-10); [INT-39](target-integration-architecture.md#int-39) | [CRM-BR-118](current-state/business-rules-catalog.md#crm-br-118) |
| <a id="trace-gap-quote-08"></a>[GAP-QUOTE-08](#gap-quote-08) | [HLD-10](high-level-design.md#hld-10); [INT-42](target-integration-architecture.md#int-42) | [CRM-BR-637](current-state/business-rules-catalog.md#crm-br-637) |
| <a id="trace-gap-quote-09"></a>[GAP-QUOTE-09](#gap-quote-09) | [HLD-10](high-level-design.md#hld-10); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-638](current-state/business-rules-catalog.md#crm-br-638) |
| <a id="trace-gap-quote-10"></a>[GAP-QUOTE-10](#gap-quote-10) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-639](current-state/business-rules-catalog.md#crm-br-639); [CRM-BR-649](current-state/business-rules-catalog.md#crm-br-649) |
| <a id="trace-gap-quote-11"></a>[GAP-QUOTE-11](#gap-quote-11) | [HLD-10](high-level-design.md#hld-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-642](current-state/business-rules-catalog.md#crm-br-642) |
| <a id="trace-gap-quote-12"></a>[GAP-QUOTE-12](#gap-quote-12) | [HLD-10](high-level-design.md#hld-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-643](current-state/business-rules-catalog.md#crm-br-643) |
| <a id="trace-gap-quote-13"></a>[GAP-QUOTE-13](#gap-quote-13) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-644](current-state/business-rules-catalog.md#crm-br-644) |
| <a id="trace-gap-quote-14"></a>[GAP-QUOTE-14](#gap-quote-14) | [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-645](current-state/business-rules-catalog.md#crm-br-645) |
| <a id="trace-gap-quote-15"></a>[GAP-QUOTE-15](#gap-quote-15) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-646](current-state/business-rules-catalog.md#crm-br-646) |
| <a id="trace-gap-quote-16"></a>[GAP-QUOTE-16](#gap-quote-16) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-648](current-state/business-rules-catalog.md#crm-br-648) |
| <a id="trace-gap-quote-17"></a>[GAP-QUOTE-17](#gap-quote-17) | [INT-39](target-integration-architecture.md#int-39); [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-06](#gap-quote-06); See [GAP-QUOTE-07](#gap-quote-07) |
| <a id="trace-gap-quote-18"></a>[GAP-QUOTE-18](#gap-quote-18) | [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-09](#gap-quote-09) |
| <a id="trace-gap-quote-19"></a>[GAP-QUOTE-19](#gap-quote-19) | [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-01](#gap-quote-01) |
| <a id="trace-gap-quote-20"></a>[GAP-QUOTE-20](#gap-quote-20) | [HLD-10](high-level-design.md#hld-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-641](current-state/business-rules-catalog.md#crm-br-641) |
| <a id="trace-gap-quote-21"></a>[GAP-QUOTE-21](#gap-quote-21) | [HLD-10](high-level-design.md#hld-10); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-115](current-state/business-rules-catalog.md#crm-br-115) |
| <a id="trace-gap-quote-22"></a>[GAP-QUOTE-22](#gap-quote-22) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-651](current-state/business-rules-catalog.md#crm-br-651) |
| <a id="trace-gap-quote-23"></a>[GAP-QUOTE-23](#gap-quote-23) | [HLD-10](high-level-design.md#hld-10) | [CRM-BR-640](current-state/business-rules-catalog.md#crm-br-640); [CRM-BR-650](current-state/business-rules-catalog.md#crm-br-650) |
| <a id="trace-gap-quote-24"></a>[GAP-QUOTE-24](#gap-quote-24) | [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-10](#gap-quote-10) |
| <a id="trace-gap-quote-25"></a>[GAP-QUOTE-25](#gap-quote-25) | [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-23](#gap-quote-23) |
| <a id="trace-gap-quote-26"></a>[GAP-QUOTE-26](#gap-quote-26) | [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-23](#gap-quote-23) |
| <a id="trace-gap-quote-27"></a>[GAP-QUOTE-27](#gap-quote-27) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-01](#gap-quote-01) |
| <a id="trace-gap-quote-28"></a>[GAP-QUOTE-28](#gap-quote-28) | [INT-17](target-integration-architecture.md#int-17); [HLD-10](high-level-design.md#hld-10); [HLD-12](high-level-design.md#hld-12) | See [GAP-QUOTE-05](#gap-quote-05) |
| <a id="trace-gap-quote-29"></a>[GAP-QUOTE-29](#gap-quote-29) | [INT-18](target-integration-architecture.md#int-18); [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-04](#gap-quote-04) |
| <a id="trace-gap-quote-30"></a>[GAP-QUOTE-30](#gap-quote-30) | [INT-19](target-integration-architecture.md#int-19); [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-03](#gap-quote-03) |
| <a id="trace-gap-quote-31"></a>[GAP-QUOTE-31](#gap-quote-31) | [INT-20](target-integration-architecture.md#int-20); [INT-39](target-integration-architecture.md#int-39) | See [GAP-QUOTE-06](#gap-quote-06); See [GAP-QUOTE-07](#gap-quote-07) |
| <a id="trace-gap-quote-32"></a>[GAP-QUOTE-32](#gap-quote-32) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-06](#gap-quote-06) |
| <a id="trace-gap-quote-33"></a>[GAP-QUOTE-33](#gap-quote-33) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-07](#gap-quote-07) |
| <a id="trace-gap-quote-34"></a>[GAP-QUOTE-34](#gap-quote-34) | [HLD-10](high-level-design.md#hld-10); [HLD-12](high-level-design.md#hld-12); [INT-63](target-integration-architecture.md#int-63); [INT-46](target-integration-architecture.md#int-46) | See [GAP-QUOTE-21](#gap-quote-21) |
| <a id="trace-gap-quote-35"></a>[GAP-QUOTE-35](#gap-quote-35) | [HLD-10](high-level-design.md#hld-10); [HLD-12](high-level-design.md#hld-12); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |

<a id="trace-act"></a>
#### Mail, activities and meetings trace

Use the catalog links to check legacy threading, notices, and follow-up against the proposed activity design and messaging interfaces.

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-act-01"></a>[GAP-ACT-01](#gap-act-01) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-119](current-state/business-rules-catalog.md#crm-br-119) |
| <a id="trace-gap-act-02"></a>[GAP-ACT-02](#gap-act-02) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-120](current-state/business-rules-catalog.md#crm-br-120) |
| <a id="trace-gap-act-03"></a>[GAP-ACT-03](#gap-act-03) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-121](current-state/business-rules-catalog.md#crm-br-121) |
| <a id="trace-gap-act-04"></a>[GAP-ACT-04](#gap-act-04) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-122](current-state/business-rules-catalog.md#crm-br-122) |
| <a id="trace-gap-act-05"></a>[GAP-ACT-05](#gap-act-05) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-123](current-state/business-rules-catalog.md#crm-br-123) |
| <a id="trace-gap-act-06"></a>[GAP-ACT-06](#gap-act-06) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-124](current-state/business-rules-catalog.md#crm-br-124) |
| <a id="trace-gap-act-07"></a>[GAP-ACT-07](#gap-act-07) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-125](current-state/business-rules-catalog.md#crm-br-125) |
| <a id="trace-gap-act-08"></a>[GAP-ACT-08](#gap-act-08) | [INT-10](target-integration-architecture.md#int-10); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-126](current-state/business-rules-catalog.md#crm-br-126) |
| <a id="trace-gap-act-09"></a>[GAP-ACT-09](#gap-act-09) | [INT-23](target-integration-architecture.md#int-23); [ARC-03](target-state-architecture.md#sender-authority); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-127](current-state/business-rules-catalog.md#crm-br-127) |
| <a id="trace-gap-act-10"></a>[GAP-ACT-10](#gap-act-10) | [INT-27](target-integration-architecture.md#int-27); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-128](current-state/business-rules-catalog.md#crm-br-128) |
| <a id="trace-gap-act-11"></a>[GAP-ACT-11](#gap-act-11) | [INT-22](target-integration-architecture.md#int-22); [INT-45](target-integration-architecture.md#int-45); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-129](current-state/business-rules-catalog.md#crm-br-129) |
| <a id="trace-gap-act-12"></a>[GAP-ACT-12](#gap-act-12) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-130](current-state/business-rules-catalog.md#crm-br-130) |
| <a id="trace-gap-act-13"></a>[GAP-ACT-13](#gap-act-13) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-652](current-state/business-rules-catalog.md#crm-br-652) |
| <a id="trace-gap-act-14"></a>[GAP-ACT-14](#gap-act-14) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-653](current-state/business-rules-catalog.md#crm-br-653) |
| <a id="trace-gap-act-15"></a>[GAP-ACT-15](#gap-act-15) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-654](current-state/business-rules-catalog.md#crm-br-654) |
| <a id="trace-gap-act-16"></a>[GAP-ACT-16](#gap-act-16) | [INT-33](target-integration-architecture.md#int-33); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-655](current-state/business-rules-catalog.md#crm-br-655) |
| <a id="trace-gap-act-17"></a>[GAP-ACT-17](#gap-act-17) | [INT-47](target-integration-architecture.md#int-47); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-656](current-state/business-rules-catalog.md#crm-br-656) |
| <a id="trace-gap-act-18"></a>[GAP-ACT-18](#gap-act-18) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-657](current-state/business-rules-catalog.md#crm-br-657) |
| <a id="trace-gap-act-19"></a>[GAP-ACT-19](#gap-act-19) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-658](current-state/business-rules-catalog.md#crm-br-658) |
| <a id="trace-gap-act-20"></a>[GAP-ACT-20](#gap-act-20) | [INT-27](target-integration-architecture.md#int-27); [ARC-03](target-state-architecture.md#sender-authority); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-659](current-state/business-rules-catalog.md#crm-br-659); [CRM-BR-660](current-state/business-rules-catalog.md#crm-br-660) |
| <a id="trace-gap-act-21"></a>[GAP-ACT-21](#gap-act-21) | [INT-09](target-integration-architecture.md#int-09); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-661](current-state/business-rules-catalog.md#crm-br-661) |
| <a id="trace-gap-act-22"></a>[GAP-ACT-22](#gap-act-22) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-662](current-state/business-rules-catalog.md#crm-br-662) |
| <a id="trace-gap-act-23"></a>[GAP-ACT-23](#gap-act-23) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-663](current-state/business-rules-catalog.md#crm-br-663) |
| <a id="trace-gap-act-24"></a>[GAP-ACT-24](#gap-act-24) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-664](current-state/business-rules-catalog.md#crm-br-664) |
| <a id="trace-gap-act-25"></a>[GAP-ACT-25](#gap-act-25) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-665](current-state/business-rules-catalog.md#crm-br-665) |
| <a id="trace-gap-act-26"></a>[GAP-ACT-26](#gap-act-26) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-666](current-state/business-rules-catalog.md#crm-br-666) |
| <a id="trace-gap-act-27"></a>[GAP-ACT-27](#gap-act-27) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-667](current-state/business-rules-catalog.md#crm-br-667) |
| <a id="trace-gap-act-28"></a>[GAP-ACT-28](#gap-act-28) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-668](current-state/business-rules-catalog.md#crm-br-668) |
| <a id="trace-gap-act-29"></a>[GAP-ACT-29](#gap-act-29) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-670](current-state/business-rules-catalog.md#crm-br-670) |
| <a id="trace-gap-act-30"></a>[GAP-ACT-30](#gap-act-30) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-671](current-state/business-rules-catalog.md#crm-br-671) |
| <a id="trace-gap-act-31"></a>[GAP-ACT-31](#gap-act-31) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-672](current-state/business-rules-catalog.md#crm-br-672) |
| <a id="trace-gap-act-32"></a>[GAP-ACT-32](#gap-act-32) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-673](current-state/business-rules-catalog.md#crm-br-673) |
| <a id="trace-gap-act-33"></a>[GAP-ACT-33](#gap-act-33) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-674](current-state/business-rules-catalog.md#crm-br-674) |
| <a id="trace-gap-act-34"></a>[GAP-ACT-34](#gap-act-34) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-675](current-state/business-rules-catalog.md#crm-br-675) |
| <a id="trace-gap-act-35"></a>[GAP-ACT-35](#gap-act-35) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-676](current-state/business-rules-catalog.md#crm-br-676) |
| <a id="trace-gap-act-36"></a>[GAP-ACT-36](#gap-act-36) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-677](current-state/business-rules-catalog.md#crm-br-677) |
| <a id="trace-gap-act-37"></a>[GAP-ACT-37](#gap-act-37) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-678](current-state/business-rules-catalog.md#crm-br-678) |
| <a id="trace-gap-act-38"></a>[GAP-ACT-38](#gap-act-38) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-679](current-state/business-rules-catalog.md#crm-br-679) |
| <a id="trace-gap-act-39"></a>[GAP-ACT-39](#gap-act-39) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-680](current-state/business-rules-catalog.md#crm-br-680) |
| <a id="trace-gap-act-40"></a>[GAP-ACT-40](#gap-act-40) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-681](current-state/business-rules-catalog.md#crm-br-681) |
| <a id="trace-gap-act-41"></a>[GAP-ACT-41](#gap-act-41) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-682](current-state/business-rules-catalog.md#crm-br-682) |
| <a id="trace-gap-act-42"></a>[GAP-ACT-42](#gap-act-42) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-683](current-state/business-rules-catalog.md#crm-br-683) |
| <a id="trace-gap-act-43"></a>[GAP-ACT-43](#gap-act-43) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-684](current-state/business-rules-catalog.md#crm-br-684) |
| <a id="trace-gap-act-44"></a>[GAP-ACT-44](#gap-act-44) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-685](current-state/business-rules-catalog.md#crm-br-685) |
| <a id="trace-gap-act-45"></a>[GAP-ACT-45](#gap-act-45) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-686](current-state/business-rules-catalog.md#crm-br-686) |
| <a id="trace-gap-act-46"></a>[GAP-ACT-46](#gap-act-46) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-687](current-state/business-rules-catalog.md#crm-br-687) |
| <a id="trace-gap-act-47"></a>[GAP-ACT-47](#gap-act-47) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-688](current-state/business-rules-catalog.md#crm-br-688) |
| <a id="trace-gap-act-48"></a>[GAP-ACT-48](#gap-act-48) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-689](current-state/business-rules-catalog.md#crm-br-689) |
| <a id="trace-gap-act-49"></a>[GAP-ACT-49](#gap-act-49) | [INT-10](target-integration-architecture.md#int-10); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-690](current-state/business-rules-catalog.md#crm-br-690) |
| <a id="trace-gap-act-50"></a>[GAP-ACT-50](#gap-act-50) | [INT-10](target-integration-architecture.md#int-10); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-691](current-state/business-rules-catalog.md#crm-br-691) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-act-51"></a>[GAP-ACT-51](#gap-act-51) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-692](current-state/business-rules-catalog.md#crm-br-692) |
| <a id="trace-gap-act-52"></a>[GAP-ACT-52](#gap-act-52) | [HLD-11](high-level-design.md#hld-11); [INT-04](target-integration-architecture.md#int-04) | [CRM-BR-693](current-state/business-rules-catalog.md#crm-br-693) |
| <a id="trace-gap-act-53"></a>[GAP-ACT-53](#gap-act-53) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-694](current-state/business-rules-catalog.md#crm-br-694) |
| <a id="trace-gap-act-54"></a>[GAP-ACT-54](#gap-act-54) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-695](current-state/business-rules-catalog.md#crm-br-695) |
| <a id="trace-gap-act-55"></a>[GAP-ACT-55](#gap-act-55) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-696](current-state/business-rules-catalog.md#crm-br-696) |
| <a id="trace-gap-act-56"></a>[GAP-ACT-56](#gap-act-56) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-697](current-state/business-rules-catalog.md#crm-br-697) |
| <a id="trace-gap-act-57"></a>[GAP-ACT-57](#gap-act-57) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-698](current-state/business-rules-catalog.md#crm-br-698) |
| <a id="trace-gap-act-58"></a>[GAP-ACT-58](#gap-act-58) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-699](current-state/business-rules-catalog.md#crm-br-699) |
| <a id="trace-gap-act-59"></a>[GAP-ACT-59](#gap-act-59) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-700](current-state/business-rules-catalog.md#crm-br-700) |
| <a id="trace-gap-act-60"></a>[GAP-ACT-60](#gap-act-60) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-701](current-state/business-rules-catalog.md#crm-br-701) |
| <a id="trace-gap-act-61"></a>[GAP-ACT-61](#gap-act-61) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-702](current-state/business-rules-catalog.md#crm-br-702) |
| <a id="trace-gap-act-62"></a>[GAP-ACT-62](#gap-act-62) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-703](current-state/business-rules-catalog.md#crm-br-703) |
| <a id="trace-gap-act-63"></a>[GAP-ACT-63](#gap-act-63) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-704](current-state/business-rules-catalog.md#crm-br-704) |
| <a id="trace-gap-act-64"></a>[GAP-ACT-64](#gap-act-64) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-705](current-state/business-rules-catalog.md#crm-br-705) |
| <a id="trace-gap-act-65"></a>[GAP-ACT-65](#gap-act-65) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-706](current-state/business-rules-catalog.md#crm-br-706) |
| <a id="trace-gap-act-66"></a>[GAP-ACT-66](#gap-act-66) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-707](current-state/business-rules-catalog.md#crm-br-707) |
| <a id="trace-gap-act-67"></a>[GAP-ACT-67](#gap-act-67) | [HLD-11](high-level-design.md#hld-11); [INT-45](target-integration-architecture.md#int-45) | [CRM-BR-708](current-state/business-rules-catalog.md#crm-br-708) |
| <a id="trace-gap-act-68"></a>[GAP-ACT-68](#gap-act-68) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-709](current-state/business-rules-catalog.md#crm-br-709) |
| <a id="trace-gap-act-69"></a>[GAP-ACT-69](#gap-act-69) | [HLD-11](high-level-design.md#hld-11); [INT-45](target-integration-architecture.md#int-45) | [CRM-BR-710](current-state/business-rules-catalog.md#crm-br-710) |
| <a id="trace-gap-act-70"></a>[GAP-ACT-70](#gap-act-70) | [HLD-11](high-level-design.md#hld-11); [INT-45](target-integration-architecture.md#int-45) | [CRM-BR-711](current-state/business-rules-catalog.md#crm-br-711) |
| <a id="trace-gap-act-71"></a>[GAP-ACT-71](#gap-act-71) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-712](current-state/business-rules-catalog.md#crm-br-712) |
| <a id="trace-gap-act-72"></a>[GAP-ACT-72](#gap-act-72) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-713](current-state/business-rules-catalog.md#crm-br-713) |
| <a id="trace-gap-act-73"></a>[GAP-ACT-73](#gap-act-73) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-714](current-state/business-rules-catalog.md#crm-br-714) |
| <a id="trace-gap-act-74"></a>[GAP-ACT-74](#gap-act-74) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-715](current-state/business-rules-catalog.md#crm-br-715) |
| <a id="trace-gap-act-75"></a>[GAP-ACT-75](#gap-act-75) | [INT-27](target-integration-architecture.md#int-27); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-718](current-state/business-rules-catalog.md#crm-br-718) |
| <a id="trace-gap-act-76"></a>[GAP-ACT-76](#gap-act-76) | [INT-22](target-integration-architecture.md#int-22); [INT-45](target-integration-architecture.md#int-45); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-719](current-state/business-rules-catalog.md#crm-br-719) |
| <a id="trace-gap-act-77"></a>[GAP-ACT-77](#gap-act-77) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-721](current-state/business-rules-catalog.md#crm-br-721) |
| <a id="trace-gap-act-78"></a>[GAP-ACT-78](#gap-act-78) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-722](current-state/business-rules-catalog.md#crm-br-722) |
| <a id="trace-gap-act-79"></a>[GAP-ACT-79](#gap-act-79) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-723](current-state/business-rules-catalog.md#crm-br-723) |
| <a id="trace-gap-act-80"></a>[GAP-ACT-80](#gap-act-80) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-724](current-state/business-rules-catalog.md#crm-br-724) |
| <a id="trace-gap-act-81"></a>[GAP-ACT-81](#gap-act-81) | [ARC-03](target-state-architecture.md#arc-03); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-730](current-state/business-rules-catalog.md#crm-br-730) |
| <a id="trace-gap-act-82"></a>[GAP-ACT-82](#gap-act-82) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-731](current-state/business-rules-catalog.md#crm-br-731) |
| <a id="trace-gap-act-83"></a>[GAP-ACT-83](#gap-act-83) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-732](current-state/business-rules-catalog.md#crm-br-732) |
| <a id="trace-gap-act-84"></a>[GAP-ACT-84](#gap-act-84) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-733](current-state/business-rules-catalog.md#crm-br-733) |
| <a id="trace-gap-act-85"></a>[GAP-ACT-85](#gap-act-85) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-734](current-state/business-rules-catalog.md#crm-br-734) |
| <a id="trace-gap-act-86"></a>[GAP-ACT-86](#gap-act-86) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-735](current-state/business-rules-catalog.md#crm-br-735) |
| <a id="trace-gap-act-87"></a>[GAP-ACT-87](#gap-act-87) | [INT-23](target-integration-architecture.md#int-23); [ARC-03](target-state-architecture.md#sender-authority); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-716](current-state/business-rules-catalog.md#crm-br-716) |
| <a id="trace-gap-act-88"></a>[GAP-ACT-88](#gap-act-88) | [INT-27](target-integration-architecture.md#int-27); [ARC-03](target-state-architecture.md#sender-authority); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-717](current-state/business-rules-catalog.md#crm-br-717) |
| <a id="trace-gap-act-89"></a>[GAP-ACT-89](#gap-act-89) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-669](current-state/business-rules-catalog.md#crm-br-669) |
| <a id="trace-gap-act-90"></a>[GAP-ACT-90](#gap-act-90) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | See [GAP-ACT-02](#gap-act-02) |
| <a id="trace-gap-act-95"></a>[GAP-ACT-95](#gap-act-95) | [INT-22](target-integration-architecture.md#int-22); [INT-45](target-integration-architecture.md#int-45); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-720](current-state/business-rules-catalog.md#crm-br-720) |
| <a id="trace-gap-act-96"></a>[GAP-ACT-96](#gap-act-96) | [INT-21](target-integration-architecture.md#int-21); [INT-45](target-integration-architecture.md#int-45) | See [GAP-ACT-11](#gap-act-11) |
| <a id="trace-gap-act-97"></a>[GAP-ACT-97](#gap-act-97) | [INT-26](target-integration-architecture.md#int-26); [ARC-03](target-state-architecture.md#arc-03) | See [GAP-ACT-81](#gap-act-81) |
| <a id="trace-gap-act-98"></a>[GAP-ACT-98](#gap-act-98) | [INT-36](target-integration-architecture.md#int-36); [INT-47](target-integration-architecture.md#int-47) | See [GAP-ACT-17](#gap-act-17) |

<a id="trace-plat"></a>
#### Platform and uncataloged trace

The rule column distinguishes uncataloged legacy behavior from target-only choices; the design links show where each is addressed.

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-plat-01"></a>[GAP-PLAT-01](#gap-plat-01) | [INT-04](target-integration-architecture.md#int-04); [HLD-11](high-level-design.md#hld-11) | Uncataloged |
| <a id="trace-gap-plat-02"></a>[GAP-PLAT-02](#gap-plat-02) | [INT-31](target-integration-architecture.md#int-31); [HLD-13](high-level-design.md#hld-13) | Uncataloged |
| <a id="trace-gap-plat-03"></a>[GAP-PLAT-03](#gap-plat-03) | [INT-04](target-integration-architecture.md#int-04); [HLD-11](high-level-design.md#hld-11) | Not applicable |
| <a id="trace-gap-plat-04"></a>[GAP-PLAT-04](#gap-plat-04) | [ARC-01](target-state-architecture.md#arc-01); [HLD-09](high-level-design.md#hld-09) | Not applicable |
| <a id="trace-gap-plat-05"></a>[GAP-PLAT-05](#gap-plat-05) | [ARC-01](target-state-architecture.md#arc-01); [ARC-05](target-state-architecture.md#arc-05) | Not applicable |
| <a id="trace-gap-plat-06"></a>[GAP-PLAT-06](#gap-plat-06) | [ARC-05](target-state-architecture.md#arc-05); [HLD-09](high-level-design.md#hld-09) | Not applicable |
| <a id="trace-gap-plat-07"></a>[GAP-PLAT-07](#gap-plat-07) | [ARC-04](target-state-architecture.md#arc-04); [HLD-10](high-level-design.md#hld-10); [INT-37](target-integration-architecture.md#int-37); [INT-38](target-integration-architecture.md#int-38); [INT-39](target-integration-architecture.md#int-39) | Not applicable |
| <a id="trace-gap-plat-08"></a>[GAP-PLAT-08](#gap-plat-08) | [INT-26](target-integration-architecture.md#int-26); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Not applicable |
| <a id="trace-gap-plat-09"></a>[GAP-PLAT-09](#gap-plat-09) | [INT-15](target-integration-architecture.md#int-15); [INT-16](target-integration-architecture.md#int-16); [INT-17](target-integration-architecture.md#int-17); [INT-18](target-integration-architecture.md#int-18); [INT-19](target-integration-architecture.md#int-19); [INT-20](target-integration-architecture.md#int-20); [HLD-09](high-level-design.md#hld-09) | Not applicable |
| <a id="trace-gap-plat-10"></a>[GAP-PLAT-10](#gap-plat-10) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10); [INT-15](target-integration-architecture.md#int-15) | Not applicable |
| <a id="trace-gap-plat-11"></a>[GAP-PLAT-11](#gap-plat-11) | [ARC-06](target-state-architecture.md#arc-06); [ARC-02](target-state-architecture.md#arc-02); [ARC-05](target-state-architecture.md#arc-05) | Not applicable |
| <a id="trace-gap-plat-12"></a>[GAP-PLAT-12](#gap-plat-12) | [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08) | Not applicable |
| <a id="trace-gap-plat-13"></a>[GAP-PLAT-13](#gap-plat-13) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | Not applicable |
| <a id="trace-gap-plat-14"></a>[GAP-PLAT-14](#gap-plat-14) | [HLD-07](high-level-design.md#hld-07); [HLD-11](high-level-design.md#hld-11) | Not applicable |
| <a id="trace-gap-plat-15"></a>[GAP-PLAT-15](#gap-plat-15) | [ARC-04](target-state-architecture.md#arc-04); [ARC-06](target-state-architecture.md#arc-06); [INT-05](target-integration-architecture.md#int-05); [INT-06](target-integration-architecture.md#int-06); [INT-07](target-integration-architecture.md#int-07); [INT-21](target-integration-architecture.md#int-21); [INT-26](target-integration-architecture.md#int-26) | Not applicable |
| <a id="trace-gap-plat-16"></a>[GAP-PLAT-16](#gap-plat-16) | [HLD-10](high-level-design.md#hld-10) | Not applicable |
| <a id="trace-gap-plat-17"></a>[GAP-PLAT-17](#gap-plat-17) | [HLD-10](high-level-design.md#hld-10); [HLD-12](high-level-design.md#hld-12) | Not applicable |
| <a id="trace-gap-plat-18"></a>[GAP-PLAT-18](#gap-plat-18) | [INT-37](target-integration-architecture.md#int-37); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-19"></a>[GAP-PLAT-19](#gap-plat-19) | [ARC-02](target-state-architecture.md#arc-02); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06); [INT-39](target-integration-architecture.md#int-39) | Uncataloged |
| <a id="trace-gap-plat-20"></a>[GAP-PLAT-20](#gap-plat-20) | [INT-40](target-integration-architecture.md#int-40); [ARC-02](target-state-architecture.md#arc-02) | Not applicable |
| <a id="trace-gap-plat-21"></a>[GAP-PLAT-21](#gap-plat-21) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-22"></a>[GAP-PLAT-22](#gap-plat-22) | [INT-48](target-integration-architecture.md#int-48); [HLD-10](high-level-design.md#hld-10); [ARC-02](target-state-architecture.md#arc-02); [INT-38](target-integration-architecture.md#int-38) | Not applicable |
| <a id="trace-gap-plat-23"></a>[GAP-PLAT-23](#gap-plat-23) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-24"></a>[GAP-PLAT-24](#gap-plat-24) | [INT-01](target-integration-architecture.md#int-01); [ARC-02](target-state-architecture.md#arc-02) | Uncataloged |
| <a id="trace-gap-plat-25"></a>[GAP-PLAT-25](#gap-plat-25) | [INT-44](target-integration-architecture.md#int-44); [ARC-02](target-state-architecture.md#arc-02) | Not applicable |
| <a id="trace-gap-plat-26"></a>[GAP-PLAT-26](#gap-plat-26) | [INT-41](target-integration-architecture.md#int-41); [ARC-02](target-state-architecture.md#arc-02) | Not applicable |
| <a id="trace-gap-plat-27"></a>[GAP-PLAT-27](#gap-plat-27) | [INT-42](target-integration-architecture.md#int-42); [ARC-02](target-state-architecture.md#arc-02) | Not applicable |
| <a id="trace-gap-plat-28"></a>[GAP-PLAT-28](#gap-plat-28) | [INT-43](target-integration-architecture.md#int-43); [ARC-02](target-state-architecture.md#arc-02) | Not applicable |
| <a id="trace-gap-plat-29"></a>[GAP-PLAT-29](#gap-plat-29) | [INT-45](target-integration-architecture.md#int-45); [ARC-03](target-state-architecture.md#sender-authority); [ARC-02](target-state-architecture.md#arc-02) | Not applicable |
| <a id="trace-gap-plat-30"></a>[GAP-PLAT-30](#gap-plat-30) | [INT-45](target-integration-architecture.md#int-45); [ARC-03](target-state-architecture.md#sender-authority); [ARC-02](target-state-architecture.md#arc-02) | Uncataloged |
| <a id="trace-gap-plat-31"></a>[GAP-PLAT-31](#gap-plat-31) | [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-32"></a>[GAP-PLAT-32](#gap-plat-32) | [INT-46](target-integration-architecture.md#int-46); [ARC-03](target-state-architecture.md#arc-03) | Uncataloged |
| <a id="trace-gap-plat-33"></a>[GAP-PLAT-33](#gap-plat-33) | [ARC-03](target-state-architecture.md#arc-03); [HLD-12](high-level-design.md#hld-12) | Not applicable |
| <a id="trace-gap-plat-34"></a>[GAP-PLAT-34](#gap-plat-34) | [INT-10](target-integration-architecture.md#int-10); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-35"></a>[GAP-PLAT-35](#gap-plat-35) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-36"></a>[GAP-PLAT-36](#gap-plat-36) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-37"></a>[GAP-PLAT-37](#gap-plat-37) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06); [INT-02](target-integration-architecture.md#int-02) | Uncataloged |
| <a id="trace-gap-plat-38"></a>[GAP-PLAT-38](#gap-plat-38) | [ARC-06](target-state-architecture.md#arc-06); [HLD-09](high-level-design.md#hld-09) | Uncataloged |
| <a id="trace-gap-plat-39"></a>[GAP-PLAT-39](#gap-plat-39) | [ARC-06](target-state-architecture.md#arc-06); [INT-31](target-integration-architecture.md#int-31) | Uncataloged |
| <a id="trace-gap-plat-40"></a>[GAP-PLAT-40](#gap-plat-40) | [ARC-06](target-state-architecture.md#arc-06); [ARC-05](target-state-architecture.md#arc-05) | Uncataloged |
| <a id="trace-gap-plat-41"></a>[GAP-PLAT-41](#gap-plat-41) | [ARC-06](target-state-architecture.md#arc-06); [ARC-05](target-state-architecture.md#arc-05) | Uncataloged |
| <a id="trace-gap-plat-42"></a>[GAP-PLAT-42](#gap-plat-42) | [ARC-06](target-state-architecture.md#arc-06); [HLD-12](high-level-design.md#hld-12) | Uncataloged |
| <a id="trace-gap-plat-43"></a>[GAP-PLAT-43](#gap-plat-43) | [INT-47](target-integration-architecture.md#int-47); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-44"></a>[GAP-PLAT-44](#gap-plat-44) | [ARC-06](target-state-architecture.md#arc-06) | Not applicable |
| <a id="trace-gap-plat-45"></a>[GAP-PLAT-45](#gap-plat-45) | [ARC-06](target-state-architecture.md#arc-06); [ARC-05](target-state-architecture.md#arc-05) | Not applicable |
| <a id="trace-gap-plat-46"></a>[GAP-PLAT-46](#gap-plat-46) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-47"></a>[GAP-PLAT-47](#gap-plat-47) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-48"></a>[GAP-PLAT-48](#gap-plat-48) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-49"></a>[GAP-PLAT-49](#gap-plat-49) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-50"></a>[GAP-PLAT-50](#gap-plat-50) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-plat-51"></a>[GAP-PLAT-51](#gap-plat-51) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-52"></a>[GAP-PLAT-52](#gap-plat-52) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-53"></a>[GAP-PLAT-53](#gap-plat-53) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-54"></a>[GAP-PLAT-54](#gap-plat-54) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-55"></a>[GAP-PLAT-55](#gap-plat-55) | [ARC-06](target-state-architecture.md#arc-06) | Not applicable |
| <a id="trace-gap-plat-56"></a>[GAP-PLAT-56](#gap-plat-56) | [INT-38](target-integration-architecture.md#int-38); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-57"></a>[GAP-PLAT-57](#gap-plat-57) | [ARC-06](target-state-architecture.md#arc-06) | Not applicable |
| <a id="trace-gap-plat-58"></a>[GAP-PLAT-58](#gap-plat-58) | [HLD-09](high-level-design.md#hld-09); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-59"></a>[GAP-PLAT-59](#gap-plat-59) | [INT-41](target-integration-architecture.md#int-41); [HLD-09](high-level-design.md#hld-09) | Not applicable |
| <a id="trace-gap-plat-60"></a>[GAP-PLAT-60](#gap-plat-60) | [ARC-06](target-state-architecture.md#arc-06) | Not applicable |
| <a id="trace-gap-plat-61"></a>[GAP-PLAT-61](#gap-plat-61) | [ARC-06](target-state-architecture.md#arc-06); [ARC-05](target-state-architecture.md#arc-05) | Not applicable |
| <a id="trace-gap-plat-62"></a>[GAP-PLAT-62](#gap-plat-62) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-63"></a>[GAP-PLAT-63](#gap-plat-63) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-64"></a>[GAP-PLAT-64](#gap-plat-64) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-65"></a>[GAP-PLAT-65](#gap-plat-65) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-66"></a>[GAP-PLAT-66](#gap-plat-66) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-67"></a>[GAP-PLAT-67](#gap-plat-67) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-68"></a>[GAP-PLAT-68](#gap-plat-68) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-69"></a>[GAP-PLAT-69](#gap-plat-69) | [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-70"></a>[GAP-PLAT-70](#gap-plat-70) | [ARC-02](target-state-architecture.md#arc-02); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-71"></a>[GAP-PLAT-71](#gap-plat-71) | [ARC-02](target-state-architecture.md#arc-02); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-72"></a>[GAP-PLAT-72](#gap-plat-72) | [ARC-02](target-state-architecture.md#arc-02); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-73"></a>[GAP-PLAT-73](#gap-plat-73) | [ARC-02](target-state-architecture.md#arc-02); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-74"></a>[GAP-PLAT-74](#gap-plat-74) | [ARC-02](target-state-architecture.md#arc-02); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-75"></a>[GAP-PLAT-75](#gap-plat-75) | [INT-02](target-integration-architecture.md#int-02); [INT-45](target-integration-architecture.md#int-45); [HLD-11](high-level-design.md#hld-11) | Not applicable |
| <a id="trace-gap-plat-77"></a>[GAP-PLAT-77](#gap-plat-77) | [ARC-02](target-state-architecture.md#arc-02); [HLD-09](high-level-design.md#hld-09); [INT-42](target-integration-architecture.md#int-42) | Uncataloged |
| <a id="trace-gap-plat-78"></a>[GAP-PLAT-78](#gap-plat-78) | [ARC-02](target-state-architecture.md#arc-02); [HLD-09](high-level-design.md#hld-09); [INT-43](target-integration-architecture.md#int-43) | Uncataloged |
| <a id="trace-gap-plat-79"></a>[GAP-PLAT-79](#gap-plat-79) | [ARC-06](target-state-architecture.md#arc-06); [ARC-05](target-state-architecture.md#arc-05) | Not applicable |
| <a id="trace-gap-plat-100"></a>[GAP-PLAT-100](#gap-plat-100) | [INT-16](target-integration-architecture.md#int-16); [INT-15](target-integration-architecture.md#int-15); [INT-17](target-integration-architecture.md#int-17); [INT-18](target-integration-architecture.md#int-18); [INT-19](target-integration-architecture.md#int-19); [INT-20](target-integration-architecture.md#int-20); [ARC-04](target-state-architecture.md#arc-04) | Not applicable |
| <a id="trace-gap-plat-101"></a>[GAP-PLAT-101](#gap-plat-101) | [ARC-04](target-state-architecture.md#arc-04); [HLD-09](high-level-design.md#hld-09); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-102"></a>[GAP-PLAT-102](#gap-plat-102) | [INT-64](target-integration-architecture.md#int-64); [HLD-10](high-level-design.md#hld-10); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-103"></a>[GAP-PLAT-103](#gap-plat-103) | [INT-37](target-integration-architecture.md#int-37); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-104"></a>[GAP-PLAT-104](#gap-plat-104) | [INT-37](target-integration-architecture.md#int-37); [HLD-10](high-level-design.md#hld-10); [INT-38](target-integration-architecture.md#int-38) | Not applicable |
| <a id="trace-gap-plat-105"></a>[GAP-PLAT-105](#gap-plat-105) | [INT-39](target-integration-architecture.md#int-39); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-106"></a>[GAP-PLAT-106](#gap-plat-106) | [INT-39](target-integration-architecture.md#int-39); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-107"></a>[GAP-PLAT-107](#gap-plat-107) | [INT-39](target-integration-architecture.md#int-39); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-108"></a>[GAP-PLAT-108](#gap-plat-108) | [INT-40](target-integration-architecture.md#int-40); [ARC-02](target-state-architecture.md#arc-02) | Not applicable |
| <a id="trace-gap-plat-109"></a>[GAP-PLAT-109](#gap-plat-109) | [INT-40](target-integration-architecture.md#int-40); [ARC-02](target-state-architecture.md#arc-02) | Not applicable |
| <a id="trace-gap-plat-110"></a>[GAP-PLAT-110](#gap-plat-110) | [INT-62](target-integration-architecture.md#int-62); [ARC-02](target-state-architecture.md#arc-02); [ARC-06](target-state-architecture.md#arc-06) | Not applicable |
| <a id="trace-gap-plat-111"></a>[GAP-PLAT-111](#gap-plat-111) | [INT-63](target-integration-architecture.md#int-63); [HLD-10](high-level-design.md#hld-10); [HLD-12](high-level-design.md#hld-12) | Not applicable |
| <a id="trace-gap-plat-112"></a>[GAP-PLAT-112](#gap-plat-112) | [ARC-06](target-state-architecture.md#arc-06); [ARC-02](target-state-architecture.md#arc-02); [ARC-03](target-state-architecture.md#arc-03); [HLD-10](high-level-design.md#hld-10) | Uncataloged |
| <a id="trace-gap-plat-113"></a>[GAP-PLAT-113](#gap-plat-113) | [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-114"></a>[GAP-PLAT-114](#gap-plat-114) | [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-115"></a>[GAP-PLAT-115](#gap-plat-115) | [ARC-06](target-state-architecture.md#arc-06); [ARC-02](target-state-architecture.md#arc-02); [ARC-03](target-state-architecture.md#arc-03) | Uncataloged |
| <a id="trace-gap-plat-116"></a>[GAP-PLAT-116](#gap-plat-116) | [ARC-06](target-state-architecture.md#arc-06); [ARC-03](target-state-architecture.md#arc-03); [ARC-02](target-state-architecture.md#arc-02) | Uncataloged |
| <a id="trace-gap-plat-117"></a>[GAP-PLAT-117](#gap-plat-117) | [INT-38](target-integration-architecture.md#int-38); [INT-48](target-integration-architecture.md#int-48); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| <a id="trace-gap-plat-118"></a>[GAP-PLAT-118](#gap-plat-118) | [INT-65](target-integration-architecture.md#int-65); [ARC-03](target-state-architecture.md#arc-03) | Uncataloged |
| <a id="trace-gap-plat-120"></a>[GAP-PLAT-120](#gap-plat-120) | [HLD-10](high-level-design.md#hld-10); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-121"></a>[GAP-PLAT-121](#gap-plat-121) | [HLD-10](high-level-design.md#hld-10); [ARC-03](target-state-architecture.md#arc-03); [ARC-06](target-state-architecture.md#arc-06) | Uncataloged |
| <a id="trace-gap-plat-122"></a>[GAP-PLAT-122](#gap-plat-122) | [ARC-03](target-state-architecture.md#arc-03); [HLD-10](high-level-design.md#hld-10) | Not applicable |

Part 3

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| <a id="trace-gap-plat-127"></a>[GAP-PLAT-127](#gap-plat-127) | [INT-65](target-integration-architecture.md#int-65) | Uncataloged |
| <a id="trace-gap-plat-128"></a>[GAP-PLAT-128](#gap-plat-128) | [ARC-06](target-state-architecture.md#dec-04-quote-links) | Uncataloged |

### Baseline and evidence limits

**Recorded behavior.** The [catalog](current-state/business-rules-catalog.md) and its [rule inventory](current-state/business-rules-catalog.csv) describe Odoo 20.0 at `ee8c13eaa57177845e36b2aee2d8717d013310dd`. Catalog IDs lead to conditions, exceptions and source locators (`path::Symbol::Lx-Ly`). A configured or installed branch is conditional; shipped defaults do not establish a deployment. The prior project guide ([`blitzy/documentation/Project Guide - cb0b789d-33c2-482b-aa88-c6a3760c9c62.md::Critical Unresolved Issues::L31-L39`; `blitzy/documentation/Project Guide - cb0b789d-33c2-482b-aa88-c6a3760c9c62.md::Summary & Recommendations::L196-L202`](../blitzy/documentation/Project%20Guide%20-%20cb0b789d-33c2-482b-aa88-c6a3760c9c62.md)) gives review context, not approval.

**Uncertainty carried forward.** The [ten classification and wording issues](current-state/business-rules-catalog.md#issues-for-owner-review), 31 policy flags and 609 missing-evidence questions remain visible through the CSV. In particular, **Link to matching customers** ([GAP-CONV-06](#gap-conv-06)), **Even if assigned** ([GAP-CONV-12](#gap-conv-12)) and **Notify Recipients** ([GAP-ACT-79](#gap-act-79)) ship off despite default-enforced labels. [GAP-VIS-010](#gap-vis-010) keeps the deployed automation rule Unverified, with the Security and Access Owner deciding and the CRM System Administrator supplying definitions and bindings under [INP-03](target-state-architecture.md#inp-03).

**Evidence conflict reconciliation.** The [catalog's validation summary](current-state/business-rules-catalog.md#catalog-and-register-checks) reports 37 conflict notes. Its evidence tables contain 32 explicit `Conflicting source` notes across 31 rules; those rules can be traced to their primary gap rows. The five unidentified notes remain pending reconciliation by the CRM System Administrator with the relevant rule owners; the aggregate does not identify any further notes or rule IDs.

**Quotation conflict.** [GAP-QUOTE-01](#gap-quote-01) follows the catalog and `addons/sale_crm/models/crm_lead.py::CrmLead.action_new_quotation::L35-L39`: the action opens a form for one opportunity without creating an order or closing the opportunity. The module description (`addons/sale_crm/__manifest__.py::description::L7-L12`) instead describes batch generation and closing the case. The gap stays pending with the Sales Order Process Owner. The [DEC-04 platform evidence](target-state-architecture.md#dec-04-platform-evidence) explains why Salesforce Quotes or Revenue Management would also move product and price data.

**Salesforce references.** Research baseline: Winter ’27, API 68.0; verification date 2026-12-25. Product documentation informs the design, not what the customer has bought or configured:

- [Convert leads](https://help.salesforce.com/s/articleView?id=sf.leads_convert.htm&language=en_US&type=5), [conversion considerations](https://help.salesforce.com/s/articleView?id=leads_notes.htm&language=en_US&type=5), [Lead fields](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/v68.0/object-lead.html) and [Opportunity fields](https://help.salesforce.com/s/articleView?id=sales.opp_fields.htm&language=en_US&type=5) support the required-data and lifecycle comparisons and the opportunity forecast calculation. [Salesforce Help 000385450](https://help.salesforce.com/s/articleView?id=000385450&language=en_US&type=1) documents that conversion does not transfer the Lead’s Chatter feed; that statement is separate from the handling of activities, files and follows.
- [Queues](https://help.salesforce.com/s/articleView?id=queues_overview.htm&language=en_US&type=0), [round-robin Flow](https://help.salesforce.com/s/articleView?id=platform.automate_flow_build_example_route_leads_round_robin.htm&language=en_US&type=5), [lead merge](https://help.salesforce.com/s/articleView?id=leads_merge_lex.htm&language=en_US&type=5) and [supported Apex merge objects](https://developer.salesforce.com/docs/platform/apex-ref/references/apex-ref/v68.0/apex-methods-system-database.html) bound routing and duplicate handling.
- [Sharing model](https://help.salesforce.com/s/articleView?id=sf.managing_the_sharing_model.htm&language=en_US&type=0), [restriction rules](https://help.salesforce.com/s/articleView?id=platform.security_restriction_rule.htm&language=en_US&type=5) and [sharing editions](https://help.salesforce.com/s/articleView?id=sf.security_sharing_rule_considerations.htm&language=en_US&type=5) frame isolation.
- [Salesforce Quotes](https://help.salesforce.com/s/articleView?id=quotes_overview.htm&language=en_US&type=5), [Web-to-Lead attachments](https://help.salesforce.com/s/articleView?id=000332973&language=en_US&type=1) and [Email Services](https://help.salesforce.com/s/articleView?id=code_email_services_overview.htm&language=en_US&type=5) explain the principal integration alternatives.

### How the counts were derived

Each CSV row contributes once to disposition, fit and status. A direct fit is both Keep and Standard; all other rows count as material. Active-rule counts use the 730 IDs in the catalog CSV, not the number of gap rows. Primary rows assign real rule IDs once. 50 cross-reference rows (`See`) reuse primary assignments without recounting their IDs; 52 rows are `Uncataloged` and 53 are `Not applicable` to the legacy inventory. The appendix shows primary design references first and preserves companion references in CSV order. The 463 decommissioning rows are counted once each by the literal `Blocks decommissioning:` segment; a row can qualify without blocking implementation.

### Assumptions and open decisions

**Scope and proposed design.** Complete Odoo retirement is the final-state assumption, not approval of a product, a retirement decision or a shutdown date. Where use is unconfirmed, validate it by tenant, company and owner. During any accepted transition all temporary Odoo paths end by [GATE-05](target-state-architecture.md#gate-05). The [retirement records](target-state-architecture.md#proposed-retirement-records) define the use, consumers, data disposition and sign-off required before retirement. Keep, Change and Retire are recommendations; Pending review is a disposition or fit awaiting evidence or an owner decision. A row is Pending when either field reads Pending review, otherwise Proposed. A design link identifies the proposal; it does not close an open decision. Uncataloged rows remain pending catalog and business-owner review.

**Unverified expectations and open decisions.** Salesforce edition, licences and limits in this org ([INP-01](target-state-architecture.md#inp-01)), deployment settings and history ([INP-03](target-state-architecture.md#inp-03), [INP-04](target-state-architecture.md#inp-04), [INP-05](target-state-architecture.md#inp-05)), company sharing and access ([INP-06](target-state-architecture.md#inp-06)) and quotation practice ([INP-10](target-state-architecture.md#inp-10)) are unverified. Use the [estate inputs](target-state-architecture.md#input-register) for tenancy, finance, open work, legal holds, routes and contract obligations; their absence does not authorize retirement. Whether Salesforce retains an Opportunity's existing close date on reopening without custom behavior remains unverified ([GAP-OUTC-08](#gap-outc-08)). Checking native behavior during permitted target validation is nonblocking because the proposed [reopening workflow](high-level-design.md#hld-03) requires the user to confirm the close date explicitly either way. See the [decision and approver register](target-state-architecture.md#key-decisions) and [input-to-approver routing](target-state-architecture.md#input-routing) for all remaining decisions and suppliers.

For target boundaries, workflows and interface contracts, see the [target architecture](target-state-architecture.md), [high-level design](high-level-design.md) and [integration architecture](target-integration-architecture.md), respectively. [Download the CSV assessment](current-to-future-state-gap-analysis.csv) for the source of the dispositions, fits, statuses and grouped rules, as well as the evidence, rationale, risks and future acceptance checks behind the tables.
