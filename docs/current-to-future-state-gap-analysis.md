# Current-to-future-state gap analysis

## Executive summary

This assessment traces 730 Odoo rules from lead capture through quotation handoff, including the connected systems that affect those workflows. The largest proposed changes are one-way conversion, simpler assignment, company-scoped access and a quotation request to retained Odoo Sales rather than a shared CRM record. The [CSV assessment](current-to-future-state-gap-analysis.csv) contains 641 decisions: 12 Keep, 76 Change, 23 Retire and 530 Pending review. Delivery fits are 15 Standard, 62 Configure, 5 Custom, 27 Retain/Integrate and 532 Pending review. Status is 100 Proposed and 541 Pending; no choice or retirement is approved. The evidence covers shipped behavior and documented product capabilities, not customer configuration, use or entitlements.

## Material differences and business impacts

A gap is material unless it is both Keep and Standard. These changes most affect how teams work and what they must approve.

| Decision | Consequence and alternative |
| --- | --- |
| One-way conversion and required data ([GAP-CONV-02](#gap-conv-02), [GAP-LEAD-072](#gap-lead-072)) | The Lead would close and link to new or existing records; keeping one mutable record would give up standard conversion. Intake would save missing last name or Company as `Not provided`; sellers must complete them before conversion. An opportunity needs a name, stage and close date. |
| Ownership and routing ([GAP-LEAD-020](#gap-lead-020), [GAP-ASGN-09](#gap-asgn-09), [GAP-ASGN-10](#gap-asgn-10), [GAP-ASGN-36](#gap-asgn-36)) | Only leads can wait in queues. Opportunities need a user; round robin would neither weight capacity, merge duplicates nor convert leads. Custom routing could preserve those effects at higher cost. The legacy scheduled job ships off. |
| Duplicates and outcomes ([GAP-DUPE-03](#gap-dupe-03), [GAP-DUPE-15](#gap-dupe-15), [GAP-OUTC-07](#gap-outc-07)) | Close and link duplicate deals manually rather than build a merge with survivor risk. Standard lead merge takes up to three per pass. Closed Lost would remain visible with a reason instead of archiving; leads would be Disqualified. |
| Company isolation ([GAP-VIS-002](#gap-vis-002), [GAP-PLAT-04](#gap-plat-04)) | Selling company alone cannot deny access that sharing grants. A single org requires proof across access paths or written risk acceptance; separate orgs isolate with separate administration and reporting. |
| Buyer identity and draft ([GAP-QUOTE-02](#gap-quote-02), [GAP-QUOTE-01](#gap-quote-01), [GAP-QUOTE-18](#gap-quote-18)) | Salesforce would own buyer identity and sync it to Odoo; leaving Odoo as customer master would shift stewardship. Resolve the buyer before requesting a draft; exclude Closed Lost and keep Closed Won eligible provisionally. The request would not change stage or outcome. |
| Status and expected amount ([GAP-QUOTE-04](#gap-quote-04), [GAP-QUOTE-05](#gap-quote-05), [GAP-PLAT-10](#gap-plat-10)) | Odoo would still price and confirm. Status may lag; a confirmation would raise `Amount` only once, for a higher untaxed amount in the same currency, compared at collection rather than confirmation. Current-state polling alone could miss intervening changes. |
| Projects ([GAP-QUOTE-06](#gap-quote-06), [GAP-QUOTE-07](#gap-quote-07), [GAP-QUOTE-17](#gap-quote-17)) | Preserve the default project and the first reinvoiced-order fill as separate choices from project linking. Retiring either saves integration work but moves the step to users; neither would disclose unreadable projects. |
| Retained channels ([GAP-LEAD-035](#gap-lead-035), [GAP-LEAD-009](#gap-lead-009), [GAP-LEAD-013](#gap-lead-013), [GAP-LEAD-012](#gap-lead-012), [GAP-LEAD-016](#gap-lead-016), [GAP-ACT-09](#gap-act-09)) | Website, chat, event, survey, mailbox and SMS CRM bridges do not carry over. Standard capture reduces upkeep but can lose files or legacy routing. Event groups become individual registration leads; survey intake would no longer create opportunities. |
| Outbound channel effects ([GAP-ACT-11](#gap-act-11), [GAP-ACT-76](#gap-act-76), [GAP-LEAD-095](#gap-lead-095), [GAP-CUST-47](#gap-cust-47), [GAP-ACT-16](#gap-act-16)) | Salesforce reporting would replace CRM counts in Odoo screens and digests; Odoo A/B tests need another winner criterion. Retirement of [INT-32](target-integration-architecture.md#int-32) removes CRM-derived visitor email/mobile fallback; retirement of [INT-33](target-integration-architecture.md#int-33) removes the chat backlink. Rebuilding either would send CRM data back to a channel and require new access checks. |

See [retained systems](target-state-architecture.md#arc-02) for the bridge losses, [workflow design](high-level-design.md#workflow-map) for the proposed user paths and the [interface register](target-integration-architecture.md#interface-register) for the exchanges.

## Decisions needed before implementation

The architecture's gates hold only the work named in a decision or in a CSV row starting `Blocks implementation:`. The role below approves the design or interface; the CSV preserves the catalog owner for each rule. An input supplier provides evidence, not approval.

| Approver | Blocking work and representative gap decisions |
| --- | --- |
| Enterprise Architect | [GATE-01](target-state-architecture.md#gate-01): conditional single org and Enterprise minimum ([DEC-01](target-state-architecture.md#dec-01), [DEC-02](target-state-architecture.md#dec-02); [GAP-PLAT-04](#gap-plat-04), [GAP-PLAT-05](#gap-plat-05)). Check entitlements and capacity, not assumed licences. |
| Security and Access Owner | Org isolation and quotation actor, seller and summary access ([DEC-10](target-state-architecture.md#dec-10), [DEC-14](target-state-architecture.md#dec-14); [GAP-VIS-002](#gap-vis-002), [GAP-PLAT-09](#gap-plat-09)). Confirm audit needs and review deployed automation only where it affects build ([GAP-PLAT-06](#gap-plat-06), [GAP-VIS-010](#gap-vis-010)). |
| Sales Operations Manager | [GATE-02](target-state-architecture.md#gate-02): lifecycle, assignment and scoring ([DEC-03](target-state-architecture.md#dec-03), [DEC-07](target-state-architecture.md#dec-07), [DEC-08](target-state-architecture.md#dec-08); [GAP-CONV-02](#gap-conv-02), [GAP-ASGN-09](#gap-asgn-09), [GAP-SCORE-01](#gap-score-01)). Partner, mailbox and CRM SMS choices hold only their channels ([DEC-11](target-state-architecture.md#dec-11); [GAP-LEAD-019](#gap-lead-019), [GAP-LEAD-016](#gap-lead-016), [GAP-ACT-09](#gap-act-09)). |
| Customer Data Steward | Duplicate handling and customer identity authority ([DEC-09](target-state-architecture.md#dec-09), [DEC-05](target-state-architecture.md#dec-05); [GAP-DUPE-03](#gap-dupe-03), [GAP-QUOTE-02](#gap-quote-02)). Enrichment approval applies to its interface alone ([GAP-CUST-10](#gap-cust-10)). |
| Sales Order Process Owner | [GATE-03](target-state-architecture.md#gate-03): Odoo quotation authority, confirmation timing and distinct order and project choices ([DEC-04](target-state-architecture.md#dec-04), [DEC-13](target-state-architecture.md#dec-13), [DEC-16](target-state-architecture.md#dec-16); [GAP-QUOTE-01](#gap-quote-01), [GAP-QUOTE-05](#gap-quote-05), [GAP-QUOTE-17](#gap-quote-17)). Closed Won eligibility is a separate decision. |
| Integration Owner | Direct calls versus middleware, keys, retries and reconciliation ([DEC-06](target-state-architecture.md#dec-06), [DEC-15](target-state-architecture.md#dec-15); [GAP-PLAT-07](#gap-plat-07), [GAP-PLAT-08](#gap-plat-08)); inbox and needed webhook contracts hold only their exchanges ([GAP-ACT-02](#gap-act-02), [GAP-VIS-154](#gap-vis-154), [GAP-PLAT-02](#gap-plat-02)). |
| Marketing Operations Manager | [GATE-04](target-state-architecture.md#gate-04): channel retention, payload and reporting under [DEC-12](target-state-architecture.md#dec-12); settle each affected interface, including the website file choice and separate visitor and chat retirements ([GAP-LEAD-035](#gap-lead-035), [GAP-CUST-47](#gap-cust-47), [GAP-ACT-16](#gap-act-16)). Marketing approves the channel design; Sales Operations owns the chat-notice rule. |

**Open but nonblocking.** Unverified Chatter transfer ([GAP-PLAT-14](#gap-plat-14)) does not hold conversion. A kiosk-specific default ([GAP-ASGN-33](#gap-asgn-33)) does not hold ordinary routing. The [input register](target-state-architecture.md#outstanding-inputs-approvals-and-gates) and [pending interface decisions](target-integration-architecture.md#pending-interface-decisions) identify the evidence and approvals still needed; no product or middleware is selected.

## Assessment by capability

The summary preserves catalog capability order. Full assessment and trace tables are in the appendix; use the CSV to filter by owner, blocking work or future acceptance check.

| Capability | Active rules | Gap rows | Direct fits | Appendix detail |
| --- | --- | --- | --- | --- |
| Lead and opportunity creation | 121 | 105 | 0 | [Assessment](#assessment-lead); [trace](#trace-lead) |
| Stage transitions | 21 | 21 | 1 | [Assessment](#assessment-stage); [trace](#trace-stage) |
| Won and lost outcomes | 25 | 17 | 0 | [Assessment](#assessment-outc); [trace](#trace-outc) |
| Assignment and reassignment | 80 | 59 | 0 | [Assessment](#assessment-asgn); [trace](#trace-asgn) |
| Scoring and probability | 45 | 19 | 2 | [Assessment](#assessment-score); [trace](#trace-score) |
| Duplicate detection and merge | 41 | 39 | 1 | [Assessment](#assessment-dupe); [trace](#trace-dupe) |
| Conversion | 25 | 20 | 0 | [Assessment](#assessment-conv); [trace](#trace-conv) |
| Customer linkage | 74 | 70 | 1 | [Assessment](#assessment-cust); [trace](#trace-cust) |
| Record visibility | 184 | 173 | 0 | [Assessment](#assessment-vis); [trace](#trace-vis) |
| Quotation handoff | 23 | 18 | 0 | [Assessment](#assessment-quote); [trace](#trace-quote) |
| Mail, activities and meetings | 91 | 86 | 0 | [Assessment](#assessment-act); [trace](#trace-act) |
| Platform and uncataloged | 0 | 14 | 0 | [Assessment](#assessment-plat); [trace](#trace-plat) |

## Evidence appendix

The [CSV assessment](current-to-future-state-gap-analysis.csv) is the sole source of dispositions, fits, statuses and grouped rules. Its evidence, rationale, risk and future acceptance columns hold the detail behind each row below. Compare the [target architecture](target-state-architecture.md), [high-level design](high-level-design.md) and [integration architecture](target-integration-architecture.md) for the designs under review.

### Baseline and evidence limits

**Recorded behavior.** The [catalog](current-state/business-rules-catalog.md) and its [rule inventory](current-state/business-rules-catalog.csv) describe Odoo 20.0 at `ee8c13eaa57177845e36b2aee2d8717d013310dd`. Catalog IDs lead to conditions, exceptions and source locators (`path::Symbol::Lx-Ly`). A configured or installed branch is conditional; shipped defaults do not establish a deployment. The [prior project guide](../blitzy/documentation/Project%20Guide%20-%20cb0b789d-33c2-482b-aa88-c6a3760c9c62.md) (§§1.4 and 8) gives review context, not approval.

**Uncertainty carried forward.** The [ten classification and wording issues](current-state/business-rules-catalog.md#issues-for-owner-review), 31 policy flags, 37 conflict notes and 609 missing-evidence questions remain visible through the CSV. In particular, **Link to matching customers** ([GAP-CONV-06](#gap-conv-06)), **Even if assigned** ([GAP-CONV-12](#gap-conv-12)) and **Notify Recipients** ([GAP-ACT-79](#gap-act-79)) ship off despite default-enforced labels. [GAP-VIS-010](#gap-vis-010) keeps the deployed automation rule Unverified, with the Security and Access Owner deciding and the CRM System Administrator supplying definitions and bindings under [INP-03](target-state-architecture.md#inp-03).

**Quotation conflict.** [GAP-QUOTE-01](#gap-quote-01) follows the catalog and `addons/sale_crm/models/crm_lead.py::CrmLead.action_new_quotation::L35-L39`: the action opens a form for one opportunity without creating an order or closing the opportunity. The module description (`addons/sale_crm/__manifest__.py::description::L7-L12`) instead describes batch generation and closing the case. The gap stays pending with the Sales Order Process Owner; neither catalog form is corrected here.

**Approved intent and proposed design.** The request establishes scope and constraints only. No disposition, architecture decision or product is approved. Keep, Change and Retire are recommendations; Pending review is a disposition or fit awaiting evidence or an owner decision. A row is Pending when either field reads Pending review, otherwise Proposed. A design link identifies the proposal; it does not close an open decision. Uncataloged rows remain pending catalog and business-owner review.

**Unverified expectations and open decisions.** Salesforce edition, licences and limits in this org ([INP-01](target-state-architecture.md#inp-01)), deployment settings and history ([INP-03](target-state-architecture.md#inp-03), [INP-04](target-state-architecture.md#inp-04), [INP-05](target-state-architecture.md#inp-05)), company sharing and access ([INP-06](target-state-architecture.md#inp-06)) and quotation practice ([INP-10](target-state-architecture.md#inp-10)) are unverified. Chatter transfer on conversion and standard close-date retention on reopening are also unverified; the design would require close-date confirmation on reopening. See the [decision and approver register](target-state-architecture.md#key-decisions) and [input-to-approver routing](target-state-architecture.md#input-routing) for all remaining decisions and suppliers.

**Salesforce references.** Research baseline: Winter ’27, API 68.0; verification date 2026-12-25. Product documentation informs the design, not what the customer has bought or configured:

- [Convert leads](https://help.salesforce.com/s/articleView?id=sf.leads_convert.htm&language=en_US&type=5), [conversion considerations](https://help.salesforce.com/s/articleView?id=leads_notes.htm&language=en_US&type=5), [Lead fields](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/v68.0/object-lead.html) and [Opportunity fields](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/v68.0/object-opportunity.html) support the required-data and lifecycle comparisons.
- [Queues](https://help.salesforce.com/s/articleView?id=queues_overview.htm&language=en_US&type=0), [round-robin Flow](https://help.salesforce.com/s/articleView?id=platform.automate_flow_build_example_route_leads_round_robin.htm&language=en_US&type=5), [lead merge](https://help.salesforce.com/s/articleView?id=leads_merge_lex.htm&language=en_US&type=5) and [supported Apex merge objects](https://developer.salesforce.com/docs/platform/apex-ref/references/apex-ref/v68.0/apex-methods-system-database.html) bound routing and duplicate handling.
- [Sharing model](https://help.salesforce.com/s/articleView?id=sf.managing_the_sharing_model.htm&language=en_US&type=0), [restriction rules](https://help.salesforce.com/s/articleView?id=platform.security_restriction_rule.htm&language=en_US&type=5) and [sharing editions](https://help.salesforce.com/s/articleView?id=sf.security_sharing_rule_considerations.htm&language=en_US&type=5) frame isolation.
- [Opportunity amount and forecast](https://help.salesforce.com/s/articleView?id=sales.opp_fields.htm&language=en_US&type=5), [Salesforce Quotes](https://help.salesforce.com/s/articleView?id=quotes_overview.htm&language=en_US&type=5), [Web-to-Lead attachments](https://help.salesforce.com/s/articleView?id=000332973&language=en_US&type=1) and [Email Services](https://help.salesforce.com/s/articleView?id=code_email_services_overview.htm&language=en_US&type=5) explain the principal integration alternatives.

### How the counts were derived

Each CSV row contributes once to disposition, fit and status. A direct fit is both Keep and Standard; all other rows count as material. Active-rule counts use the 730 IDs in the catalog CSV, not the number of gap rows. A primary row assigns its full rule IDs once; two `See` rows cite those primary assignments without recounting their IDs. Two rows are `Uncataloged` and twelve are `Not applicable` to the legacy inventory. The appendix shows primary design references first and preserves companion references in CSV order.

### Full assessment by capability

Material decisions are listed by capability; the five direct fits follow separately. The cited gaps retain the same IDs and choices as the CSV.

<a id="assessment-lead"></a>
#### Lead and opportunity creation

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-lead-001"></a>GAP-LEAD-001 | Precedence for ordinary creation defaults | Pending review | Pending review | Pending |
| <a id="gap-lead-002"></a>GAP-LEAD-002 | Default salesperson | Change | Configure | Proposed |
| <a id="gap-lead-003"></a>GAP-LEAD-003 | Default record type | Change | Standard | Proposed |
| <a id="gap-lead-004"></a>GAP-LEAD-004 | Lead and opportunity entry points | Change | Standard | Proposed |
| <a id="gap-lead-005"></a>GAP-LEAD-005 | Spreadsheet create and update keys | Change | Configure | Proposed |
| <a id="gap-lead-006"></a>GAP-LEAD-006 | New inbound mail supplies CRM intake values | Change | Custom | Proposed |
| <a id="gap-lead-007"></a>GAP-LEAD-007 | Team inbox defaults and refresh | Change | Custom | Proposed |
| <a id="gap-lead-008"></a>GAP-LEAD-008 | Website form supplies CRM routing and medium defaults | Change | Configure | Proposed |
| <a id="gap-lead-009"></a>GAP-LEAD-009 | Chatbot routing and contact handling | Change | Retain/Integrate | Proposed |
| <a id="gap-lead-010"></a>GAP-LEAD-010 | Titled operator command creates a new CRM record | Change | Configure | Proposed |
| <a id="gap-lead-011"></a>GAP-LEAD-011 | Website chatbot uses the visitor title and website attribution before creation | Pending review | Pending review | Pending |
| <a id="gap-lead-012"></a>GAP-LEAD-012 | Lead capture on survey completion and session close | Change | Retain/Integrate | Proposed |
| <a id="gap-lead-013"></a>GAP-LEAD-013 | Event lead creation and grouping | Change | Retain/Integrate | Proposed |
| <a id="gap-lead-014"></a>GAP-LEAD-014 | Event registration answers are copied to CRM descriptions | Pending review | Pending review | Pending |
| <a id="gap-lead-015"></a>GAP-LEAD-015 | Changed attendee contact details update an existing event lead | Keep | Retain/Integrate | Proposed |
| <a id="gap-lead-016"></a>GAP-LEAD-016 | Mail plug-in creates a CRM record from an email | Change | Pending review | Pending |
| <a id="gap-lead-017"></a>GAP-LEAD-017 | Lead mining imports returned prospects | Retire | Configure | Proposed |
| <a id="gap-lead-018"></a>GAP-LEAD-018 | Website reveal turns a qualifying provider response into a CRM record | Retire | Configure | Proposed |
| <a id="gap-lead-019"></a>GAP-LEAD-019 | Partner portal creates its own opportunity | Change | Pending review | Pending |
| <a id="gap-lead-020"></a>GAP-LEAD-020 | Copy clears a missing or inactive source salesperson | Change | Configure | Proposed |
| <a id="gap-lead-021"></a>GAP-LEAD-021 | Reveal skips an address already stored on a recent CRM record | Pending review | Pending review | Pending |
| <a id="gap-lead-022"></a>GAP-LEAD-022 | CRM tag names are mandatory and unique | Pending review | Pending review | Pending |
| <a id="gap-lead-023"></a>GAP-LEAD-023 | Team form offers inbound alias controls for enabled CRM modes | Pending review | Pending review | Pending |
| <a id="gap-lead-024"></a>GAP-LEAD-024 | Assessment editor hides lead generation marking | Pending review | Pending review | Pending |
| <a id="gap-lead-025"></a>GAP-LEAD-025 | Imported event registrations bypass CRM generation and refresh | Pending review | Pending review | Pending |
| <a id="gap-lead-026"></a>GAP-LEAD-026 | Small event backfills run immediately | Pending review | Pending review | Pending |
| <a id="gap-lead-027"></a>GAP-LEAD-027 | Large event backfills queue one request per event | Pending review | Pending review | Pending |
| <a id="gap-lead-028"></a>GAP-LEAD-028 | Scheduled event backfill resumes queued requests | Pending review | Pending review | Pending |
| <a id="gap-lead-029"></a>GAP-LEAD-029 | Event-generated CRM records keep website visitor attribution | Pending review | Pending review | Pending |
| <a id="gap-lead-030"></a>GAP-LEAD-030 | Event attendee description changes append to the existing record | Pending review | Pending review | Pending |
| <a id="gap-lead-031"></a>GAP-LEAD-031 | Supplying a contact on an event registration updates its order-group CRM record | Pending review | Pending review | Pending |
| <a id="gap-lead-032"></a>GAP-LEAD-032 | Event integrations expose the grouping basis in the event rule editor | Pending review | Pending review | Pending |
| <a id="gap-lead-033"></a>GAP-LEAD-033 | Confirmed event orders initialize missing registrations | Pending review | Pending review | Pending |
| <a id="gap-lead-034"></a>GAP-LEAD-034 | Website submission and field scope | Change | Configure | Proposed |
| <a id="gap-lead-035"></a>GAP-LEAD-035 | Website form preserves attachments on the created CRM record | Pending review | Pending review | Pending |
| <a id="gap-lead-036"></a>GAP-LEAD-036 | Website CRM default team selector limits choices | Pending review | Pending review | Pending |
| <a id="gap-lead-037"></a>GAP-LEAD-037 | Website CRM default salesperson selector limits choices | Pending review | Pending review | Pending |
| <a id="gap-lead-038"></a>GAP-LEAD-038 | Bare operator command only shows title guidance | Pending review | Pending review | Pending |
| <a id="gap-lead-039"></a>GAP-LEAD-039 | Website operator creation links the visitor without replacing the title | Pending review | Pending review | Pending |
| <a id="gap-lead-040"></a>GAP-LEAD-040 | CRM channels recover missing protected attribution defaults | Pending review | Pending review | Pending |
| <a id="gap-lead-041"></a>GAP-LEAD-041 | CRM’s protected medium and source are not normally deletable | Pending review | Pending review | Pending |
| <a id="gap-lead-042"></a>GAP-LEAD-042 | New mining requests use the current salesperson and company country | Pending review | Pending review | Pending |
| <a id="gap-lead-043"></a>GAP-LEAD-043 | Mining requests keep or choose a team for their salesperson | Pending review | Pending review | Pending |
| <a id="gap-lead-044"></a>GAP-LEAD-044 | Mining form offers Submit and Retry for different statuses | Pending review | Pending review | Pending |
| <a id="gap-lead-045"></a>GAP-LEAD-045 | Mining form clamps requested count and company-size bounds | Pending review | Pending review | Pending |
| <a id="gap-lead-046"></a>GAP-LEAD-046 | Changing mining countries clears selected states | Pending review | Pending review | Pending |
| <a id="gap-lead-047"></a>GAP-LEAD-047 | Mining shortage puts the request in Error | Pending review | Pending review | Pending |
| <a id="gap-lead-048"></a>GAP-LEAD-048 | Mining empty results leave the request status unchanged | Pending review | Pending review | Pending |
| <a id="gap-lead-049"></a>GAP-LEAD-049 | Mining service exceptions report a request failure | Pending review | Pending review | Pending |
| <a id="gap-lead-050"></a>GAP-LEAD-050 | Eligible public website visits enter the reveal queue | Pending review | Pending review | Pending |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-lead-051"></a>GAP-LEAD-051 | Reveal rules refuse an invalid page expression | Pending review | Pending review | Pending |
| <a id="gap-lead-052"></a>GAP-LEAD-052 | Reveal rules require a contact count from one to five | Pending review | Pending review | Pending |
| <a id="gap-lead-053"></a>GAP-LEAD-053 | Reveal sends configured company and contact criteria to its provider | Pending review | Pending review | Pending |
| <a id="gap-lead-054"></a>GAP-LEAD-054 | Daily website reveal job processes pending views | Pending review | Pending review | Pending |
| <a id="gap-lead-055"></a>GAP-LEAD-055 | Reveal clears acknowledged view rows even if no CRM record was created | Pending review | Pending review | Pending |
| <a id="gap-lead-056"></a>GAP-LEAD-056 | Unmatched reveal visits are marked Not Found | Pending review | Pending review | Pending |
| <a id="gap-lead-057"></a>GAP-LEAD-057 | Reveal credit shortage stops further batches and retains unresolved views | Pending review | Pending review | Pending |
| <a id="gap-lead-058"></a>GAP-LEAD-058 | Reveal purges old Not Found view rows | Pending review | Pending review | Pending |
| <a id="gap-lead-059"></a>GAP-LEAD-059 | Pipeline column supplies the initial stage | Change | Configure | Proposed |
| <a id="gap-lead-060"></a>GAP-LEAD-060 | Forecast group supplies the expected closing date | Pending review | Pending review | Pending |
| <a id="gap-lead-061"></a>GAP-LEAD-061 | Team Leads defaults to a lead for that team | Pending review | Pending review | Pending |
| <a id="gap-lead-062"></a>GAP-LEAD-062 | Team Opportunity actions default team, type and salesperson | Pending review | Pending review | Pending |
| <a id="gap-lead-063"></a>GAP-LEAD-063 | Board team selection defaults New to that team | Pending review | Pending review | Pending |
| <a id="gap-lead-064"></a>GAP-LEAD-064 | Generate import keeps the current CRM model and context | Pending review | Pending review | Pending |
| <a id="gap-lead-065"></a>GAP-LEAD-065 | Generate lets administrators install unavailable lead channels | Pending review | Pending review | Pending |
| <a id="gap-lead-066"></a>GAP-LEAD-066 | Generate opens a request instead of granting channel access | Pending review | Pending review | Pending |
| <a id="gap-lead-067"></a>GAP-LEAD-067 | Tracking cookies can replace omitted attribution defaults | Pending review | Pending review | Pending |
| <a id="gap-lead-068"></a>GAP-LEAD-068 | New records default to active | Pending review | Pending review | Pending |
| <a id="gap-lead-069"></a>GAP-LEAD-069 | New records default to Low priority | Pending review | Pending review | Pending |
| <a id="gap-lead-070"></a>GAP-LEAD-070 | Expected revenue defaults to zero | Pending review | Pending review | Pending |
| <a id="gap-lead-071"></a>GAP-LEAD-071 | Recurring revenue defaults to zero | Pending review | Pending review | Pending |
| <a id="gap-lead-072"></a>GAP-LEAD-072 | A title is required, with linked-customer fallback | Change | Configure | Proposed |
| <a id="gap-lead-073"></a>GAP-LEAD-073 | Copy keeps source type and team by default | Pending review | Pending review | Pending |
| <a id="gap-lead-074"></a>GAP-LEAD-074 | Copy without the recurring-revenue feature drops amount and plan | Pending review | Pending review | Pending |
| <a id="gap-lead-075"></a>GAP-LEAD-075 | Copy does not inherit stage, displayed probability or close date | Pending review | Pending review | Pending |
| <a id="gap-lead-076"></a>GAP-LEAD-076 | Copy carries team-defined property values | Pending review | Pending review | Pending |
| <a id="gap-lead-077"></a>GAP-LEAD-077 | Saving both team modes off clears the inbox name | Pending review | Pending review | Pending |
| <a id="gap-lead-078"></a>GAP-LEAD-078 | Turning both team modes off clears the draft inbox name | Pending review | Pending review | Pending |
| <a id="gap-lead-079"></a>GAP-LEAD-079 | Settings Leads change propagates to team intake | Pending review | Pending review | Pending |
| <a id="gap-lead-080"></a>GAP-LEAD-080 | Spreadsheet import rejects an External ID from another model | Pending review | Pending review | Pending |
| <a id="gap-lead-081"></a>GAP-LEAD-081 | Import failure and row isolation | Change | Standard | Proposed |
| <a id="gap-lead-082"></a>GAP-LEAD-082 | Spreadsheet Test rolls back CRM writes | Pending review | Pending review | Pending |
| <a id="gap-lead-083"></a>GAP-LEAD-083 | Import remembers successful header mappings even after Test | Pending review | Pending review | Pending |
| <a id="gap-lead-084"></a>GAP-LEAD-084 | Spreadsheet fallback replaces an unrecognized selected value | Pending review | Pending review | Pending |
| <a id="gap-lead-085"></a>GAP-LEAD-085 | Spreadsheet Set value as empty handles unmatched optional values | Pending review | Pending review | Pending |
| <a id="gap-lead-086"></a>GAP-LEAD-086 | Spreadsheet import can create unmatched related values by name | Pending review | Pending review | Pending |
| <a id="gap-lead-087"></a>GAP-LEAD-087 | Import logs details on qualifying new unlinked CRM records | Pending review | Pending review | Pending |
| <a id="gap-lead-088"></a>GAP-LEAD-088 | Device file share creates a CRM record with attachments | Change | Standard | Proposed |
| <a id="gap-lead-089"></a>GAP-LEAD-089 | Event lead generation uses contact data with registration fallbacks | Pending review | Pending review | Pending |
| <a id="gap-lead-090"></a>GAP-LEAD-090 | A new opportunity from a contact defaults to that contact | Pending review | Pending review | Pending |
| <a id="gap-lead-091"></a>GAP-LEAD-091 | Partner grade controls the Create Opportunity button | Pending review | Pending review | Pending |
| <a id="gap-lead-092"></a>GAP-LEAD-092 | The portal server refuses creation when neither partner contact has a grade | Pending review | Pending review | Pending |
| <a id="gap-lead-093"></a>GAP-LEAD-093 | Blank opportunity details return a portal form error | Pending review | Pending review | Pending |
| <a id="gap-lead-094"></a>GAP-LEAD-094 | Mail plug-in attachments are stored on the new CRM record | Change | Pending review | Pending |
| <a id="gap-lead-095"></a>GAP-LEAD-095 | New Leads digest counts created CRM records | Pending review | Configure | Pending |
| <a id="gap-lead-096"></a>GAP-LEAD-096 | Lead Recall defaults replies to the sales inbox | Retire | Configure | Proposed |
| <a id="gap-lead-097"></a>GAP-LEAD-097 | New Leads goal counts leads and opportunities | Change | Configure | Proposed |
| <a id="gap-lead-098"></a>GAP-LEAD-098 | New Opportunities goal counts assigned opportunities | Pending review | Pending review | Pending |
| <a id="gap-lead-099"></a>GAP-LEAD-099 | Activated Lead Acquisition challenge uses the shipped CRM targets | Pending review | Pending review | Pending |
| <a id="gap-lead-100"></a>GAP-LEAD-100 | Opportunity creation and tag defaults from an order | Retire | Configure | Proposed |

Part 3

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-lead-101"></a>GAP-LEAD-101 | CRM list titles are read-only during inline editing | Pending review | Pending review | Pending |
| <a id="gap-lead-102"></a>GAP-LEAD-102 | The Leads Generation calendar disables creation | Pending review | Pending review | Pending |
| <a id="gap-lead-103"></a>GAP-LEAD-103 | Matching CRM creation automation runs after the record is saved | Pending review | Pending review | Pending |
| <a id="gap-lead-104"></a>GAP-LEAD-104 | Confirming a partnership order sets the commercial customer’s partner grade | Pending review | Pending review | Pending |
| <a id="gap-lead-105"></a>GAP-LEAD-105 | CRM creation requests automatic enrichment asynchronously | Pending review | Pending review | Pending |

<a id="assessment-stage"></a>
#### Stage transitions

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-stage-01"></a>GAP-STAGE-01 | Initial and replacement stage | Pending review | Pending review | Pending |
| <a id="gap-stage-03"></a>GAP-STAGE-03 | Lost or archived opportunities have a read-only stage bar | Change | Configure | Proposed |
| <a id="gap-stage-04"></a>GAP-STAGE-04 | Direct stage changes update the batch timestamp | Pending review | Pending review | Pending |
| <a id="gap-stage-05"></a>GAP-STAGE-05 | Marking a stage as Won fixes its records at 100 percent | Pending review | Pending review | Pending |
| <a id="gap-stage-06"></a>GAP-STAGE-06 | Unmarking a Won stage asks scoring for new estimates | Pending review | Pending review | Pending |
| <a id="gap-stage-07"></a>GAP-STAGE-07 | Partner stage updates use the assigned-partner hierarchy | Pending review | Pending review | Pending |
| <a id="gap-stage-08"></a>GAP-STAGE-08 | Portal clears an invalid expected close date when saving | Change | Pending review | Pending |
| <a id="gap-stage-09"></a>GAP-STAGE-09 | Back-office stage selectors offer shared and team stages | Pending review | Pending review | Pending |
| <a id="gap-stage-10"></a>GAP-STAGE-10 | An empty stage timestamp is initialized | Keep | Configure | Proposed |
| <a id="gap-stage-11"></a>GAP-STAGE-11 | Pending opportunities can become Rotting | Pending review | Pending review | Pending |
| <a id="gap-stage-12"></a>GAP-STAGE-12 | Pipeline columns include stages for the selected team | Pending review | Pending review | Pending |
| <a id="gap-stage-13"></a>GAP-STAGE-13 | Stage creation defaults to sequence one | Pending review | Pending review | Pending |
| <a id="gap-stage-14"></a>GAP-STAGE-14 | Stage assignments prevent deletion of their teams | Pending review | Pending review | Pending |
| <a id="gap-stage-15"></a>GAP-STAGE-15 | Stage form limits team assignment controls | Pending review | Pending review | Pending |
| <a id="gap-stage-16"></a>GAP-STAGE-16 | Stage form hides Days to rot on Won stages | Pending review | Pending review | Pending |
| <a id="gap-stage-17"></a>GAP-STAGE-17 | Stage names are read-only in the editable stage list | Pending review | Pending review | Pending |
| <a id="gap-stage-18"></a>GAP-STAGE-18 | Editing Won on an existing stage warns before save | Pending review | Pending review | Pending |
| <a id="gap-stage-19"></a>GAP-STAGE-19 | Referenced stages cannot be deleted | Pending review | Pending review | Pending |
| <a id="gap-stage-20"></a>GAP-STAGE-20 | Partner opportunity page offers shared and team non-Won stages | Pending review | Pending review | Pending |
| <a id="gap-stage-21"></a>GAP-STAGE-21 | Matching CRM write automation dispatches after the change | Pending review | Pending review | Pending |

<a id="assessment-outc"></a>
#### Won and lost outcomes

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-outc-01"></a>GAP-OUTC-01 | Won button availability | Change | Configure | Proposed |
| <a id="gap-outc-02"></a>GAP-OUTC-02 | Won action chooses a stage | Pending review | Configure | Pending |
| <a id="gap-outc-03"></a>GAP-OUTC-03 | Moving to Won and probability enforcement | Change | Configure | Proposed |
| <a id="gap-outc-04"></a>GAP-OUTC-04 | Creation directly in Won sets a close date | Pending review | Pending review | Pending |
| <a id="gap-outc-05"></a>GAP-OUTC-05 | Computed Won, Lost or Pending status | Pending review | Configure | Pending |
| <a id="gap-outc-06"></a>GAP-OUTC-06 | Lost button is offered for active pending records | Pending review | Pending review | Pending |
| <a id="gap-outc-07"></a>GAP-OUTC-07 | Marking Lost archives and sets both probabilities to zero | Change | Configure | Proposed |
| <a id="gap-outc-08"></a>GAP-OUTC-08 | Restore eligibility and effects | Change | Configure | Proposed |
| <a id="gap-outc-09"></a>GAP-OUTC-09 | Signed Won and Lost links | Retire | Standard | Proposed |
| <a id="gap-outc-10"></a>GAP-OUTC-10 | Digest Won counts visible opportunities at 100 percent | Pending review | Pending review | Pending |
| <a id="gap-outc-11"></a>GAP-OUTC-11 | Days to Close goal sums assignment-day values | Pending review | Pending review | Pending |
| <a id="gap-outc-12"></a>GAP-OUTC-12 | Days to Close measures elapsed closure time | Pending review | Pending review | Pending |
| <a id="gap-outc-13"></a>GAP-OUTC-13 | List and bound Mark Lost pass the selected records | Pending review | Pending review | Pending |
| <a id="gap-outc-14"></a>GAP-OUTC-14 | Recording and maintaining loss reasons | Change | Configure | Proposed |
| <a id="gap-outc-15"></a>GAP-OUTC-15 | Lost wizard feedback accompanies tracked changes | Pending review | Pending review | Pending |
| <a id="gap-outc-16"></a>GAP-OUTC-16 | Loss reason counts and drill-down | Change | Configure | Proposed |
| <a id="gap-outc-17"></a>GAP-OUTC-17 | Referenced loss reasons cannot be deleted | Pending review | Pending review | Pending |

<a id="assessment-asgn"></a>
#### Assignment and reassignment

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-asgn-01"></a>GAP-ASGN-01 | Default team follows a preference order | Pending review | Pending review | Pending |
| <a id="gap-asgn-02"></a>GAP-ASGN-02 | Company computation prefers the team, then salesperson | Pending review | Pending review | Pending |
| <a id="gap-asgn-03"></a>GAP-ASGN-03 | CRM saves reject incompatible company relationships | Change | Configure | Proposed |
| <a id="gap-asgn-04"></a>GAP-ASGN-04 | CRM salesperson picker offers internal users | Pending review | Pending review | Pending |
| <a id="gap-asgn-05"></a>GAP-ASGN-05 | A new salesperson restamps the whole write batch | Pending review | Pending review | Pending |
| <a id="gap-asgn-06"></a>GAP-ASGN-06 | Single-team mode archives other memberships | Pending review | Pending review | Pending |
| <a id="gap-asgn-07"></a>GAP-ASGN-07 | New inbound email and chatbot records fall back to the team leader | Change | Configure | Proposed |
| <a id="gap-asgn-08"></a>GAP-ASGN-08 | Scheduled and manual assignment controls | Retire | Configure | Proposed |
| <a id="gap-asgn-09"></a>GAP-ASGN-09 | Capacity weighting and daily quotas | Change | Configure | Proposed |
| <a id="gap-asgn-10"></a>GAP-ASGN-10 | Team allocation merges active pending email duplicates | Pending review | Configure | Pending |
| <a id="gap-asgn-11"></a>GAP-ASGN-11 | Team records rotate among members by quota and match | Pending review | Pending review | Pending |
| <a id="gap-asgn-12"></a>GAP-ASGN-12 | Assignment cycles through the supplied salespeople | Keep | Configure | Proposed |
| <a id="gap-asgn-13"></a>GAP-ASGN-13 | Direct assignment links the external partner and can set the salesperson | Pending review | Pending review | Pending |
| <a id="gap-asgn-14"></a>GAP-ASGN-14 | Partner decline clears the external assignment and records its history | Pending review | Pending review | Pending |
| <a id="gap-asgn-15"></a>GAP-ASGN-15 | Clearing a salesperson clears the assignment date | Pending review | Pending review | Pending |
| <a id="gap-asgn-16"></a>GAP-ASGN-16 | A salesperson fills a missing assignment date | Pending review | Pending review | Pending |
| <a id="gap-asgn-17"></a>GAP-ASGN-17 | Multi Teams retains other memberships | Pending review | Pending review | Pending |
| <a id="gap-asgn-18"></a>GAP-ASGN-18 | Duplicate active memberships are refused | Pending review | Pending review | Pending |
| <a id="gap-asgn-19"></a>GAP-ASGN-19 | Membership requires a compatible team company | Pending review | Pending review | Pending |
| <a id="gap-asgn-20"></a>GAP-ASGN-20 | Team roster saves reconcile active membership rows | Pending review | Pending review | Pending |
| <a id="gap-asgn-21"></a>GAP-ASGN-21 | Membership salesperson picker narrows candidates | Pending review | Pending review | Pending |
| <a id="gap-asgn-22"></a>GAP-ASGN-22 | Team Members board does not move or quick-create memberships | Pending review | Pending review | Pending |
| <a id="gap-asgn-23"></a>GAP-ASGN-23 | Team company changes check active members | Pending review | Pending review | Pending |
| <a id="gap-asgn-24"></a>GAP-ASGN-24 | Team leader must pass company consistency | Pending review | Pending review | Pending |
| <a id="gap-asgn-25"></a>GAP-ASGN-25 | Archiving a user archives their memberships | Pending review | Pending review | Pending |
| <a id="gap-asgn-26"></a>GAP-ASGN-26 | Deleting a team or user removes its memberships | Pending review | Pending review | Pending |
| <a id="gap-asgn-27"></a>GAP-ASGN-27 | Website and Point of Sale seeds are protected from deletion | Pending review | Pending review | Pending |
| <a id="gap-asgn-28"></a>GAP-ASGN-28 | Membership warning can enable Multi Teams | Pending review | Pending review | Pending |
| <a id="gap-asgn-29"></a>GAP-ASGN-29 | Team definitions determine extra CRM properties | Pending review | Pending review | Pending |
| <a id="gap-asgn-30"></a>GAP-ASGN-30 | Removing quotation integration re-enables team Opportunities | Pending review | Pending review | Pending |
| <a id="gap-asgn-31"></a>GAP-ASGN-31 | Five non-cancelled orders block team deletion | Pending review | Pending review | Pending |
| <a id="gap-asgn-32"></a>GAP-ASGN-32 | Point of Sale integration activates the shipped Point of Sale team | Pending review | Pending review | Pending |
| <a id="gap-asgn-33"></a>GAP-ASGN-33 | Kiosk integration creates its own sales team | Pending review | Pending review | Pending |
| <a id="gap-asgn-34"></a>GAP-ASGN-34 | Team ownership and triage counts | Change | Configure | Proposed |
| <a id="gap-asgn-35"></a>GAP-ASGN-35 | Team workload warning compares 30-day assignments with capacity | Pending review | Pending review | Pending |
| <a id="gap-asgn-36"></a>GAP-ASGN-36 | Member assignment converts eligible records and still assigns skipped records | Retire | Configure | Proposed |
| <a id="gap-asgn-37"></a>GAP-ASGN-37 | Scheduled assignment deducts recent owner and team matches | Pending review | Pending review | Pending |
| <a id="gap-asgn-38"></a>GAP-ASGN-38 | Assignment runner requires Sales or Settings administration | Pending review | Pending review | Pending |
| <a id="gap-asgn-39"></a>GAP-ASGN-39 | Team form shows the team assignment filter only when assignment is enabled and the team is not paused | Pending review | Pending review | Pending |
| <a id="gap-asgn-40"></a>GAP-ASGN-40 | Out of rotation hides both member filters | Pending review | Pending review | Pending |
| <a id="gap-asgn-41"></a>GAP-ASGN-41 | Invalid team assignment filter is refused | Pending review | Pending review | Pending |
| <a id="gap-asgn-42"></a>GAP-ASGN-42 | Invalid member ordinary assignment filter is refused | Pending review | Pending review | Pending |
| <a id="gap-asgn-43"></a>GAP-ASGN-43 | Invalid member preferred assignment filter is refused | Pending review | Pending review | Pending |
| <a id="gap-asgn-44"></a>GAP-ASGN-44 | Successful manual assignment logs and reports its result | Pending review | Pending review | Pending |
| <a id="gap-asgn-45"></a>GAP-ASGN-45 | Earlier assignment checkpoints can survive later errors | Retire | Configure | Proposed |
| <a id="gap-asgn-46"></a>GAP-ASGN-46 | Explicit conversion can assign a team without a salesperson | Pending review | Pending review | Pending |
| <a id="gap-asgn-47"></a>GAP-ASGN-47 | Automatic Assignment warns and skips records without country | Pending review | Pending review | Pending |
| <a id="gap-asgn-48"></a>GAP-ASGN-48 | Geographic partner selection prioritizes nearby eligible pools | Pending review | Pending review | Pending |
| <a id="gap-asgn-49"></a>GAP-ASGN-49 | Automatic assignment reuses the first partner found in the batch | Pending review | Pending review | Pending |
| <a id="gap-asgn-50"></a>GAP-ASGN-50 | Unmatched automatic assignment adds the unavailable tag | Pending review | Pending review | Pending |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-asgn-51"></a>GAP-ASGN-51 | Assigned Partner tab offers a graded partner picker | Pending review | Pending review | Pending |
| <a id="gap-asgn-52"></a>GAP-ASGN-52 | Inline assigned-partner creation proposes grade and activation | Pending review | Pending review | Pending |
| <a id="gap-asgn-53"></a>GAP-ASGN-53 | Partner forwarding and recipient validation | Pending review | Pending review | Pending |
| <a id="gap-asgn-54"></a>GAP-ASGN-54 | Mass forward previews per-record geographic partner matches | Pending review | Pending review | Pending |
| <a id="gap-asgn-55"></a>GAP-ASGN-55 | Portal-created opportunities adopt the assigned partner’s salesperson when eligible | Pending review | Pending review | Pending |
| <a id="gap-asgn-56"></a>GAP-ASGN-56 | Decline adds Spam only when requested and the tag exists | Pending review | Pending review | Pending |
| <a id="gap-asgn-57"></a>GAP-ASGN-57 | Days to Assign measures elapsed assignment time | Pending review | Pending review | Pending |
| <a id="gap-asgn-58"></a>GAP-ASGN-58 | Deleting a team clears the CRM team link | Pending review | Pending review | Pending |
| <a id="gap-asgn-59"></a>GAP-ASGN-59 | Website Sale activates the shipped Website team | Pending review | Pending review | Pending |

<a id="assessment-score"></a>
#### Scoring and probability

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-score-01"></a>GAP-SCORE-01 | Forecast probability defaults, overrides and reset | Change | Standard | Proposed |
| <a id="gap-score-02"></a>GAP-SCORE-02 | Predictive scoring inputs, model and schedule | Change | Pending review | Pending |
| <a id="gap-score-03"></a>GAP-SCORE-03 | Outcome changes adjust scoring history | Pending review | Pending review | Pending |
| <a id="gap-score-06"></a>GAP-SCORE-06 | Closing writes stamp the close date | Pending review | Pending review | Pending |
| <a id="gap-score-07"></a>GAP-SCORE-07 | Team deletion carries scoring history forward | Pending review | Pending review | Pending |
| <a id="gap-score-08"></a>GAP-SCORE-08 | The CRM form locks probability outside Pending | Pending review | Pending review | Pending |
| <a id="gap-score-09"></a>GAP-SCORE-09 | The form offers explanations only for aligned Pending records | Pending review | Pending review | Pending |
| <a id="gap-score-10"></a>GAP-SCORE-10 | Opening the explanation saves the form before requesting a score | Pending review | Pending review | Pending |
| <a id="gap-score-11"></a>GAP-SCORE-11 | The explanation request refreshes stored probabilities | Pending review | Pending review | Pending |
| <a id="gap-score-12"></a>GAP-SCORE-12 | Score explanation ranks the strongest recorded factors | Pending review | Pending review | Pending |
| <a id="gap-score-13"></a>GAP-SCORE-13 | Zero-score explanations display illustrative factors | Pending review | Pending review | Pending |
| <a id="gap-score-14"></a>GAP-SCORE-14 | Phone quality is a scoring input, not a save validation | Pending review | Pending review | Pending |
| <a id="gap-score-15"></a>GAP-SCORE-15 | Email quality reflects whether an address normalizes | Pending review | Pending review | Pending |
| <a id="gap-score-16"></a>GAP-SCORE-16 | A positive probability below 100 clears the close date | Pending review | Pending review | Pending |
| <a id="gap-score-17"></a>GAP-SCORE-17 | A non-Won stage move can clear the close date | Pending review | Pending review | Pending |
| <a id="gap-score-18"></a>GAP-SCORE-18 | Recurring revenue definition and reporting | Pending review | Pending review | Pending |
| <a id="gap-score-19"></a>GAP-SCORE-19 | CRM values use the record company’s currency | Change | Pending review | Pending |

<a id="assessment-dupe"></a>
#### Duplicate detection and merge

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-dupe-01"></a>GAP-DUPE-01 | Similar-record indicators | Change | Configure | Proposed |
| <a id="gap-dupe-02"></a>GAP-DUPE-02 | Operational duplicate search matches exact identity | Change | Configure | Proposed |
| <a id="gap-dupe-03"></a>GAP-DUPE-03 | Eligibility and outcome of opportunity merge | Retire | Configure | Proposed |
| <a id="gap-dupe-05"></a>GAP-DUPE-05 | Lower record ID breaks a full merge ranking tie | Pending review | Pending review | Pending |
| <a id="gap-dupe-06"></a>GAP-DUPE-06 | Merge takes the first populated value for each ordinary field | Pending review | Pending review | Pending |
| <a id="gap-dupe-07"></a>GAP-DUPE-07 | Merge moves linked sales orders to the survivor | Retire | Retain/Integrate | Proposed |
| <a id="gap-dupe-08"></a>GAP-DUPE-08 | Merge combines visitor links without moving visits | Pending review | Pending review | Pending |
| <a id="gap-dupe-09"></a>GAP-DUPE-09 | Merge keeps the first reveal request | Pending review | Pending review | Pending |
| <a id="gap-dupe-10"></a>GAP-DUPE-10 | Reveal ignores a provider identifier already on an active record | Pending review | Pending review | Pending |
| <a id="gap-dupe-11"></a>GAP-DUPE-11 | Include-lost duplicate search admits archived non-Won opportunities | Pending review | Pending review | Pending |
| <a id="gap-dupe-12"></a>GAP-DUPE-12 | Merge wizard proposes a single distinct salesperson | Pending review | Pending review | Pending |
| <a id="gap-dupe-13"></a>GAP-DUPE-13 | Merge wizard proposes a compatible team for the salesperson | Pending review | Pending review | Pending |
| <a id="gap-dupe-14"></a>GAP-DUPE-14 | Merge salesperson picker offers internal users | Pending review | Pending review | Pending |
| <a id="gap-dupe-15"></a>GAP-DUPE-15 | Ordinary merge refuses more than five records | Change | Standard | Proposed |
| <a id="gap-dupe-16"></a>GAP-DUPE-16 | Merge takes one whole address | Pending review | Pending review | Pending |
| <a id="gap-dupe-17"></a>GAP-DUPE-17 | Merge joins nonempty descriptions | Pending review | Pending review | Pending |
| <a id="gap-dupe-18"></a>GAP-DUPE-18 | Merge keeps the highest priority | Pending review | Pending review | Pending |
| <a id="gap-dupe-19"></a>GAP-DUPE-19 | Merge keeps the union of tags | Pending review | Pending review | Pending |
| <a id="gap-dupe-20"></a>GAP-DUPE-20 | Merge chooses a loss reason from the ranked records | Pending review | Pending review | Pending |
| <a id="gap-dupe-21"></a>GAP-DUPE-21 | Explicit merge salesperson replaces the ranked choice | Pending review | Pending review | Pending |
| <a id="gap-dupe-22"></a>GAP-DUPE-22 | Explicit merge sales team replaces the ranked choice | Pending review | Pending review | Pending |
| <a id="gap-dupe-23"></a>GAP-DUPE-23 | Merge replaces a stage incompatible with the chosen team | Pending review | Pending review | Pending |
| <a id="gap-dupe-24"></a>GAP-DUPE-24 | Merge reparents existing messages | Pending review | Pending review | Pending |
| <a id="gap-dupe-25"></a>GAP-DUPE-25 | Merge reparents existing activities | Pending review | Pending review | Pending |
| <a id="gap-dupe-26"></a>GAP-DUPE-26 | Merge moves and labels source attachments | Pending review | Pending review | Pending |
| <a id="gap-dupe-27"></a>GAP-DUPE-27 | Merge reparents meetings linked to source opportunities | Pending review | Pending review | Pending |
| <a id="gap-dupe-28"></a>GAP-DUPE-28 | Merge moves only eligible recent followers | Pending review | Pending review | Pending |
| <a id="gap-dupe-29"></a>GAP-DUPE-29 | Merge posts an internal summary on the survivor | Pending review | Pending review | Pending |
| <a id="gap-dupe-30"></a>GAP-DUPE-30 | Merge wizard reports success to its operator | Pending review | Pending review | Pending |
| <a id="gap-dupe-31"></a>GAP-DUPE-31 | Default merge deletes the records ranked below the survivor | Pending review | Pending review | Pending |
| <a id="gap-dupe-32"></a>GAP-DUPE-32 | Automatic team allocation later deletes merged duplicates | Pending review | Pending review | Pending |
| <a id="gap-dupe-33"></a>GAP-DUPE-33 | Merge summary lists orders linked to merged-away records | Pending review | Pending review | Pending |
| <a id="gap-dupe-34"></a>GAP-DUPE-34 | Merge keeps the first mining request | Pending review | Pending review | Pending |
| <a id="gap-dupe-35"></a>GAP-DUPE-35 | Merge keeps the first set values from visit identification | Pending review | Pending review | Pending |
| <a id="gap-dupe-36"></a>GAP-DUPE-36 | Merge carries ranked partner-routing values | Pending review | Pending review | Pending |
| <a id="gap-dupe-37"></a>GAP-DUPE-37 | Merge keeps ranked source event fields | Pending review | Pending review | Pending |
| <a id="gap-dupe-38"></a>GAP-DUPE-38 | Merge retains completed enrichment if any source completed it | Pending review | Pending review | Pending |
| <a id="gap-dupe-39"></a>GAP-DUPE-39 | Event CRM adds registrations from merged-away leads | Pending review | Pending review | Pending |

<a id="assessment-conv"></a>
#### Conversion

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-conv-01"></a>GAP-CONV-01 | Convert action is offered only for active leads | Change | Configure | Proposed |
| <a id="gap-conv-02"></a>GAP-CONV-02 | Shared conversion updates the same active non-Won record | Change | Standard | Proposed |
| <a id="gap-conv-03"></a>GAP-CONV-03 | Direct conversion resolves a customer even when type is unchanged | Change | Configure | Proposed |
| <a id="gap-conv-04"></a>GAP-CONV-04 | Convert & Merge merges only the retained actionable matches | Pending review | Pending review | Pending |
| <a id="gap-conv-05"></a>GAP-CONV-05 | Mass conversion admission and operation | Retire | Configure | Proposed |
| <a id="gap-conv-06"></a>GAP-CONV-06 | Mass conversion matches or creates customers only when requested | Pending review | Pending review | Pending |
| <a id="gap-conv-07"></a>GAP-CONV-07 | Partner acceptance, interest and conversion | Change | Pending review | Pending |
| <a id="gap-conv-08"></a>GAP-CONV-08 | Signed-in conversion route uses the record’s current customer | Retire | Standard | Proposed |
| <a id="gap-conv-09"></a>GAP-CONV-09 | Partner portal creation converts active records that are not Won | Pending review | Pending review | Pending |
| <a id="gap-conv-10"></a>GAP-CONV-10 | Time to Qualify sums lead close-day values | Pending review | Pending review | Pending |
| <a id="gap-conv-11"></a>GAP-CONV-11 | Shared conversion handles requested assignment even on skipped records | Retire | Configure | Proposed |
| <a id="gap-conv-12"></a>GAP-CONV-12 | Even if assigned allows the batch to replace owners | Retire | Configure | Proposed |
| <a id="gap-conv-13"></a>GAP-CONV-13 | Partner acceptance checks every selected lead before it records interest | Pending review | Pending review | Pending |
| <a id="gap-conv-14"></a>GAP-CONV-14 | Portal interest form requires a comment and contact confirmation | Pending review | Pending review | Pending |
| <a id="gap-conv-15"></a>GAP-CONV-15 | Mass conversion previews only multi-record duplicate groups | Pending review | Pending review | Pending |
| <a id="gap-conv-16"></a>GAP-CONV-16 | Mass conversion hides the merge choice without suggestions | Pending review | Pending review | Pending |
| <a id="gap-conv-17"></a>GAP-CONV-17 | Removing the final duplicate suggestion restores Convert mode | Pending review | Pending review | Pending |
| <a id="gap-conv-18"></a>GAP-CONV-18 | Mass merge picker only offers preview candidates | Pending review | Pending review | Pending |
| <a id="gap-conv-19"></a>GAP-CONV-19 | Mass conversion notice counts input and matches rather than type writes | Pending review | Pending review | Pending |
| <a id="gap-conv-20"></a>GAP-CONV-20 | Conversion team changes can reset team-defined properties | Pending review | Pending review | Pending |

<a id="assessment-cust"></a>
#### Customer linkage

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-cust-02"></a>GAP-CUST-02 | Create a named customer contact from CRM | Pending review | Pending review | Pending |
| <a id="gap-cust-03"></a>GAP-CUST-03 | Copy the customer address as one set | Pending review | Pending review | Pending |
| <a id="gap-cust-04"></a>GAP-CUST-04 | Contact email and phone write-through | Change | Configure | Proposed |
| <a id="gap-cust-05"></a>GAP-CUST-05 | Authorized portal contact edits stay on the CRM record | Pending review | Pending review | Pending |
| <a id="gap-cust-06"></a>GAP-CUST-06 | Ordinary message posting can link open CRM records to an explicit recipient | Pending review | Pending review | Pending |
| <a id="gap-cust-07"></a>GAP-CUST-07 | Website CRM form reuses a matching visitor contact | Pending review | Pending review | Pending |
| <a id="gap-cust-08"></a>GAP-CUST-08 | Contact merge repoints CRM customer and assigned-partner links | Change | Pending review | Pending |
| <a id="gap-cust-09"></a>GAP-CUST-09 | Contact Opportunities list uses the customer hierarchy instead of the opportunity-only action | Pending review | Pending review | Pending |
| <a id="gap-cust-10"></a>GAP-CUST-10 | A usable company enrichment response fills empty CRM fields | Retire | Configure | Proposed |
| <a id="gap-cust-11"></a>GAP-CUST-11 | State picker follows the selected country | Pending review | Pending review | Pending |
| <a id="gap-cust-12"></a>GAP-CUST-12 | CRM Settings requires an enrichment mode when exposed | Pending review | Pending review | Pending |
| <a id="gap-cust-13"></a>GAP-CUST-13 | Coordinate inputs and refresh | Pending review | Pending review | Pending |
| <a id="gap-cust-14"></a>GAP-CUST-14 | Geocoder fills incomplete lead coordinates only with a country | Retire | Configure | Proposed |
| <a id="gap-cust-15"></a>GAP-CUST-15 | New customer data includes lead coordinates | Pending review | Pending review | Pending |
| <a id="gap-cust-16"></a>GAP-CUST-16 | Changing an event order customer synchronizes eligible CRM contacts | Pending review | Pending review | Pending |
| <a id="gap-cust-17"></a>GAP-CUST-17 | Signed-in chatbot visitors link their contact and fill blanks | Pending review | Pending review | Pending |
| <a id="gap-cust-18"></a>GAP-CUST-18 | CRM adds HTTP to a supplied website without a scheme | Pending review | Pending review | Pending |
| <a id="gap-cust-19"></a>GAP-CUST-19 | Rank reachable contacts for CRM email matching | Pending review | Pending review | Pending |
| <a id="gap-cust-20"></a>GAP-CUST-20 | Return an existing customer if no new contact name is available | Pending review | Pending review | Pending |
| <a id="gap-cust-21"></a>GAP-CUST-21 | Use the CRM title for a new customer when no other name exists | Pending review | Pending review | Pending |
| <a id="gap-cust-22"></a>GAP-CUST-22 | Default a blank CRM title from the linked contact | Pending review | Pending review | Pending |
| <a id="gap-cust-23"></a>GAP-CUST-23 | Update the CRM contact and company names when the customer changes | Pending review | Pending review | Pending |
| <a id="gap-cust-24"></a>GAP-CUST-24 | Copy supplied job title and website independently | Pending review | Pending review | Pending |
| <a id="gap-cust-25"></a>GAP-CUST-25 | Use the active language of a linked customer | Pending review | Pending review | Pending |
| <a id="gap-cust-26"></a>GAP-CUST-26 | Warn before saving can change a shared contact | Pending review | Pending review | Pending |
| <a id="gap-cust-27"></a>GAP-CUST-27 | CRM form save can resend unchanged contact values | Pending review | Pending review | Pending |
| <a id="gap-cust-28"></a>GAP-CUST-28 | Customer creation defaults from the full lead picker | Pending review | Pending review | Pending |
| <a id="gap-cust-29"></a>GAP-CUST-29 | Customer creation defaults from the full opportunity picker | Pending review | Pending review | Pending |
| <a id="gap-cust-30"></a>GAP-CUST-30 | Customer creation defaults from the opportunity quick-create picker | Pending review | Pending review | Pending |
| <a id="gap-cust-31"></a>GAP-CUST-31 | Checked chatter posts apply CRM recipient linkage in elevated mode | Pending review | Pending review | Pending |
| <a id="gap-cust-32"></a>GAP-CUST-32 | CRM suggested recipients carry contact creation defaults | Pending review | Pending review | Pending |
| <a id="gap-cust-33"></a>GAP-CUST-33 | Qualifying contacts can be merged | Pending review | Pending review | Pending |
| <a id="gap-cust-34"></a>GAP-CUST-34 | Use the selected survivor or preserve the oldest eligible active contact | Pending review | Pending review | Pending |
| <a id="gap-cust-35"></a>GAP-CUST-35 | Refuse a contact merge when candidates share a course | Pending review | Pending review | Pending |
| <a id="gap-cust-36"></a>GAP-CUST-36 | Surviving contacts keep populated values and fill eligible blanks | Pending review | Pending review | Pending |
| <a id="gap-cust-37"></a>GAP-CUST-37 | Company address edits reach ordinary child contacts | Pending review | Pending review | Pending |
| <a id="gap-cust-38"></a>GAP-CUST-38 | An ordinary child contact’s address change updates its parent | Pending review | Pending review | Pending |
| <a id="gap-cust-39"></a>GAP-CUST-39 | Reparenting protects a distinct populated contact address | Pending review | Pending review | Pending |
| <a id="gap-cust-40"></a>GAP-CUST-40 | The first addressed child can fill an addressless company or root | Pending review | Pending review | Pending |
| <a id="gap-cust-41"></a>GAP-CUST-41 | Structured contact city affects the saved address used by CRM | Pending review | Pending review | Pending |
| <a id="gap-cust-42"></a>GAP-CUST-42 | Structured contact country affects the saved address used by CRM | Pending review | Pending review | Pending |
| <a id="gap-cust-43"></a>GAP-CUST-43 | Structured contact street affects the saved address used by CRM | Pending review | Pending review | Pending |
| <a id="gap-cust-44"></a>GAP-CUST-44 | CRM normalizes a phone with a country fallback | Pending review | Pending review | Pending |
| <a id="gap-cust-45"></a>GAP-CUST-45 | Confirming phone unblocking archives the active block | Pending review | Pending review | Pending |
| <a id="gap-cust-46"></a>GAP-CUST-46 | Link a successfully created website CRM record to its visitor | Change | Retain/Integrate | Proposed |
| <a id="gap-cust-47"></a>GAP-CUST-47 | Fill empty visitor contact fields from linked CRM records | Retire | Configure | Proposed |
| <a id="gap-cust-48"></a>GAP-CUST-48 | Resolve a CRM customer when composing visitor mail without a contact candidate | Pending review | Pending review | Pending |
| <a id="gap-cust-49"></a>GAP-CUST-49 | Visitor retention and merges | Change | Retain/Integrate | Proposed |
| <a id="gap-cust-50"></a>GAP-CUST-50 | Visitor lead indicator counts the linked CRM records | Retire | Configure | Proposed |
| <a id="gap-cust-51"></a>GAP-CUST-51 | The CRM Page Views indicator counts all tracks for linked visitors | Change | Retain/Integrate | Proposed |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-cust-52"></a>GAP-CUST-52 | Partner assignment adds assigned-partner relationships to the contact count | Pending review | Pending review | Pending |
| <a id="gap-cust-53"></a>GAP-CUST-53 | Partnership Analysis counts CRM records by assigned partner | Pending review | Pending review | Pending |
| <a id="gap-cust-54"></a>GAP-CUST-54 | Enrichment installation sets the scheduled job to automatic by default | Pending review | Pending review | Pending |
| <a id="gap-cust-55"></a>GAP-CUST-55 | Saving enrichment mode synchronizes the scheduler | Pending review | Pending review | Pending |
| <a id="gap-cust-56"></a>GAP-CUST-56 | Scheduled enrichment searches only recent, active and unfinished records | Pending review | Pending review | Pending |
| <a id="gap-cust-57"></a>GAP-CUST-57 | The CRM form shows Enrich only for usable candidates | Pending review | Pending review | Pending |
| <a id="gap-cust-58"></a>GAP-CUST-58 | The list Enrich action forwards selected records to the shared processor | Pending review | Pending review | Pending |
| <a id="gap-cust-59"></a>GAP-CUST-59 | Skip enrichment without an email or on an already completed record | Pending review | Pending review | Pending |
| <a id="gap-cust-60"></a>GAP-CUST-60 | Mark an invalid enrichment email as processed | Pending review | Pending review | Pending |
| <a id="gap-cust-61"></a>GAP-CUST-61 | Generic email providers complete without company enrichment | Pending review | Pending review | Pending |
| <a id="gap-cust-62"></a>GAP-CUST-62 | An explicit no-data enrichment response completes the attempt | Pending review | Pending review | Pending |
| <a id="gap-cust-63"></a>GAP-CUST-63 | Insufficient enrichment credit stops further batches | Pending review | Pending review | Pending |
| <a id="gap-cust-64"></a>GAP-CUST-64 | A company enrichment service exception does not write a response | Pending review | Pending review | Pending |
| <a id="gap-cust-65"></a>GAP-CUST-65 | A selected mail plug-in contact supplies the CRM creation company context | Pending review | Pending review | Pending |
| <a id="gap-cust-66"></a>GAP-CUST-66 | A missing selected contact stops mail plug-in creation | Pending review | Pending review | Pending |
| <a id="gap-cust-67"></a>GAP-CUST-67 | Mailbox contact lookup and creation | Change | Pending review | Pending |
| <a id="gap-cust-68"></a>GAP-CUST-68 | Invalid email stops mail plug-in contact resolution | Pending review | Pending review | Pending |
| <a id="gap-cust-69"></a>GAP-CUST-69 | Configured mail aliases are refused for new plug-in contacts | Pending review | Pending review | Pending |
| <a id="gap-cust-70"></a>GAP-CUST-70 | Contact opportunity count includes reachable CRM records across the contact hierarchy | Pending review | Pending review | Pending |

<a id="assessment-vis"></a>
#### Record visibility

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-vis-001"></a>GAP-VIS-001 | Own, unassigned and all-record access | Change | Configure | Proposed |
| <a id="gap-vis-002"></a>GAP-VIS-002 | Enabled-company restriction applies to leads and opportunities | Change | Configure | Proposed |
| <a id="gap-vis-003"></a>GAP-VIS-003 | Internal users can read eligible sales teams | Pending review | Pending review | Pending |
| <a id="gap-vis-004"></a>GAP-VIS-004 | Point of Sale managers gain team operations | Pending review | Pending review | Pending |
| <a id="gap-vis-005"></a>GAP-VIS-005 | Portal model read covers the assigned partner hierarchy | Pending review | Pending review | Pending |
| <a id="gap-vis-006"></a>GAP-VIS-006 | Dedicated partner portal updates check the entire assignment hierarchy | Change | Pending review | Pending |
| <a id="gap-vis-007"></a>GAP-VIS-007 | Pipeline opens with My Opportunities by default | Keep | Configure | Proposed |
| <a id="gap-vis-008"></a>GAP-VIS-008 | Sales groups can create, read and update eligible contacts | Pending review | Pending review | Pending |
| <a id="gap-vis-009"></a>GAP-VIS-009 | Own Documents can read activity reporting for own and unassigned leads | Pending review | Pending review | Pending |
| <a id="gap-vis-010"></a>GAP-VIS-010 | Deployed CRM automation and configured action effects are unverified | Pending review | Pending review | Pending |
| <a id="gap-vis-011"></a>GAP-VIS-011 | Recycle Archive archives CRM without the Mark Lost action | Pending review | Pending review | Pending |
| <a id="gap-vis-012"></a>GAP-VIS-012 | Origin chat access on create and update | Change | Configure | Proposed |
| <a id="gap-vis-013"></a>GAP-VIS-013 | Archived filters show inactive teams or memberships | Pending review | Pending review | Pending |
| <a id="gap-vis-014"></a>GAP-VIS-014 | Sales Team form limits editing options | Pending review | Pending review | Pending |
| <a id="gap-vis-015"></a>GAP-VIS-015 | Internal users can read membership rows | Pending review | Pending review | Pending |
| <a id="gap-vis-016"></a>GAP-VIS-016 | Sales Administrators can maintain membership rows | Pending review | Pending review | Pending |
| <a id="gap-vis-017"></a>GAP-VIS-017 | Sales user tag operations | Pending review | Pending review | Pending |
| <a id="gap-vis-018"></a>GAP-VIS-018 | Sales Administrator tag operations | Pending review | Pending review | Pending |
| <a id="gap-vis-019"></a>GAP-VIS-019 | Team switcher availability and choices use different filters | Pending review | Pending review | Pending |
| <a id="gap-vis-020"></a>GAP-VIS-020 | Pipeline team selection includes teamless records in eligible stages | Pending review | Pending review | Pending |
| <a id="gap-vis-021"></a>GAP-VIS-021 | Team Unassigned shortcut opens both record types | Pending review | Pending review | Pending |
| <a id="gap-vis-022"></a>GAP-VIS-022 | Sales users can operate forwarding wizard records | Pending review | Pending review | Pending |
| <a id="gap-vis-023"></a>GAP-VIS-023 | Channel count and drill-down permissions | Retire | Configure | Proposed |
| <a id="gap-vis-024"></a>GAP-VIS-024 | Only Event Managers can request event lead backfill | Pending review | Pending review | Pending |
| <a id="gap-vis-025"></a>GAP-VIS-025 | Registration Desk users can read event lead rules | Pending review | Pending review | Pending |
| <a id="gap-vis-026"></a>GAP-VIS-026 | Event Managers maintain event lead rules | Pending review | Pending review | Pending |
| <a id="gap-vis-027"></a>GAP-VIS-027 | System administrators maintain event generation requests | Pending review | Pending review | Pending |
| <a id="gap-vis-028"></a>GAP-VIS-028 | Registration Desk membership controls CRM source registration fields | Pending review | Pending review | Pending |
| <a id="gap-vis-029"></a>GAP-VIS-029 | Event Sales grants Registration Desk rights to sales users | Pending review | Pending review | Pending |
| <a id="gap-vis-030"></a>GAP-VIS-030 | Live Chat group controls the composer’s /lead command | Pending review | Pending review | Pending |
| <a id="gap-vis-031"></a>GAP-VIS-031 | Sales users see the Create Lead quick action on live chats | Pending review | Pending review | Pending |
| <a id="gap-vis-032"></a>GAP-VIS-032 | Sales users can read chats linked to CRM | Pending review | Pending review | Pending |
| <a id="gap-vis-033"></a>GAP-VIS-033 | Sales users can read or add members on chats linked to CRM | Pending review | Pending review | Pending |
| <a id="gap-vis-034"></a>GAP-VIS-034 | CRM Sessions counts website visitor discussions | Pending review | Pending review | Pending |
| <a id="gap-vis-035"></a>GAP-VIS-035 | CRM Sessions opens only linked sessions with messages | Pending review | Pending review | Pending |
| <a id="gap-vis-036"></a>GAP-VIS-036 | Mining request maintenance requires a Sales Administrator grant | Pending review | Pending review | Pending |
| <a id="gap-vis-037"></a>GAP-VIS-037 | Mining requests count their readable generated CRM records | Pending review | Pending review | Pending |
| <a id="gap-vis-038"></a>GAP-VIS-038 | Mining actions open the selected CRM result type | Pending review | Pending review | Pending |
| <a id="gap-vis-039"></a>GAP-VIS-039 | Sales Administrator access to reveal rules | Pending review | Pending review | Pending |
| <a id="gap-vis-040"></a>GAP-VIS-040 | All Documents sales user access to reveal rules | Pending review | Pending review | Pending |
| <a id="gap-vis-041"></a>GAP-VIS-041 | Own Documents sales user access to reveal rules | Pending review | Pending review | Pending |
| <a id="gap-vis-042"></a>GAP-VIS-042 | Sales Administrator access to reveal visits | Pending review | Pending review | Pending |
| <a id="gap-vis-043"></a>GAP-VIS-043 | All Documents sales user access to reveal visits | Pending review | Pending review | Pending |
| <a id="gap-vis-044"></a>GAP-VIS-044 | Own Documents sales user access to reveal visits | Pending review | Pending review | Pending |
| <a id="gap-vis-045"></a>GAP-VIS-045 | Reveal rule indicators count readable results by type | Pending review | Pending review | Pending |
| <a id="gap-vis-046"></a>GAP-VIS-046 | Reveal result actions open matching records of the selected type | Pending review | Pending review | Pending |
| <a id="gap-vis-047"></a>GAP-VIS-047 | Board team selection scopes records and empty stage columns | Pending review | Pending review | Pending |
| <a id="gap-vis-048"></a>GAP-VIS-048 | Manage Teams appears only for Sales Administrators | Pending review | Pending review | Pending |
| <a id="gap-vis-049"></a>GAP-VIS-049 | CRM sales and reporting menus require Sales access | Pending review | Pending review | Pending |
| <a id="gap-vis-050"></a>GAP-VIS-050 | CRM configuration navigation follows the administrator role | Pending review | Pending review | Pending |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-vis-051"></a>GAP-VIS-051 | Sales Administrators can reach Contacts configuration | Pending review | Pending review | Pending |
| <a id="gap-vis-052"></a>GAP-VIS-052 | Leads feature exposes team setup controls | Pending review | Pending review | Pending |
| <a id="gap-vis-053"></a>GAP-VIS-053 | Team dashboard reports follow the team’s enabled workflow | Pending review | Pending review | Pending |
| <a id="gap-vis-054"></a>GAP-VIS-054 | Leads feature exposes type and conversion report filters | Pending review | Pending review | Pending |
| <a id="gap-vis-055"></a>GAP-VIS-055 | Recurring Plans menu requires the Recurring Revenues feature | Pending review | Pending review | Pending |
| <a id="gap-vis-056"></a>GAP-VIS-056 | An internal CRM user can see the blocked-phone control | Pending review | Pending review | Pending |
| <a id="gap-vis-057"></a>GAP-VIS-057 | Only users with blacklist write access can open phone unblocking | Pending review | Pending review | Pending |
| <a id="gap-vis-058"></a>GAP-VIS-058 | Sales users can read visitor records | Pending review | Pending review | Pending |
| <a id="gap-vis-059"></a>GAP-VIS-059 | Sales users can read visitor tracking rows | Pending review | Pending review | Pending |
| <a id="gap-vis-060"></a>GAP-VIS-060 | Page Views opens tracking rows for all linked visitors | Change | Retain/Integrate | Proposed |
| <a id="gap-vis-061"></a>GAP-VIS-061 | Contact Opportunities button is restricted to Sales users | Pending review | Pending review | Pending |
| <a id="gap-vis-062"></a>GAP-VIS-062 | Own Documents Partnership Analysis follows the contact salesperson | Pending review | Pending review | Pending |
| <a id="gap-vis-063"></a>GAP-VIS-063 | All Documents can read Partnership Analysis without an owner limit | Pending review | Pending review | Pending |
| <a id="gap-vis-064"></a>GAP-VIS-064 | CRM activity read follows activity and source access | Pending review | Pending review | Pending |
| <a id="gap-vis-065"></a>GAP-VIS-065 | CRM activity create follows activity and source access | Pending review | Pending review | Pending |
| <a id="gap-vis-066"></a>GAP-VIS-066 | CRM activity update follows activity and source access | Pending review | Pending review | Pending |
| <a id="gap-vis-067"></a>GAP-VIS-067 | CRM activity delete follows activity and source access | Pending review | Pending review | Pending |
| <a id="gap-vis-068"></a>GAP-VIS-068 | Lead Activity Plans lists CRM-specific plans | Pending review | Pending review | Pending |
| <a id="gap-vis-069"></a>GAP-VIS-069 | CRM Activity Types limits the records it opens | Pending review | Pending review | Pending |
| <a id="gap-vis-070"></a>GAP-VIS-070 | CRM Activity Types adds Sales model types | Pending review | Pending review | Pending |
| <a id="gap-vis-071"></a>GAP-VIS-071 | The email unblocking wizard requires blacklist write access | Pending review | Pending review | Pending |
| <a id="gap-vis-072"></a>GAP-VIS-072 | New Leads recipients open Leads or Pipeline | Pending review | Pending review | Pending |
| <a id="gap-vis-073"></a>GAP-VIS-073 | Only All Documents sales users see CRM digest switches | Pending review | Pending review | Pending |
| <a id="gap-vis-074"></a>GAP-VIS-074 | Sales Administrators can read SMS templates | Pending review | Pending review | Pending |
| <a id="gap-vis-075"></a>GAP-VIS-075 | Sales Administrators can maintain CRM and contact SMS templates | Pending review | Pending review | Pending |
| <a id="gap-vis-076"></a>GAP-VIS-076 | A UTM campaign counts its visible CRM records | Pending review | Pending review | Pending |
| <a id="gap-vis-077"></a>GAP-VIS-077 | Core campaign drill-down includes accessible archived CRM records | Pending review | Pending review | Pending |
| <a id="gap-vis-078"></a>GAP-VIS-078 | Campaign form exposes its CRM count to Sales users | Pending review | Pending review | Pending |
| <a id="gap-vis-079"></a>GAP-VIS-079 | Campaign cards omit the CRM shortcut at zero | Pending review | Pending review | Pending |
| <a id="gap-vis-080"></a>GAP-VIS-080 | Salesperson grant allows working with the quotation customer wizard | Pending review | Pending review | Pending |
| <a id="gap-vis-081"></a>GAP-VIS-081 | Own Documents grants create, read and update on own or unassigned orders | Pending review | Pending review | Pending |
| <a id="gap-vis-082"></a>GAP-VIS-082 | Own Documents grants line operations on own or unassigned orders | Pending review | Pending review | Pending |
| <a id="gap-vis-083"></a>GAP-VIS-083 | All Documents grants order access across salespeople | Pending review | Pending review | Pending |
| <a id="gap-vis-084"></a>GAP-VIS-084 | All Documents grants line operations across salespeople | Pending review | Pending review | Pending |
| <a id="gap-vis-085"></a>GAP-VIS-085 | Sales Administrator adds the order deletion grant | Pending review | Pending review | Pending |
| <a id="gap-vis-086"></a>GAP-VIS-086 | Portal order read follows the commercial contact hierarchy | Pending review | Pending review | Pending |
| <a id="gap-vis-087"></a>GAP-VIS-087 | Portal line read follows access to the parent order | Pending review | Pending review | Pending |
| <a id="gap-vis-088"></a>GAP-VIS-088 | Accounting read-only users can read linked orders and lines | Pending review | Pending review | Pending |
| <a id="gap-vis-089"></a>GAP-VIS-089 | Invoicing users can read and update linked orders and lines | Pending review | Pending review | Pending |
| <a id="gap-vis-090"></a>GAP-VIS-090 | POS users can read linked orders and lines without owning them | Pending review | Pending review | Pending |
| <a id="gap-vis-091"></a>GAP-VIS-091 | Active companies limit all order and order-line grants | Pending review | Pending review | Pending |
| <a id="gap-vis-092"></a>GAP-VIS-092 | Rotting search applies a separate lookback | Pending review | Pending review | Pending |
| <a id="gap-vis-093"></a>GAP-VIS-093 | Sales Administrators can delete CRM records | Pending review | Pending review | Pending |
| <a id="gap-vis-094"></a>GAP-VIS-094 | Sales Administrators can maintain eligible sales teams | Pending review | Pending review | Pending |
| <a id="gap-vis-095"></a>GAP-VIS-095 | All Documents can read CRM activity reports across salespeople | Pending review | Pending review | Pending |
| <a id="gap-vis-096"></a>GAP-VIS-096 | Internal users receive read access to CRM stages | Pending review | Pending review | Pending |
| <a id="gap-vis-097"></a>GAP-VIS-097 | Sales Administrators receive create, read, update and delete access to CRM stages | Pending review | Pending review | Pending |
| <a id="gap-vis-098"></a>GAP-VIS-098 | Own Documents sales users receive create, read and update access to contact categories used in CRM | Pending review | Pending review | Pending |
| <a id="gap-vis-099"></a>GAP-VIS-099 | Sales Administrators receive create, read, update and delete access to CRM lost reasons | Pending review | Pending review | Pending |
| <a id="gap-vis-100"></a>GAP-VIS-100 | Internal users receive read access to CRM lost reasons | Pending review | Pending review | Pending |

Part 3

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-vis-101"></a>GAP-VIS-101 | Sales Administrators receive create, read, update and delete access to CRM-linked calendar events | Pending review | Pending review | Pending |
| <a id="gap-vis-102"></a>GAP-VIS-102 | Own Documents sales users receive create, read and update access to CRM-linked calendar events | Pending review | Pending review | Pending |
| <a id="gap-vis-103"></a>GAP-VIS-103 | Sales Administrators receive create, read and update access to calendar event types | Pending review | Pending review | Pending |
| <a id="gap-vis-104"></a>GAP-VIS-104 | Internal users receive read access to calendar event types | Pending review | Pending review | Pending |
| <a id="gap-vis-105"></a>GAP-VIS-105 | Sales Administrators receive create, read, update and delete access to activity types used by CRM | Pending review | Pending review | Pending |
| <a id="gap-vis-106"></a>GAP-VIS-106 | Own Documents sales users receive read access to CRM scoring frequencies | Pending review | Pending review | Pending |
| <a id="gap-vis-107"></a>GAP-VIS-107 | Settings administrators receive read access to CRM scoring frequencies | Pending review | Pending review | Pending |
| <a id="gap-vis-108"></a>GAP-VIS-108 | Own Documents sales users receive read access to CRM scoring fields | Pending review | Pending review | Pending |
| <a id="gap-vis-109"></a>GAP-VIS-109 | Settings administrators receive read access to CRM scoring fields | Pending review | Pending review | Pending |
| <a id="gap-vis-110"></a>GAP-VIS-110 | Own Documents sales users receive create, read and update access to Mark Lost wizard data | Pending review | Pending review | Pending |
| <a id="gap-vis-111"></a>GAP-VIS-111 | Own Documents sales users receive create, read and update access to mass-conversion wizard data | Pending review | Pending review | Pending |
| <a id="gap-vis-112"></a>GAP-VIS-112 | Own Documents sales users receive create, read and update access to opportunity merge wizard data | Pending review | Pending review | Pending |
| <a id="gap-vis-113"></a>GAP-VIS-113 | Sales Administrators receive create, read, update and delete access to CRM recurring plans | Pending review | Pending review | Pending |
| <a id="gap-vis-114"></a>GAP-VIS-114 | Own Documents sales users receive read access to CRM recurring plans | Pending review | Pending review | Pending |
| <a id="gap-vis-115"></a>GAP-VIS-115 | Access Rights administrators receive create, read, update and delete access to scoring update wizard data | Pending review | Pending review | Pending |
| <a id="gap-vis-116"></a>GAP-VIS-116 | Sales Administrators receive read access to activity plans used by CRM | Pending review | Pending review | Pending |
| <a id="gap-vis-117"></a>GAP-VIS-117 | Sales Administrators receive create, update and delete access to CRM-specific activity plans | Pending review | Pending review | Pending |
| <a id="gap-vis-118"></a>GAP-VIS-118 | Sales Administrators receive read access to activity plan templates used by CRM | Pending review | Pending review | Pending |
| <a id="gap-vis-119"></a>GAP-VIS-119 | Sales Administrators receive create, update and delete access to CRM-specific activity plan templates | Pending review | Pending review | Pending |
| <a id="gap-vis-120"></a>GAP-VIS-120 | Partner portal lists active leads in the assigned hierarchy by default | Pending review | Pending review | Pending |
| <a id="gap-vis-121"></a>GAP-VIS-121 | Partner portal lists active opportunities in the assigned hierarchy by default | Pending review | Pending review | Pending |
| <a id="gap-vis-122"></a>GAP-VIS-122 | Partner opportunity status and activity filters select different rows | Pending review | Pending review | Pending |
| <a id="gap-vis-123"></a>GAP-VIS-123 | Partner portal detail requires the corresponding CRM record type | Pending review | Pending review | Pending |
| <a id="gap-vis-124"></a>GAP-VIS-124 | Partner Opportunities card depends on partner grade | Pending review | Pending review | Pending |
| <a id="gap-vis-125"></a>GAP-VIS-125 | Portal users can read CRM stages | Pending review | Pending review | Pending |
| <a id="gap-vis-126"></a>GAP-VIS-126 | Assigned partner chatter can use lead read access | Pending review | Pending review | Pending |
| <a id="gap-vis-127"></a>GAP-VIS-127 | CRM access action can select the partner portal URL | Pending review | Pending review | Pending |
| <a id="gap-vis-128"></a>GAP-VIS-128 | Mail plug-in searches CRM names under read access | Change | Pending review | Pending |
| <a id="gap-vis-129"></a>GAP-VIS-129 | Mail plug-in contact panel adds CRM leads only with create permission | Pending review | Pending review | Pending |
| <a id="gap-vis-130"></a>GAP-VIS-130 | Mail plug-in CRM whitelist checks the requested operation | Pending review | Pending review | Pending |
| <a id="gap-vis-131"></a>GAP-VIS-131 | Mail plug-in forecast adds recurring values only when allowed and populated | Pending review | Pending review | Pending |
| <a id="gap-vis-132"></a>GAP-VIS-132 | My Activities starts with the viewer’s activities, not their CRM record ownership | Pending review | Pending review | Pending |
| <a id="gap-vis-133"></a>GAP-VIS-133 | CRM activity menu choices preselect personal deadline filters | Pending review | Pending review | Pending |
| <a id="gap-vis-134"></a>GAP-VIS-134 | Open, Ongoing and Overdue opportunities are different searches | Pending review | Pending review | Pending |
| <a id="gap-vis-135"></a>GAP-VIS-135 | Forecast defaults to own opportunities in current and upcoming closing periods | Pending review | Pending review | Pending |
| <a id="gap-vis-136"></a>GAP-VIS-136 | Adding a Forecast period extends the next visible date bucket | Pending review | Pending review | Pending |
| <a id="gap-vis-137"></a>GAP-VIS-137 | Forecast supports rescheduling by moving between closing-date groups | Pending review | Pending review | Pending |
| <a id="gap-vis-138"></a>GAP-VIS-138 | Pipeline Analysis uses a removable opportunity filter, not a hard type domain | Pending review | Pending review | Pending |
| <a id="gap-vis-139"></a>GAP-VIS-139 | Reporting Leads Analysis starts with this year across active and inactive CRM records | Pending review | Pending review | Pending |
| <a id="gap-vis-140"></a>GAP-VIS-140 | Team Pipeline Analysis starts with team, opportunity and creation date filters | Pending review | Pending review | Pending |
| <a id="gap-vis-141"></a>GAP-VIS-141 | Team Leads Analysis starts with the chosen team without a matching date default | Pending review | Pending review | Pending |
| <a id="gap-vis-142"></a>GAP-VIS-142 | Global Activities Analysis starts with a trailing completion-date window | Pending review | Pending review | Pending |
| <a id="gap-vis-143"></a>GAP-VIS-143 | Team Pipeline Activities starts with the chosen team and no completion period | Pending review | Pending review | Pending |
| <a id="gap-vis-144"></a>GAP-VIS-144 | Activity report opens its linked CRM record under ordinary lead access | Pending review | Pending review | Pending |
| <a id="gap-vis-145"></a>GAP-VIS-145 | Phone and Mobile search recognizes equivalent formatting and prefixes | Pending review | Pending review | Pending |
| <a id="gap-vis-146"></a>GAP-VIS-146 | Private CRM-linked meetings may show only a Busy slot | Pending review | Pending review | Pending |
| <a id="gap-vis-147"></a>GAP-VIS-147 | Calendar event creation, update and deletion have a separate privacy restriction | Pending review | Pending review | Pending |
| <a id="gap-vis-148"></a>GAP-VIS-148 | Calendar form makes protected meeting fields read-only | Pending review | Pending review | Pending |
| <a id="gap-vis-149"></a>GAP-VIS-149 | A stored CRM recomputation can trigger write automation | Pending review | Pending review | Pending |
| <a id="gap-vis-150"></a>GAP-VIS-150 | Matching delete automation dispatches before CRM deletion | Pending review | Pending review | Pending |

Part 4

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-vis-151"></a>GAP-VIS-151 | Matching CRM form-change automation can change the unsaved form | Pending review | Pending review | Pending |
| <a id="gap-vis-152"></a>GAP-VIS-152 | Timed CRM automation dispatches on eligible records in its run window | Pending review | Pending review | Pending |
| <a id="gap-vis-153"></a>GAP-VIS-153 | Automation rules activate the check job and can shorten its interval | Pending review | Pending review | Pending |
| <a id="gap-vis-154"></a>GAP-VIS-154 | A configured CRM webhook dispatches on its selected record | Retire | Configure | Proposed |
| <a id="gap-vis-155"></a>GAP-VIS-155 | Explicit CRM server action requires an allowed execution group | Pending review | Pending review | Pending |
| <a id="gap-vis-156"></a>GAP-VIS-156 | Explicit CRM server action requires write when no group is configured | Pending review | Pending review | Pending |
| <a id="gap-vis-157"></a>GAP-VIS-157 | Server action warnings block execution before the handler | Pending review | Pending review | Pending |
| <a id="gap-vis-158"></a>GAP-VIS-158 | Configured CRM action Create selects its own outcome | Pending review | Pending review | Pending |
| <a id="gap-vis-159"></a>GAP-VIS-159 | Configured CRM action Duplicate selects its own outcome | Pending review | Pending review | Pending |
| <a id="gap-vis-160"></a>GAP-VIS-160 | Configured CRM action Update selects its own outcome | Pending review | Pending review | Pending |
| <a id="gap-vis-161"></a>GAP-VIS-161 | Configured CRM action Execute Code selects its own outcome | Pending review | Pending review | Pending |
| <a id="gap-vis-162"></a>GAP-VIS-162 | Configured CRM action Multi selects its own outcome | Pending review | Pending review | Pending |
| <a id="gap-vis-163"></a>GAP-VIS-163 | Recycle administrators can maintain rules and suggestions | Pending review | Pending review | Pending |
| <a id="gap-vis-164"></a>GAP-VIS-164 | Recycle scans use rule criteria, age and archive scope | Pending review | Pending review | Pending |
| <a id="gap-vis-165"></a>GAP-VIS-165 | Manual recycling adds suggestions without changing CRM originals | Pending review | Pending review | Pending |
| <a id="gap-vis-166"></a>GAP-VIS-166 | Automatic recycling validates suggestions during the scan | Pending review | Pending review | Pending |
| <a id="gap-vis-167"></a>GAP-VIS-167 | Recycle Delete removes the CRM record rather than hiding it | Pending review | Pending review | Pending |
| <a id="gap-vis-168"></a>GAP-VIS-168 | Discarding a recycle suggestion hides it without changing the CRM record | Pending review | Pending review | Pending |
| <a id="gap-vis-169"></a>GAP-VIS-169 | Restoring a discarded recycle suggestion makes it eligible for review again | Pending review | Pending review | Pending |
| <a id="gap-vis-170"></a>GAP-VIS-170 | Recycle rescans remove active suggestions that no longer match | Pending review | Pending review | Pending |
| <a id="gap-vis-171"></a>GAP-VIS-171 | Disabling a recycle rule clears its active review queue | Pending review | Pending review | Pending |
| <a id="gap-vis-172"></a>GAP-VIS-172 | Manual recycle reminders count recent active suggestions | Pending review | Pending review | Pending |
| <a id="gap-vis-173"></a>GAP-VIS-173 | Similar Leads opens readable results from its computed set | Change | Configure | Proposed |

<a id="assessment-quote"></a>
#### Quotation handoff

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-quote-01"></a>GAP-QUOTE-01 | New Quotation opens a prefilled form without changing the opportunity outcome | Pending review | Retain/Integrate | Pending |
| <a id="gap-quote-02"></a>GAP-QUOTE-02 | Buyer selection and synchronization before quoting | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-03"></a>GAP-QUOTE-03 | Order link company consistency | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-04"></a>GAP-QUOTE-04 | Quotation and order counts and totals | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-05"></a>GAP-QUOTE-05 | Confirmation raises expected revenue only for a greater untaxed amount in the opportunity company currency | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-06"></a>GAP-QUOTE-06 | The shared quotation context proposes the last related project | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-07"></a>GAP-QUOTE-07 | The first order in a flagged batch can link readable opportunity projects | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-08"></a>GAP-QUOTE-08 | Quotation confirmation checks | Keep | Retain/Integrate | Proposed |
| <a id="gap-quote-09"></a>GAP-QUOTE-09 | New Quotation visibility on the CRM form | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-10"></a>GAP-QUOTE-10 | Access to linked quotations and orders | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-11"></a>GAP-QUOTE-11 | Create links a new customer only when the CRM record is still unlinked | Pending review | Retain/Integrate | Pending |
| <a id="gap-quote-12"></a>GAP-QUOTE-12 | Existing links only the selected customer | Pending review | Retain/Integrate | Pending |
| <a id="gap-quote-13"></a>GAP-QUOTE-13 | No link leaves the current CRM customer unchanged | Pending review | Configure | Pending |
| <a id="gap-quote-14"></a>GAP-QUOTE-14 | Quotation salesperson falls back to the customer or current seller | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-15"></a>GAP-QUOTE-15 | Quotation team follows the Sales fallback | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-16"></a>GAP-QUOTE-16 | CRM My Quotations starts with the current salesperson filter | Pending review | Pending review | Pending |
| <a id="gap-quote-17"></a>GAP-QUOTE-17 | Explicit project linkage | Change | Retain/Integrate | Proposed |
| <a id="gap-quote-18"></a>GAP-QUOTE-18 | Quotation eligibility after Closed Won | Pending review | Pending review | Pending |

<a id="assessment-act"></a>
#### Mail, activities and meetings

Part 1

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-act-01"></a>GAP-ACT-01 | Previously seen inbound messages are dropped | Keep | Custom | Proposed |
| <a id="gap-act-02"></a>GAP-ACT-02 | Accepted inbound replies post to the existing CRM thread | Keep | Custom | Proposed |
| <a id="gap-act-03"></a>GAP-ACT-03 | Creation notices use followers of the CRM record | Pending review | Pending review | Pending |
| <a id="gap-act-04"></a>GAP-ACT-04 | A tracked move into a Won stage selects the Won notice | Pending review | Pending review | Pending |
| <a id="gap-act-05"></a>GAP-ACT-05 | CRM thread notifications prefer the sales team reply address | Pending review | Pending review | Pending |
| <a id="gap-act-06"></a>GAP-ACT-06 | Reopening an activity meeting uses its linked opportunity | Pending review | Pending review | Pending |
| <a id="gap-act-07"></a>GAP-ACT-07 | A CRM event without an activity logs a meeting note | Change | Standard | Proposed |
| <a id="gap-act-08"></a>GAP-ACT-08 | Portal edit updates the caller’s existing activity | Pending review | Pending review | Pending |
| <a id="gap-act-09"></a>GAP-ACT-09 | Single-record and bulk CRM SMS | Retire | Configure | Proposed |
| <a id="gap-act-10"></a>GAP-ACT-10 | Which record visitor SMS proposes | Pending review | Configure | Pending |
| <a id="gap-act-11"></a>GAP-ACT-11 | Mailing statistics can show a complete CRM attribution count | Change | Configure | Proposed |
| <a id="gap-act-12"></a>GAP-ACT-12 | Deleting CRM records cleans writable generic meeting links | Pending review | Pending review | Pending |
| <a id="gap-act-13"></a>GAP-ACT-13 | Team and membership creators do not automatically follow | Pending review | Pending review | Pending |
| <a id="gap-act-14"></a>GAP-ACT-14 | Seeded teams unsubscribe the root contact | Pending review | Pending review | Pending |
| <a id="gap-act-15"></a>GAP-ACT-15 | Sales Team chatter uses read-level document access | Pending review | Pending review | Pending |
| <a id="gap-act-16"></a>GAP-ACT-16 | Operator creation posts an internal-facing CRM link in chat | Retire | Configure | Proposed |
| <a id="gap-act-17"></a>GAP-ACT-17 | Reveal sends one shortage notice until the notification flag resets | Pending review | Pending review | Pending |
| <a id="gap-act-18"></a>GAP-ACT-18 | Ordinary CRM creation message can include unlinked contact details | Pending review | Pending review | Pending |
| <a id="gap-act-19"></a>GAP-ACT-19 | A CRM call activity prefers a formatted phone number | Pending review | Pending review | Pending |
| <a id="gap-act-20"></a>GAP-ACT-20 | Visitor email and SMS composer eligibility | Retire | Configure | Proposed |
| <a id="gap-act-21"></a>GAP-ACT-21 | An interactive enrichment request can notify before individual results are processed | Pending review | Pending review | Pending |
| <a id="gap-act-22"></a>GAP-ACT-22 | Replies to gateway loop alerts stop before routing | Pending review | Pending review | Pending |
| <a id="gap-act-23"></a>GAP-ACT-23 | The sender repetition limit stops a selected mail route | Pending review | Pending review | Pending |
| <a id="gap-act-24"></a>GAP-ACT-24 | Delivery bounces do not take a CRM mail route | Pending review | Pending review | Pending |
| <a id="gap-act-25"></a>GAP-ACT-25 | Ordinary inbound mail clears matching bounce counts | Pending review | Pending review | Pending |
| <a id="gap-act-26"></a>GAP-ACT-26 | Existing replies take precedence when selecting a route | Pending review | Pending review | Pending |
| <a id="gap-act-27"></a>GAP-ACT-27 | Mail without an accepted reply route can reach a team alias | Pending review | Pending review | Pending |
| <a id="gap-act-28"></a>GAP-ACT-28 | Inbox routing and sender admission | Change | Custom | Proposed |
| <a id="gap-act-29"></a>GAP-ACT-29 | Inbound replies can notify the parent message author | Pending review | Pending review | Pending |
| <a id="gap-act-30"></a>GAP-ACT-30 | Team event subscriptions are carried to the CRM record | Pending review | Pending review | Pending |
| <a id="gap-act-31"></a>GAP-ACT-31 | A newly populated lost reason selects the Lost notice | Pending review | Pending review | Pending |
| <a id="gap-act-32"></a>GAP-ACT-32 | Other tracked stage changes select Stage Changed | Pending review | Pending review | Pending |
| <a id="gap-act-33"></a>GAP-ACT-33 | A remaining tracked non-Lost status change selects Restored | Pending review | Pending review | Pending |
| <a id="gap-act-34"></a>GAP-ACT-34 | A remaining tracked Lost status change selects the Lost notice | Pending review | Pending review | Pending |
| <a id="gap-act-35"></a>GAP-ACT-35 | Tracked CRM changes keep ordinary chatter history | Pending review | Pending review | Pending |
| <a id="gap-act-36"></a>GAP-ACT-36 | An active CRM salesperson becomes a follower | Pending review | Pending review | Pending |
| <a id="gap-act-37"></a>GAP-ACT-37 | Assignment can send a separate notice | Pending review | Pending review | Pending |
| <a id="gap-act-38"></a>GAP-ACT-38 | Update-thread composer resolves replies against the records | Pending review | Pending review | Pending |
| <a id="gap-act-39"></a>GAP-ACT-39 | New-thread composer uses its own reply address | Pending review | Pending review | Pending |
| <a id="gap-act-40"></a>GAP-ACT-40 | CRM schedule action prefills a new meeting | Pending review | Pending review | Pending |
| <a id="gap-act-41"></a>GAP-ACT-41 | The CRM meeting button is for saved opportunities | Pending review | Pending review | Pending |
| <a id="gap-act-42"></a>GAP-ACT-42 | CRM shows its nearest future meeting or latest past meeting | Pending review | Pending review | Pending |
| <a id="gap-act-43"></a>GAP-ACT-43 | Calendar scheduling from the activity wizard is single-record | Pending review | Pending review | Pending |
| <a id="gap-act-44"></a>GAP-ACT-44 | Calendar opened from an activity defaults the organizer and attendees | Pending review | Pending review | Pending |
| <a id="gap-act-45"></a>GAP-ACT-45 | CRM resource context defaults the calendar opportunity link | Pending review | Pending review | Pending |
| <a id="gap-act-46"></a>GAP-ACT-46 | The calendar CRM picker offers opportunities only | Pending review | Pending review | Pending |
| <a id="gap-act-47"></a>GAP-ACT-47 | The standalone Meetings action supplies its own defaults | Pending review | Pending review | Pending |
| <a id="gap-act-48"></a>GAP-ACT-48 | Calendar can create CRM meeting work when saving an event | Pending review | Pending review | Pending |
| <a id="gap-act-49"></a>GAP-ACT-49 | Portal edit creates an activity for the caller when none exists | Pending review | Pending review | Pending |
| <a id="gap-act-50"></a>GAP-ACT-50 | The portal browser sends an empty invalid activity deadline | Pending review | Pending review | Pending |

Part 2

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-act-51"></a>GAP-ACT-51 | Deleting a CRM record clears the calendar opportunity relation | Pending review | Pending review | Pending |
| <a id="gap-act-52"></a>GAP-ACT-52 | Meeting changes update the linked activity | Pending review | Pending review | Pending |
| <a id="gap-act-53"></a>GAP-ACT-53 | A linked activity deadline can move the Calendar meeting | Pending review | Pending review | Pending |
| <a id="gap-act-54"></a>GAP-ACT-54 | Meeting activity feedback is copied to the event | Pending review | Pending review | Pending |
| <a id="gap-act-55"></a>GAP-ACT-55 | Deleting a meeting removes its linked activities | Pending review | Pending review | Pending |
| <a id="gap-act-56"></a>GAP-ACT-56 | Explicit delete-with-meeting removes both records | Pending review | Pending review | Pending |
| <a id="gap-act-57"></a>GAP-ACT-57 | Activity assignment can notify another user | Pending review | Pending review | Pending |
| <a id="gap-act-58"></a>GAP-ACT-58 | Activity assignment subscribes the responsible user | Pending review | Pending review | Pending |
| <a id="gap-act-59"></a>GAP-ACT-59 | Completing a CRM activity archives work and keeps feedback | Pending review | Pending review | Pending |
| <a id="gap-act-60"></a>GAP-ACT-60 | Activity scheduling creates linked CRM work | Pending review | Pending review | Pending |
| <a id="gap-act-61"></a>GAP-ACT-61 | Schedule and complete creates finished CRM work | Pending review | Pending review | Pending |
| <a id="gap-act-62"></a>GAP-ACT-62 | Starting a CRM activity plan creates its configured work | Pending review | Pending review | Pending |
| <a id="gap-act-63"></a>GAP-ACT-63 | The CRM activity status reflects its most urgent open work | Pending review | Pending review | Pending |
| <a id="gap-act-64"></a>GAP-ACT-64 | My Deadline puts records with the current user’s activities first | Pending review | Pending review | Pending |
| <a id="gap-act-65"></a>GAP-ACT-65 | The Followers wizard is scoped to the chosen CRM records | Pending review | Pending review | Pending |
| <a id="gap-act-66"></a>GAP-ACT-66 | CRM form email opens the single-record composer | Pending review | Pending review | Pending |
| <a id="gap-act-67"></a>GAP-ACT-67 | Selected CRM records open the mass email composer | Pending review | Pending review | Pending |
| <a id="gap-act-68"></a>GAP-ACT-68 | Lost opportunity rows hide the single email shortcut | Pending review | Pending review | Pending |
| <a id="gap-act-69"></a>GAP-ACT-69 | CRM email unblock button requires a blocked value | Pending review | Pending review | Pending |
| <a id="gap-act-70"></a>GAP-ACT-70 | CRM phone unblock button requires a blocked value | Pending review | Pending review | Pending |
| <a id="gap-act-71"></a>GAP-ACT-71 | New internal users can join the default digest automatically | Pending review | Pending review | Pending |
| <a id="gap-act-72"></a>GAP-ACT-72 | Internal users can opt into the CRM digest | Pending review | Pending review | Pending |
| <a id="gap-act-73"></a>GAP-ACT-73 | Internal users can opt out of the CRM digest | Pending review | Pending review | Pending |
| <a id="gap-act-74"></a>GAP-ACT-74 | Only activated and due digests are sent by the scheduler | Pending review | Pending review | Pending |
| <a id="gap-act-75"></a>GAP-ACT-75 | Visitor SMS buttons require a displayed mobile value | Pending review | Pending review | Pending |
| <a id="gap-act-76"></a>GAP-ACT-76 | CRM-based email and SMS A/B selection | Change | Retain/Integrate | Proposed |
| <a id="gap-act-77"></a>GAP-ACT-77 | The follower wizard adds selected followers | Pending review | Pending review | Pending |
| <a id="gap-act-78"></a>GAP-ACT-78 | The follower wizard removes selected followers | Pending review | Pending review | Pending |
| <a id="gap-act-79"></a>GAP-ACT-79 | Adding followers can send an explicit invitation | Pending review | Pending review | Pending |
| <a id="gap-act-80"></a>GAP-ACT-80 | A digest email recipient can unsubscribe from the email | Change | Configure | Proposed |
| <a id="gap-act-81"></a>GAP-ACT-81 | Deleting a marketing attribution value clears its CRM link | Change | Retain/Integrate | Proposed |
| <a id="gap-act-82"></a>GAP-ACT-82 | Eligible received CRM messages can dispatch configured actions | Pending review | Pending review | Pending |
| <a id="gap-act-83"></a>GAP-ACT-83 | Eligible sent CRM messages can dispatch configured actions | Pending review | Pending review | Pending |
| <a id="gap-act-84"></a>GAP-ACT-84 | Configured CRM Log Note action follows its mail handler | Pending review | Pending review | Pending |
| <a id="gap-act-85"></a>GAP-ACT-85 | Configured CRM Send Email action follows its mail handler | Pending review | Pending review | Pending |
| <a id="gap-act-86"></a>GAP-ACT-86 | Configured CRM Create Activity action follows its mail handler | Pending review | Pending review | Pending |

<a id="assessment-plat"></a>
#### Platform and uncataloged

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-plat-01"></a>GAP-PLAT-01 | CRM calendar capture and privacy | Pending review | Pending review | Pending |
| <a id="gap-plat-02"></a>GAP-PLAT-02 | Outgoing automation webhooks | Pending review | Pending review | Pending |
| <a id="gap-plat-03"></a>GAP-PLAT-03 | CRM mailbox capture | Pending review | Pending review | Pending |
| <a id="gap-plat-04"></a>GAP-PLAT-04 | Org topology | Pending review | Pending review | Pending |
| <a id="gap-plat-05"></a>GAP-PLAT-05 | Edition and capacity | Pending review | Pending review | Pending |
| <a id="gap-plat-06"></a>GAP-PLAT-06 | Field audit and retention | Pending review | Pending review | Pending |
| <a id="gap-plat-07"></a>GAP-PLAT-07 | Odoo connection and middleware choice | Pending review | Pending review | Pending |
| <a id="gap-plat-08"></a>GAP-PLAT-08 | Reference mappings and daily checks | Pending review | Pending review | Pending |
| <a id="gap-plat-09"></a>GAP-PLAT-09 | Service identities and acting-user checks | Pending review | Pending review | Pending |
| <a id="gap-plat-10"></a>GAP-PLAT-10 | Quotation status, replay and partial recovery | Change | Retain/Integrate | Proposed |
| <a id="gap-plat-11"></a>GAP-PLAT-11 | Installed add-on review | Pending review | Pending review | Pending |
| <a id="gap-plat-12"></a>GAP-PLAT-12 | Conversion onto an existing opportunity | Change | Configure | Proposed |
| <a id="gap-plat-13"></a>GAP-PLAT-13 | Owner when converting a queued lead | Change | Configure | Proposed |
| <a id="gap-plat-14"></a>GAP-PLAT-14 | Chatter after conversion | Pending review | Pending review | Pending |

### Direct fits

These proposals use standard Salesforce capabilities without changing the assessed outcome.

| Gap ID | Topic | Business disposition | Delivery fit | Decision status |
| --- | --- | --- | --- | --- |
| <a id="gap-stage-02"></a>GAP-STAGE-02 | Lead form hides the stage control | Keep | Standard | Proposed |
| <a id="gap-score-04"></a>GAP-SCORE-04 | Forecast weights expected revenue by displayed probability | Keep | Standard | Proposed |
| <a id="gap-score-05"></a>GAP-SCORE-05 | Database enforces the probability range | Keep | Standard | Proposed |
| <a id="gap-dupe-04"></a>GAP-DUPE-04 | Merge refuses fewer than two records | Keep | Standard | Proposed |
| <a id="gap-cust-01"></a>GAP-CUST-01 | Retain a customer already linked to the CRM record | Keep | Standard | Proposed |

### Design and catalog trace

Follow the gap ID to its assessment and the design or rule ID to the owning document. `See` points to the gap that owns the rule assignment.

<a id="trace-lead"></a>
#### Lead and opportunity creation trace

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-LEAD-001](#gap-lead-001) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-001](current-state/business-rules-catalog.md#crm-br-001) |
| [GAP-LEAD-002](#gap-lead-002) | [HLD-01](high-level-design.md#hld-01); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-002](current-state/business-rules-catalog.md#crm-br-002); [CRM-BR-225](current-state/business-rules-catalog.md#crm-br-225) |
| [GAP-LEAD-003](#gap-lead-003) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-003](current-state/business-rules-catalog.md#crm-br-003) |
| [GAP-LEAD-004](#gap-lead-004) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-004](current-state/business-rules-catalog.md#crm-br-004); [CRM-BR-176](current-state/business-rules-catalog.md#crm-br-176); [CRM-BR-191](current-state/business-rules-catalog.md#crm-br-191) |
| [GAP-LEAD-005](#gap-lead-005) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-005](current-state/business-rules-catalog.md#crm-br-005); [CRM-BR-201](current-state/business-rules-catalog.md#crm-br-201) |
| [GAP-LEAD-006](#gap-lead-006) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-006](current-state/business-rules-catalog.md#crm-br-006) |
| [GAP-LEAD-007](#gap-lead-007) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-007](current-state/business-rules-catalog.md#crm-br-007); [CRM-BR-196](current-state/business-rules-catalog.md#crm-br-196); [CRM-BR-200](current-state/business-rules-catalog.md#crm-br-200) |
| [GAP-LEAD-008](#gap-lead-008) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-008](current-state/business-rules-catalog.md#crm-br-008) |
| [GAP-LEAD-009](#gap-lead-009) | [INT-05](target-integration-architecture.md#int-05); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-009](current-state/business-rules-catalog.md#crm-br-009); [CRM-BR-154](current-state/business-rules-catalog.md#crm-br-154) |
| [GAP-LEAD-010](#gap-lead-010) | [INT-05](target-integration-architecture.md#int-05); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-010](current-state/business-rules-catalog.md#crm-br-010) |
| [GAP-LEAD-011](#gap-lead-011) | [INT-05](target-integration-architecture.md#int-05); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-011](current-state/business-rules-catalog.md#crm-br-011) |
| [GAP-LEAD-012](#gap-lead-012) | [INT-07](target-integration-architecture.md#int-07); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-012](current-state/business-rules-catalog.md#crm-br-012); [CRM-BR-134](current-state/business-rules-catalog.md#crm-br-134) |
| [GAP-LEAD-013](#gap-lead-013) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-013](current-state/business-rules-catalog.md#crm-br-013); [CRM-BR-135](current-state/business-rules-catalog.md#crm-br-135); [CRM-BR-136](current-state/business-rules-catalog.md#crm-br-136); [CRM-BR-137](current-state/business-rules-catalog.md#crm-br-137); [CRM-BR-138](current-state/business-rules-catalog.md#crm-br-138) |
| [GAP-LEAD-014](#gap-lead-014) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-014](current-state/business-rules-catalog.md#crm-br-014) |
| [GAP-LEAD-015](#gap-lead-015) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-015](current-state/business-rules-catalog.md#crm-br-015) |
| [GAP-LEAD-016](#gap-lead-016) | [INT-03](target-integration-architecture.md#int-03); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-016](current-state/business-rules-catalog.md#crm-br-016) |
| [GAP-LEAD-017](#gap-lead-017) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-017](current-state/business-rules-catalog.md#crm-br-017) |
| [GAP-LEAD-018](#gap-lead-018) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-018](current-state/business-rules-catalog.md#crm-br-018) |
| [GAP-LEAD-019](#gap-lead-019) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-020](current-state/business-rules-catalog.md#crm-br-020) |
| [GAP-LEAD-020](#gap-lead-020) | [HLD-04](high-level-design.md#hld-04); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-021](current-state/business-rules-catalog.md#crm-br-021) |
| [GAP-LEAD-021](#gap-lead-021) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-022](current-state/business-rules-catalog.md#crm-br-022) |
| [GAP-LEAD-022](#gap-lead-022) | [INT-26](target-integration-architecture.md#int-26); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-131](current-state/business-rules-catalog.md#crm-br-131) |
| [GAP-LEAD-023](#gap-lead-023) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-132](current-state/business-rules-catalog.md#crm-br-132) |
| [GAP-LEAD-024](#gap-lead-024) | [INT-07](target-integration-architecture.md#int-07); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-133](current-state/business-rules-catalog.md#crm-br-133) |
| [GAP-LEAD-025](#gap-lead-025) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-139](current-state/business-rules-catalog.md#crm-br-139) |
| [GAP-LEAD-026](#gap-lead-026) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-140](current-state/business-rules-catalog.md#crm-br-140) |
| [GAP-LEAD-027](#gap-lead-027) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-141](current-state/business-rules-catalog.md#crm-br-141) |
| [GAP-LEAD-028](#gap-lead-028) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-142](current-state/business-rules-catalog.md#crm-br-142) |
| [GAP-LEAD-029](#gap-lead-029) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-143](current-state/business-rules-catalog.md#crm-br-143) |
| [GAP-LEAD-030](#gap-lead-030) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-144](current-state/business-rules-catalog.md#crm-br-144) |
| [GAP-LEAD-031](#gap-lead-031) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-145](current-state/business-rules-catalog.md#crm-br-145) |
| [GAP-LEAD-032](#gap-lead-032) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-146](current-state/business-rules-catalog.md#crm-br-146) |
| [GAP-LEAD-033](#gap-lead-033) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-147](current-state/business-rules-catalog.md#crm-br-147) |
| [GAP-LEAD-034](#gap-lead-034) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-148](current-state/business-rules-catalog.md#crm-br-148); [CRM-BR-149](current-state/business-rules-catalog.md#crm-br-149); [CRM-BR-150](current-state/business-rules-catalog.md#crm-br-150) |
| [GAP-LEAD-035](#gap-lead-035) | [INT-01](target-integration-architecture.md#int-01) | [CRM-BR-151](current-state/business-rules-catalog.md#crm-br-151) |
| [GAP-LEAD-036](#gap-lead-036) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-152](current-state/business-rules-catalog.md#crm-br-152) |
| [GAP-LEAD-037](#gap-lead-037) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-153](current-state/business-rules-catalog.md#crm-br-153) |
| [GAP-LEAD-038](#gap-lead-038) | [INT-05](target-integration-architecture.md#int-05); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-155](current-state/business-rules-catalog.md#crm-br-155) |
| [GAP-LEAD-039](#gap-lead-039) | [INT-05](target-integration-architecture.md#int-05); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-156](current-state/business-rules-catalog.md#crm-br-156) |
| [GAP-LEAD-040](#gap-lead-040) | [INT-26](target-integration-architecture.md#int-26); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-157](current-state/business-rules-catalog.md#crm-br-157) |
| [GAP-LEAD-041](#gap-lead-041) | [INT-26](target-integration-architecture.md#int-26); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-158](current-state/business-rules-catalog.md#crm-br-158) |
| [GAP-LEAD-042](#gap-lead-042) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-159](current-state/business-rules-catalog.md#crm-br-159) |
| [GAP-LEAD-043](#gap-lead-043) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-160](current-state/business-rules-catalog.md#crm-br-160) |
| [GAP-LEAD-044](#gap-lead-044) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-161](current-state/business-rules-catalog.md#crm-br-161) |
| [GAP-LEAD-045](#gap-lead-045) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-162](current-state/business-rules-catalog.md#crm-br-162) |
| [GAP-LEAD-046](#gap-lead-046) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-163](current-state/business-rules-catalog.md#crm-br-163) |
| [GAP-LEAD-047](#gap-lead-047) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-164](current-state/business-rules-catalog.md#crm-br-164) |
| [GAP-LEAD-048](#gap-lead-048) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-165](current-state/business-rules-catalog.md#crm-br-165) |
| [GAP-LEAD-049](#gap-lead-049) | [INT-08](target-integration-architecture.md#int-08); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-166](current-state/business-rules-catalog.md#crm-br-166) |
| [GAP-LEAD-050](#gap-lead-050) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-167](current-state/business-rules-catalog.md#crm-br-167) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-LEAD-051](#gap-lead-051) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-168](current-state/business-rules-catalog.md#crm-br-168) |
| [GAP-LEAD-052](#gap-lead-052) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-169](current-state/business-rules-catalog.md#crm-br-169) |
| [GAP-LEAD-053](#gap-lead-053) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-170](current-state/business-rules-catalog.md#crm-br-170) |
| [GAP-LEAD-054](#gap-lead-054) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-171](current-state/business-rules-catalog.md#crm-br-171) |
| [GAP-LEAD-055](#gap-lead-055) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-172](current-state/business-rules-catalog.md#crm-br-172) |
| [GAP-LEAD-056](#gap-lead-056) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-173](current-state/business-rules-catalog.md#crm-br-173) |
| [GAP-LEAD-057](#gap-lead-057) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-174](current-state/business-rules-catalog.md#crm-br-174) |
| [GAP-LEAD-058](#gap-lead-058) | [INT-30](target-integration-architecture.md#int-30); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-175](current-state/business-rules-catalog.md#crm-br-175) |
| [GAP-LEAD-059](#gap-lead-059) | [HLD-02](high-level-design.md#hld-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-177](current-state/business-rules-catalog.md#crm-br-177) |
| [GAP-LEAD-060](#gap-lead-060) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-178](current-state/business-rules-catalog.md#crm-br-178) |
| [GAP-LEAD-061](#gap-lead-061) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-179](current-state/business-rules-catalog.md#crm-br-179) |
| [GAP-LEAD-062](#gap-lead-062) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-180](current-state/business-rules-catalog.md#crm-br-180) |
| [GAP-LEAD-063](#gap-lead-063) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-181](current-state/business-rules-catalog.md#crm-br-181) |
| [GAP-LEAD-064](#gap-lead-064) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-182](current-state/business-rules-catalog.md#crm-br-182) |
| [GAP-LEAD-065](#gap-lead-065) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-183](current-state/business-rules-catalog.md#crm-br-183) |
| [GAP-LEAD-066](#gap-lead-066) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-184](current-state/business-rules-catalog.md#crm-br-184) |
| [GAP-LEAD-067](#gap-lead-067) | [INT-01](target-integration-architecture.md#int-01); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-185](current-state/business-rules-catalog.md#crm-br-185) |
| [GAP-LEAD-068](#gap-lead-068) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-186](current-state/business-rules-catalog.md#crm-br-186) |
| [GAP-LEAD-069](#gap-lead-069) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-187](current-state/business-rules-catalog.md#crm-br-187) |
| [GAP-LEAD-070](#gap-lead-070) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-188](current-state/business-rules-catalog.md#crm-br-188) |
| [GAP-LEAD-071](#gap-lead-071) | [HLD-12](high-level-design.md#hld-12); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-189](current-state/business-rules-catalog.md#crm-br-189) |
| [GAP-LEAD-072](#gap-lead-072) | [HLD-01](high-level-design.md#hld-01); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-190](current-state/business-rules-catalog.md#crm-br-190) |
| [GAP-LEAD-073](#gap-lead-073) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-192](current-state/business-rules-catalog.md#crm-br-192) |
| [GAP-LEAD-074](#gap-lead-074) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-193](current-state/business-rules-catalog.md#crm-br-193) |
| [GAP-LEAD-075](#gap-lead-075) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-194](current-state/business-rules-catalog.md#crm-br-194) |
| [GAP-LEAD-076](#gap-lead-076) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-195](current-state/business-rules-catalog.md#crm-br-195) |
| [GAP-LEAD-077](#gap-lead-077) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-197](current-state/business-rules-catalog.md#crm-br-197) |
| [GAP-LEAD-078](#gap-lead-078) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-198](current-state/business-rules-catalog.md#crm-br-198) |
| [GAP-LEAD-079](#gap-lead-079) | [INT-02](target-integration-architecture.md#int-02); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-199](current-state/business-rules-catalog.md#crm-br-199) |
| [GAP-LEAD-080](#gap-lead-080) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-202](current-state/business-rules-catalog.md#crm-br-202) |
| [GAP-LEAD-081](#gap-lead-081) | [INT-14](target-integration-architecture.md#int-14); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-203](current-state/business-rules-catalog.md#crm-br-203); [CRM-BR-208](current-state/business-rules-catalog.md#crm-br-208) |
| [GAP-LEAD-082](#gap-lead-082) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-204](current-state/business-rules-catalog.md#crm-br-204) |
| [GAP-LEAD-083](#gap-lead-083) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-205](current-state/business-rules-catalog.md#crm-br-205) |
| [GAP-LEAD-084](#gap-lead-084) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-206](current-state/business-rules-catalog.md#crm-br-206) |
| [GAP-LEAD-085](#gap-lead-085) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-207](current-state/business-rules-catalog.md#crm-br-207) |
| [GAP-LEAD-086](#gap-lead-086) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-209](current-state/business-rules-catalog.md#crm-br-209) |
| [GAP-LEAD-087](#gap-lead-087) | [INT-14](target-integration-architecture.md#int-14); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-210](current-state/business-rules-catalog.md#crm-br-210) |
| [GAP-LEAD-088](#gap-lead-088) | [INT-13](target-integration-architecture.md#int-13); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-211](current-state/business-rules-catalog.md#crm-br-211) |
| [GAP-LEAD-089](#gap-lead-089) | [INT-06](target-integration-architecture.md#int-06); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-212](current-state/business-rules-catalog.md#crm-br-212) |
| [GAP-LEAD-090](#gap-lead-090) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-213](current-state/business-rules-catalog.md#crm-br-213) |
| [GAP-LEAD-091](#gap-lead-091) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-214](current-state/business-rules-catalog.md#crm-br-214) |
| [GAP-LEAD-092](#gap-lead-092) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-215](current-state/business-rules-catalog.md#crm-br-215) |
| [GAP-LEAD-093](#gap-lead-093) | [INT-10](target-integration-architecture.md#int-10); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-216](current-state/business-rules-catalog.md#crm-br-216) |
| [GAP-LEAD-094](#gap-lead-094) | [INT-03](target-integration-architecture.md#int-03); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-217](current-state/business-rules-catalog.md#crm-br-217) |
| [GAP-LEAD-095](#gap-lead-095) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-218](current-state/business-rules-catalog.md#crm-br-218) |
| [GAP-LEAD-096](#gap-lead-096) | [INT-28](target-integration-architecture.md#int-28); [INT-02](target-integration-architecture.md#int-02) | [CRM-BR-219](current-state/business-rules-catalog.md#crm-br-219) |
| [GAP-LEAD-097](#gap-lead-097) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-220](current-state/business-rules-catalog.md#crm-br-220) |
| [GAP-LEAD-098](#gap-lead-098) | [INT-29](target-integration-architecture.md#int-29); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-221](current-state/business-rules-catalog.md#crm-br-221) |
| [GAP-LEAD-099](#gap-lead-099) | [INT-29](target-integration-architecture.md#int-29); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-222](current-state/business-rules-catalog.md#crm-br-222) |
| [GAP-LEAD-100](#gap-lead-100) | [INT-19](target-integration-architecture.md#int-19); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-223](current-state/business-rules-catalog.md#crm-br-223); [CRM-BR-224](current-state/business-rules-catalog.md#crm-br-224) |

Part 3

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-LEAD-101](#gap-lead-101) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-226](current-state/business-rules-catalog.md#crm-br-226) |
| [GAP-LEAD-102](#gap-lead-102) | [HLD-01](high-level-design.md#hld-01) | [CRM-BR-227](current-state/business-rules-catalog.md#crm-br-227) |
| [GAP-LEAD-103](#gap-lead-103) | [HLD-13](high-level-design.md#hld-13); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-228](current-state/business-rules-catalog.md#crm-br-228) |
| [GAP-LEAD-104](#gap-lead-104) | [INT-12](target-integration-architecture.md#int-12); [INT-17](target-integration-architecture.md#int-17) | [CRM-BR-737](current-state/business-rules-catalog.md#crm-br-737) |
| [GAP-LEAD-105](#gap-lead-105) | [INT-09](target-integration-architecture.md#int-09); [HLD-01](high-level-design.md#hld-01) | [CRM-BR-738](current-state/business-rules-catalog.md#crm-br-738) |

<a id="trace-stage"></a>
#### Stage transitions trace

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-STAGE-01](#gap-stage-01) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-023](current-state/business-rules-catalog.md#crm-br-023) |
| [GAP-STAGE-02](#gap-stage-02) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-024](current-state/business-rules-catalog.md#crm-br-024) |
| [GAP-STAGE-03](#gap-stage-03) | [HLD-02](high-level-design.md#hld-02); [HLD-03](high-level-design.md#hld-03); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-025](current-state/business-rules-catalog.md#crm-br-025) |
| [GAP-STAGE-04](#gap-stage-04) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-026](current-state/business-rules-catalog.md#crm-br-026) |
| [GAP-STAGE-05](#gap-stage-05) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-027](current-state/business-rules-catalog.md#crm-br-027) |
| [GAP-STAGE-06](#gap-stage-06) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-028](current-state/business-rules-catalog.md#crm-br-028) |
| [GAP-STAGE-07](#gap-stage-07) | [INT-10](target-integration-architecture.md#int-10); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-029](current-state/business-rules-catalog.md#crm-br-029) |
| [GAP-STAGE-08](#gap-stage-08) | [INT-10](target-integration-architecture.md#int-10); [HLD-02](high-level-design.md#hld-02); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-229](current-state/business-rules-catalog.md#crm-br-229) |
| [GAP-STAGE-09](#gap-stage-09) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-230](current-state/business-rules-catalog.md#crm-br-230) |
| [GAP-STAGE-10](#gap-stage-10) | [HLD-02](high-level-design.md#hld-02); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-231](current-state/business-rules-catalog.md#crm-br-231) |
| [GAP-STAGE-11](#gap-stage-11) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-232](current-state/business-rules-catalog.md#crm-br-232) |
| [GAP-STAGE-12](#gap-stage-12) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-233](current-state/business-rules-catalog.md#crm-br-233) |
| [GAP-STAGE-13](#gap-stage-13) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-234](current-state/business-rules-catalog.md#crm-br-234) |
| [GAP-STAGE-14](#gap-stage-14) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-235](current-state/business-rules-catalog.md#crm-br-235) |
| [GAP-STAGE-15](#gap-stage-15) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-236](current-state/business-rules-catalog.md#crm-br-236) |
| [GAP-STAGE-16](#gap-stage-16) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-237](current-state/business-rules-catalog.md#crm-br-237) |
| [GAP-STAGE-17](#gap-stage-17) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-238](current-state/business-rules-catalog.md#crm-br-238) |
| [GAP-STAGE-18](#gap-stage-18) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-239](current-state/business-rules-catalog.md#crm-br-239) |
| [GAP-STAGE-19](#gap-stage-19) | [HLD-02](high-level-design.md#hld-02) | [CRM-BR-240](current-state/business-rules-catalog.md#crm-br-240) |
| [GAP-STAGE-20](#gap-stage-20) | [INT-10](target-integration-architecture.md#int-10); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-241](current-state/business-rules-catalog.md#crm-br-241) |
| [GAP-STAGE-21](#gap-stage-21) | [HLD-13](high-level-design.md#hld-13); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-242](current-state/business-rules-catalog.md#crm-br-242) |

<a id="trace-outc"></a>
#### Won and lost outcomes trace

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-OUTC-01](#gap-outc-01) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-030](current-state/business-rules-catalog.md#crm-br-030) |
| [GAP-OUTC-02](#gap-outc-02) | [HLD-03](high-level-design.md#hld-03); [HLD-02](high-level-design.md#hld-02) | [CRM-BR-031](current-state/business-rules-catalog.md#crm-br-031) |
| [GAP-OUTC-03](#gap-outc-03) | [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-032](current-state/business-rules-catalog.md#crm-br-032); [CRM-BR-034](current-state/business-rules-catalog.md#crm-br-034) |
| [GAP-OUTC-04](#gap-outc-04) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-033](current-state/business-rules-catalog.md#crm-br-033) |
| [GAP-OUTC-05](#gap-outc-05) | [HLD-03](high-level-design.md#hld-03); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-035](current-state/business-rules-catalog.md#crm-br-035) |
| [GAP-OUTC-06](#gap-outc-06) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-036](current-state/business-rules-catalog.md#crm-br-036) |
| [GAP-OUTC-07](#gap-outc-07) | [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-037](current-state/business-rules-catalog.md#crm-br-037) |
| [GAP-OUTC-08](#gap-outc-08) | [HLD-03](high-level-design.md#hld-03); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-038](current-state/business-rules-catalog.md#crm-br-038); [CRM-BR-250](current-state/business-rules-catalog.md#crm-br-250); [CRM-BR-251](current-state/business-rules-catalog.md#crm-br-251) |
| [GAP-OUTC-09](#gap-outc-09) | [INT-25](target-integration-architecture.md#int-25); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-039](current-state/business-rules-catalog.md#crm-br-039); [CRM-BR-040](current-state/business-rules-catalog.md#crm-br-040) |
| [GAP-OUTC-10](#gap-outc-10) | [INT-29](target-integration-architecture.md#int-29); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-041](current-state/business-rules-catalog.md#crm-br-041) |
| [GAP-OUTC-11](#gap-outc-11) | [INT-29](target-integration-architecture.md#int-29); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-243](current-state/business-rules-catalog.md#crm-br-243) |
| [GAP-OUTC-12](#gap-outc-12) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-244](current-state/business-rules-catalog.md#crm-br-244) |
| [GAP-OUTC-13](#gap-outc-13) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-245](current-state/business-rules-catalog.md#crm-br-245) |
| [GAP-OUTC-14](#gap-outc-14) | [HLD-03](high-level-design.md#hld-03); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-246](current-state/business-rules-catalog.md#crm-br-246); [CRM-BR-247](current-state/business-rules-catalog.md#crm-br-247); [CRM-BR-249](current-state/business-rules-catalog.md#crm-br-249); [CRM-BR-252](current-state/business-rules-catalog.md#crm-br-252) |
| [GAP-OUTC-15](#gap-outc-15) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-248](current-state/business-rules-catalog.md#crm-br-248) |
| [GAP-OUTC-16](#gap-outc-16) | [HLD-12](high-level-design.md#hld-12); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-253](current-state/business-rules-catalog.md#crm-br-253); [CRM-BR-254](current-state/business-rules-catalog.md#crm-br-254) |
| [GAP-OUTC-17](#gap-outc-17) | [HLD-03](high-level-design.md#hld-03) | [CRM-BR-255](current-state/business-rules-catalog.md#crm-br-255) |

<a id="trace-asgn"></a>
#### Assignment and reassignment trace

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-ASGN-01](#gap-asgn-01) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-042](current-state/business-rules-catalog.md#crm-br-042) |
| [GAP-ASGN-02](#gap-asgn-02) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-043](current-state/business-rules-catalog.md#crm-br-043) |
| [GAP-ASGN-03](#gap-asgn-03) | [HLD-09](high-level-design.md#hld-09); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-044](current-state/business-rules-catalog.md#crm-br-044) |
| [GAP-ASGN-04](#gap-asgn-04) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-045](current-state/business-rules-catalog.md#crm-br-045) |
| [GAP-ASGN-05](#gap-asgn-05) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-046](current-state/business-rules-catalog.md#crm-br-046) |
| [GAP-ASGN-06](#gap-asgn-06) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-047](current-state/business-rules-catalog.md#crm-br-047) |
| [GAP-ASGN-07](#gap-asgn-07) | [HLD-04](high-level-design.md#hld-04); [INT-02](target-integration-architecture.md#int-02); [INT-05](target-integration-architecture.md#int-05) | [CRM-BR-048](current-state/business-rules-catalog.md#crm-br-048) |
| [GAP-ASGN-08](#gap-asgn-08) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049); [CRM-BR-050](current-state/business-rules-catalog.md#crm-br-050); [CRM-BR-051](current-state/business-rules-catalog.md#crm-br-051); [CRM-BR-282](current-state/business-rules-catalog.md#crm-br-282); [CRM-BR-283](current-state/business-rules-catalog.md#crm-br-283); [CRM-BR-284](current-state/business-rules-catalog.md#crm-br-284); [CRM-BR-285](current-state/business-rules-catalog.md#crm-br-285); [CRM-BR-286](current-state/business-rules-catalog.md#crm-br-286); [CRM-BR-287](current-state/business-rules-catalog.md#crm-br-287); [CRM-BR-288](current-state/business-rules-catalog.md#crm-br-288); [CRM-BR-289](current-state/business-rules-catalog.md#crm-br-289); [CRM-BR-290](current-state/business-rules-catalog.md#crm-br-290); [CRM-BR-291](current-state/business-rules-catalog.md#crm-br-291) |
| [GAP-ASGN-09](#gap-asgn-09) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-052](current-state/business-rules-catalog.md#crm-br-052); [CRM-BR-055](current-state/business-rules-catalog.md#crm-br-055); [CRM-BR-056](current-state/business-rules-catalog.md#crm-br-056); [CRM-BR-293](current-state/business-rules-catalog.md#crm-br-293); [CRM-BR-294](current-state/business-rules-catalog.md#crm-br-294); [CRM-BR-295](current-state/business-rules-catalog.md#crm-br-295) |
| [GAP-ASGN-10](#gap-asgn-10) | [HLD-04](high-level-design.md#hld-04); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-053](current-state/business-rules-catalog.md#crm-br-053) |
| [GAP-ASGN-11](#gap-asgn-11) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-054](current-state/business-rules-catalog.md#crm-br-054) |
| [GAP-ASGN-12](#gap-asgn-12) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-057](current-state/business-rules-catalog.md#crm-br-057) |
| [GAP-ASGN-13](#gap-asgn-13) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-058](current-state/business-rules-catalog.md#crm-br-058) |
| [GAP-ASGN-14](#gap-asgn-14) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-059](current-state/business-rules-catalog.md#crm-br-059) |
| [GAP-ASGN-15](#gap-asgn-15) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-256](current-state/business-rules-catalog.md#crm-br-256) |
| [GAP-ASGN-16](#gap-asgn-16) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-257](current-state/business-rules-catalog.md#crm-br-257) |
| [GAP-ASGN-17](#gap-asgn-17) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-258](current-state/business-rules-catalog.md#crm-br-258) |
| [GAP-ASGN-18](#gap-asgn-18) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-259](current-state/business-rules-catalog.md#crm-br-259) |
| [GAP-ASGN-19](#gap-asgn-19) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-260](current-state/business-rules-catalog.md#crm-br-260) |
| [GAP-ASGN-20](#gap-asgn-20) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-261](current-state/business-rules-catalog.md#crm-br-261) |
| [GAP-ASGN-21](#gap-asgn-21) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-262](current-state/business-rules-catalog.md#crm-br-262) |
| [GAP-ASGN-22](#gap-asgn-22) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-263](current-state/business-rules-catalog.md#crm-br-263) |
| [GAP-ASGN-23](#gap-asgn-23) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-264](current-state/business-rules-catalog.md#crm-br-264) |
| [GAP-ASGN-24](#gap-asgn-24) | [HLD-09](high-level-design.md#hld-09); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-265](current-state/business-rules-catalog.md#crm-br-265) |
| [GAP-ASGN-25](#gap-asgn-25) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-266](current-state/business-rules-catalog.md#crm-br-266) |
| [GAP-ASGN-26](#gap-asgn-26) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-267](current-state/business-rules-catalog.md#crm-br-267) |
| [GAP-ASGN-27](#gap-asgn-27) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-268](current-state/business-rules-catalog.md#crm-br-268) |
| [GAP-ASGN-28](#gap-asgn-28) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-269](current-state/business-rules-catalog.md#crm-br-269) |
| [GAP-ASGN-29](#gap-asgn-29) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-270](current-state/business-rules-catalog.md#crm-br-270) |
| [GAP-ASGN-30](#gap-asgn-30) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-271](current-state/business-rules-catalog.md#crm-br-271) |
| [GAP-ASGN-31](#gap-asgn-31) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-272](current-state/business-rules-catalog.md#crm-br-272) |
| [GAP-ASGN-32](#gap-asgn-32) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-273](current-state/business-rules-catalog.md#crm-br-273) |
| [GAP-ASGN-33](#gap-asgn-33) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-274](current-state/business-rules-catalog.md#crm-br-274) |
| [GAP-ASGN-34](#gap-asgn-34) | [HLD-04](high-level-design.md#hld-04); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-275](current-state/business-rules-catalog.md#crm-br-275); [CRM-BR-276](current-state/business-rules-catalog.md#crm-br-276) |
| [GAP-ASGN-35](#gap-asgn-35) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-277](current-state/business-rules-catalog.md#crm-br-277) |
| [GAP-ASGN-36](#gap-asgn-36) | [HLD-04](high-level-design.md#hld-04); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-279](current-state/business-rules-catalog.md#crm-br-279) |
| [GAP-ASGN-37](#gap-asgn-37) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-280](current-state/business-rules-catalog.md#crm-br-280) |
| [GAP-ASGN-38](#gap-asgn-38) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-281](current-state/business-rules-catalog.md#crm-br-281) |
| [GAP-ASGN-39](#gap-asgn-39) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-292](current-state/business-rules-catalog.md#crm-br-292) |
| [GAP-ASGN-40](#gap-asgn-40) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-296](current-state/business-rules-catalog.md#crm-br-296) |
| [GAP-ASGN-41](#gap-asgn-41) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-297](current-state/business-rules-catalog.md#crm-br-297) |
| [GAP-ASGN-42](#gap-asgn-42) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-298](current-state/business-rules-catalog.md#crm-br-298) |
| [GAP-ASGN-43](#gap-asgn-43) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-299](current-state/business-rules-catalog.md#crm-br-299) |
| [GAP-ASGN-44](#gap-asgn-44) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-300](current-state/business-rules-catalog.md#crm-br-300) |
| [GAP-ASGN-45](#gap-asgn-45) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-301](current-state/business-rules-catalog.md#crm-br-301) |
| [GAP-ASGN-46](#gap-asgn-46) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-302](current-state/business-rules-catalog.md#crm-br-302) |
| [GAP-ASGN-47](#gap-asgn-47) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-303](current-state/business-rules-catalog.md#crm-br-303) |
| [GAP-ASGN-48](#gap-asgn-48) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-304](current-state/business-rules-catalog.md#crm-br-304) |
| [GAP-ASGN-49](#gap-asgn-49) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-305](current-state/business-rules-catalog.md#crm-br-305) |
| [GAP-ASGN-50](#gap-asgn-50) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-306](current-state/business-rules-catalog.md#crm-br-306) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-ASGN-51](#gap-asgn-51) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-307](current-state/business-rules-catalog.md#crm-br-307) |
| [GAP-ASGN-52](#gap-asgn-52) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-308](current-state/business-rules-catalog.md#crm-br-308) |
| [GAP-ASGN-53](#gap-asgn-53) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-309](current-state/business-rules-catalog.md#crm-br-309); [CRM-BR-310](current-state/business-rules-catalog.md#crm-br-310); [CRM-BR-311](current-state/business-rules-catalog.md#crm-br-311); [CRM-BR-312](current-state/business-rules-catalog.md#crm-br-312) |
| [GAP-ASGN-54](#gap-asgn-54) | [INT-11](target-integration-architecture.md#int-11); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-313](current-state/business-rules-catalog.md#crm-br-313) |
| [GAP-ASGN-55](#gap-asgn-55) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-314](current-state/business-rules-catalog.md#crm-br-314) |
| [GAP-ASGN-56](#gap-asgn-56) | [INT-10](target-integration-architecture.md#int-10); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-315](current-state/business-rules-catalog.md#crm-br-315) |
| [GAP-ASGN-57](#gap-asgn-57) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-317](current-state/business-rules-catalog.md#crm-br-317) |
| [GAP-ASGN-58](#gap-asgn-58) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-318](current-state/business-rules-catalog.md#crm-br-318) |
| [GAP-ASGN-59](#gap-asgn-59) | [HLD-04](high-level-design.md#hld-04) | [CRM-BR-739](current-state/business-rules-catalog.md#crm-br-739) |

<a id="trace-score"></a>
#### Scoring and probability trace

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-SCORE-01](#gap-score-01) | [HLD-05](high-level-design.md#hld-05); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-061](current-state/business-rules-catalog.md#crm-br-061); [CRM-BR-062](current-state/business-rules-catalog.md#crm-br-062); [CRM-BR-066](current-state/business-rules-catalog.md#crm-br-066); [CRM-BR-330](current-state/business-rules-catalog.md#crm-br-330) |
| [GAP-SCORE-02](#gap-score-02) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-063](current-state/business-rules-catalog.md#crm-br-063); [CRM-BR-065](current-state/business-rules-catalog.md#crm-br-065); [CRM-BR-319](current-state/business-rules-catalog.md#crm-br-319); [CRM-BR-321](current-state/business-rules-catalog.md#crm-br-321); [CRM-BR-322](current-state/business-rules-catalog.md#crm-br-322); [CRM-BR-323](current-state/business-rules-catalog.md#crm-br-323); [CRM-BR-324](current-state/business-rules-catalog.md#crm-br-324); [CRM-BR-325](current-state/business-rules-catalog.md#crm-br-325); [CRM-BR-326](current-state/business-rules-catalog.md#crm-br-326); [CRM-BR-327](current-state/business-rules-catalog.md#crm-br-327); [CRM-BR-328](current-state/business-rules-catalog.md#crm-br-328) |
| [GAP-SCORE-03](#gap-score-03) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-064](current-state/business-rules-catalog.md#crm-br-064) |
| [GAP-SCORE-04](#gap-score-04) | [HLD-12](high-level-design.md#hld-12); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-067](current-state/business-rules-catalog.md#crm-br-067) |
| [GAP-SCORE-05](#gap-score-05) | [HLD-05](high-level-design.md#hld-05); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-068](current-state/business-rules-catalog.md#crm-br-068) |
| [GAP-SCORE-06](#gap-score-06) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-069](current-state/business-rules-catalog.md#crm-br-069) |
| [GAP-SCORE-07](#gap-score-07) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-320](current-state/business-rules-catalog.md#crm-br-320) |
| [GAP-SCORE-08](#gap-score-08) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-329](current-state/business-rules-catalog.md#crm-br-329) |
| [GAP-SCORE-09](#gap-score-09) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-331](current-state/business-rules-catalog.md#crm-br-331) |
| [GAP-SCORE-10](#gap-score-10) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-332](current-state/business-rules-catalog.md#crm-br-332) |
| [GAP-SCORE-11](#gap-score-11) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-333](current-state/business-rules-catalog.md#crm-br-333) |
| [GAP-SCORE-12](#gap-score-12) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-334](current-state/business-rules-catalog.md#crm-br-334) |
| [GAP-SCORE-13](#gap-score-13) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-335](current-state/business-rules-catalog.md#crm-br-335) |
| [GAP-SCORE-14](#gap-score-14) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-336](current-state/business-rules-catalog.md#crm-br-336) |
| [GAP-SCORE-15](#gap-score-15) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-337](current-state/business-rules-catalog.md#crm-br-337) |
| [GAP-SCORE-16](#gap-score-16) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-338](current-state/business-rules-catalog.md#crm-br-338) |
| [GAP-SCORE-17](#gap-score-17) | [HLD-05](high-level-design.md#hld-05) | [CRM-BR-339](current-state/business-rules-catalog.md#crm-br-339) |
| [GAP-SCORE-18](#gap-score-18) | [HLD-12](high-level-design.md#hld-12); [HLD-05](high-level-design.md#hld-05) | [CRM-BR-340](current-state/business-rules-catalog.md#crm-br-340); [CRM-BR-341](current-state/business-rules-catalog.md#crm-br-341); [CRM-BR-342](current-state/business-rules-catalog.md#crm-br-342); [CRM-BR-344](current-state/business-rules-catalog.md#crm-br-344); [CRM-BR-345](current-state/business-rules-catalog.md#crm-br-345); [CRM-BR-346](current-state/business-rules-catalog.md#crm-br-346); [CRM-BR-347](current-state/business-rules-catalog.md#crm-br-347); [CRM-BR-348](current-state/business-rules-catalog.md#crm-br-348); [CRM-BR-349](current-state/business-rules-catalog.md#crm-br-349); [CRM-BR-350](current-state/business-rules-catalog.md#crm-br-350); [CRM-BR-351](current-state/business-rules-catalog.md#crm-br-351); [CRM-BR-352](current-state/business-rules-catalog.md#crm-br-352); [CRM-BR-353](current-state/business-rules-catalog.md#crm-br-353); [CRM-BR-354](current-state/business-rules-catalog.md#crm-br-354) |
| [GAP-SCORE-19](#gap-score-19) | [HLD-12](high-level-design.md#hld-12); [ARC-03](target-state-architecture.md#arc-03); [INT-26](target-integration-architecture.md#int-26) | [CRM-BR-343](current-state/business-rules-catalog.md#crm-br-343) |

<a id="trace-dupe"></a>
#### Duplicate detection and merge trace

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-DUPE-01](#gap-dupe-01) | [HLD-06](high-level-design.md#hld-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-070](current-state/business-rules-catalog.md#crm-br-070); [CRM-BR-356](current-state/business-rules-catalog.md#crm-br-356) |
| [GAP-DUPE-02](#gap-dupe-02) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-071](current-state/business-rules-catalog.md#crm-br-071) |
| [GAP-DUPE-03](#gap-dupe-03) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-072](current-state/business-rules-catalog.md#crm-br-072); [CRM-BR-366](current-state/business-rules-catalog.md#crm-br-366) |
| [GAP-DUPE-04](#gap-dupe-04) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-073](current-state/business-rules-catalog.md#crm-br-073) |
| [GAP-DUPE-05](#gap-dupe-05) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-074](current-state/business-rules-catalog.md#crm-br-074) |
| [GAP-DUPE-06](#gap-dupe-06) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-075](current-state/business-rules-catalog.md#crm-br-075) |
| [GAP-DUPE-07](#gap-dupe-07) | [HLD-06](high-level-design.md#hld-06); [INT-19](target-integration-architecture.md#int-19) | [CRM-BR-076](current-state/business-rules-catalog.md#crm-br-076) |
| [GAP-DUPE-08](#gap-dupe-08) | [INT-21](target-integration-architecture.md#int-21); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-077](current-state/business-rules-catalog.md#crm-br-077) |
| [GAP-DUPE-09](#gap-dupe-09) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-078](current-state/business-rules-catalog.md#crm-br-078) |
| [GAP-DUPE-10](#gap-dupe-10) | [INT-30](target-integration-architecture.md#int-30); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-355](current-state/business-rules-catalog.md#crm-br-355) |
| [GAP-DUPE-11](#gap-dupe-11) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-357](current-state/business-rules-catalog.md#crm-br-357) |
| [GAP-DUPE-12](#gap-dupe-12) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-358](current-state/business-rules-catalog.md#crm-br-358) |
| [GAP-DUPE-13](#gap-dupe-13) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-359](current-state/business-rules-catalog.md#crm-br-359) |
| [GAP-DUPE-14](#gap-dupe-14) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-360](current-state/business-rules-catalog.md#crm-br-360) |
| [GAP-DUPE-15](#gap-dupe-15) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-361](current-state/business-rules-catalog.md#crm-br-361) |
| [GAP-DUPE-16](#gap-dupe-16) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-362](current-state/business-rules-catalog.md#crm-br-362) |
| [GAP-DUPE-17](#gap-dupe-17) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-363](current-state/business-rules-catalog.md#crm-br-363) |
| [GAP-DUPE-18](#gap-dupe-18) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-364](current-state/business-rules-catalog.md#crm-br-364) |
| [GAP-DUPE-19](#gap-dupe-19) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-365](current-state/business-rules-catalog.md#crm-br-365) |
| [GAP-DUPE-20](#gap-dupe-20) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-367](current-state/business-rules-catalog.md#crm-br-367) |
| [GAP-DUPE-21](#gap-dupe-21) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-368](current-state/business-rules-catalog.md#crm-br-368) |
| [GAP-DUPE-22](#gap-dupe-22) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-369](current-state/business-rules-catalog.md#crm-br-369) |
| [GAP-DUPE-23](#gap-dupe-23) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-370](current-state/business-rules-catalog.md#crm-br-370) |
| [GAP-DUPE-24](#gap-dupe-24) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-371](current-state/business-rules-catalog.md#crm-br-371) |
| [GAP-DUPE-25](#gap-dupe-25) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-372](current-state/business-rules-catalog.md#crm-br-372) |
| [GAP-DUPE-26](#gap-dupe-26) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-373](current-state/business-rules-catalog.md#crm-br-373) |
| [GAP-DUPE-27](#gap-dupe-27) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-374](current-state/business-rules-catalog.md#crm-br-374) |
| [GAP-DUPE-28](#gap-dupe-28) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-375](current-state/business-rules-catalog.md#crm-br-375) |
| [GAP-DUPE-29](#gap-dupe-29) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-376](current-state/business-rules-catalog.md#crm-br-376) |
| [GAP-DUPE-30](#gap-dupe-30) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-377](current-state/business-rules-catalog.md#crm-br-377) |
| [GAP-DUPE-31](#gap-dupe-31) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-378](current-state/business-rules-catalog.md#crm-br-378) |
| [GAP-DUPE-32](#gap-dupe-32) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-379](current-state/business-rules-catalog.md#crm-br-379) |
| [GAP-DUPE-33](#gap-dupe-33) | [INT-19](target-integration-architecture.md#int-19); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-380](current-state/business-rules-catalog.md#crm-br-380) |
| [GAP-DUPE-34](#gap-dupe-34) | [INT-08](target-integration-architecture.md#int-08); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-381](current-state/business-rules-catalog.md#crm-br-381) |
| [GAP-DUPE-35](#gap-dupe-35) | [INT-30](target-integration-architecture.md#int-30); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-382](current-state/business-rules-catalog.md#crm-br-382) |
| [GAP-DUPE-36](#gap-dupe-36) | [INT-10](target-integration-architecture.md#int-10); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-383](current-state/business-rules-catalog.md#crm-br-383) |
| [GAP-DUPE-37](#gap-dupe-37) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-384](current-state/business-rules-catalog.md#crm-br-384) |
| [GAP-DUPE-38](#gap-dupe-38) | [INT-09](target-integration-architecture.md#int-09); [HLD-06](high-level-design.md#hld-06) | [CRM-BR-385](current-state/business-rules-catalog.md#crm-br-385) |
| [GAP-DUPE-39](#gap-dupe-39) | [HLD-06](high-level-design.md#hld-06) | [CRM-BR-386](current-state/business-rules-catalog.md#crm-br-386) |

<a id="trace-conv"></a>
#### Conversion trace

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-CONV-01](#gap-conv-01) | [HLD-07](high-level-design.md#hld-07); [HLD-03](high-level-design.md#hld-03) | [CRM-BR-079](current-state/business-rules-catalog.md#crm-br-079) |
| [GAP-CONV-02](#gap-conv-02) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-080](current-state/business-rules-catalog.md#crm-br-080) |
| [GAP-CONV-03](#gap-conv-03) | [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-081](current-state/business-rules-catalog.md#crm-br-081) |
| [GAP-CONV-04](#gap-conv-04) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-082](current-state/business-rules-catalog.md#crm-br-082) |
| [GAP-CONV-05](#gap-conv-05) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-083](current-state/business-rules-catalog.md#crm-br-083); [CRM-BR-394](current-state/business-rules-catalog.md#crm-br-394); [CRM-BR-399](current-state/business-rules-catalog.md#crm-br-399); [CRM-BR-400](current-state/business-rules-catalog.md#crm-br-400); [CRM-BR-736](current-state/business-rules-catalog.md#crm-br-736) |
| [GAP-CONV-06](#gap-conv-06) | [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-084](current-state/business-rules-catalog.md#crm-br-084) |
| [GAP-CONV-07](#gap-conv-07) | [INT-10](target-integration-architecture.md#int-10); [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-085](current-state/business-rules-catalog.md#crm-br-085); [CRM-BR-392](current-state/business-rules-catalog.md#crm-br-392) |
| [GAP-CONV-08](#gap-conv-08) | [INT-25](target-integration-architecture.md#int-25); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-086](current-state/business-rules-catalog.md#crm-br-086) |
| [GAP-CONV-09](#gap-conv-09) | [INT-10](target-integration-architecture.md#int-10); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-387](current-state/business-rules-catalog.md#crm-br-387) |
| [GAP-CONV-10](#gap-conv-10) | [INT-29](target-integration-architecture.md#int-29); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-388](current-state/business-rules-catalog.md#crm-br-388) |
| [GAP-CONV-11](#gap-conv-11) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-389](current-state/business-rules-catalog.md#crm-br-389) |
| [GAP-CONV-12](#gap-conv-12) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | [CRM-BR-390](current-state/business-rules-catalog.md#crm-br-390) |
| [GAP-CONV-13](#gap-conv-13) | [INT-10](target-integration-architecture.md#int-10); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-391](current-state/business-rules-catalog.md#crm-br-391) |
| [GAP-CONV-14](#gap-conv-14) | [INT-10](target-integration-architecture.md#int-10); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-393](current-state/business-rules-catalog.md#crm-br-393) |
| [GAP-CONV-15](#gap-conv-15) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-395](current-state/business-rules-catalog.md#crm-br-395) |
| [GAP-CONV-16](#gap-conv-16) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-396](current-state/business-rules-catalog.md#crm-br-396) |
| [GAP-CONV-17](#gap-conv-17) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-397](current-state/business-rules-catalog.md#crm-br-397) |
| [GAP-CONV-18](#gap-conv-18) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-398](current-state/business-rules-catalog.md#crm-br-398) |
| [GAP-CONV-19](#gap-conv-19) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-401](current-state/business-rules-catalog.md#crm-br-401) |
| [GAP-CONV-20](#gap-conv-20) | [HLD-07](high-level-design.md#hld-07) | [CRM-BR-402](current-state/business-rules-catalog.md#crm-br-402) |

<a id="trace-cust"></a>
#### Customer linkage trace

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-CUST-01](#gap-cust-01) | [HLD-08](high-level-design.md#hld-08); [HLD-07](high-level-design.md#hld-07) | [CRM-BR-087](current-state/business-rules-catalog.md#crm-br-087) |
| [GAP-CUST-02](#gap-cust-02) | [INT-15](target-integration-architecture.md#int-15); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-088](current-state/business-rules-catalog.md#crm-br-088) |
| [GAP-CUST-03](#gap-cust-03) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-089](current-state/business-rules-catalog.md#crm-br-089) |
| [GAP-CUST-04](#gap-cust-04) | [HLD-08](high-level-design.md#hld-08); [INT-15](target-integration-architecture.md#int-15); [ARC-03](target-state-architecture.md#arc-03) | [CRM-BR-090](current-state/business-rules-catalog.md#crm-br-090); [CRM-BR-419](current-state/business-rules-catalog.md#crm-br-419) |
| [GAP-CUST-05](#gap-cust-05) | [INT-10](target-integration-architecture.md#int-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-091](current-state/business-rules-catalog.md#crm-br-091) |
| [GAP-CUST-06](#gap-cust-06) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-092](current-state/business-rules-catalog.md#crm-br-092) |
| [GAP-CUST-07](#gap-cust-07) | [INT-01](target-integration-architecture.md#int-01); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-093](current-state/business-rules-catalog.md#crm-br-093) |
| [GAP-CUST-08](#gap-cust-08) | [HLD-08](high-level-design.md#hld-08); [INT-15](target-integration-architecture.md#int-15) | [CRM-BR-094](current-state/business-rules-catalog.md#crm-br-094) |
| [GAP-CUST-09](#gap-cust-09) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-095](current-state/business-rules-catalog.md#crm-br-095) |
| [GAP-CUST-10](#gap-cust-10) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-096](current-state/business-rules-catalog.md#crm-br-096) |
| [GAP-CUST-11](#gap-cust-11) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-403](current-state/business-rules-catalog.md#crm-br-403) |
| [GAP-CUST-12](#gap-cust-12) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-404](current-state/business-rules-catalog.md#crm-br-404) |
| [GAP-CUST-13](#gap-cust-13) | [INT-11](target-integration-architecture.md#int-11); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-405](current-state/business-rules-catalog.md#crm-br-405); [CRM-BR-408](current-state/business-rules-catalog.md#crm-br-408) |
| [GAP-CUST-14](#gap-cust-14) | [INT-11](target-integration-architecture.md#int-11); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-406](current-state/business-rules-catalog.md#crm-br-406) |
| [GAP-CUST-15](#gap-cust-15) | [INT-11](target-integration-architecture.md#int-11); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-407](current-state/business-rules-catalog.md#crm-br-407) |
| [GAP-CUST-16](#gap-cust-16) | [INT-06](target-integration-architecture.md#int-06); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-409](current-state/business-rules-catalog.md#crm-br-409) |
| [GAP-CUST-17](#gap-cust-17) | [INT-05](target-integration-architecture.md#int-05); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-410](current-state/business-rules-catalog.md#crm-br-410) |
| [GAP-CUST-18](#gap-cust-18) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-411](current-state/business-rules-catalog.md#crm-br-411) |
| [GAP-CUST-19](#gap-cust-19) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-412](current-state/business-rules-catalog.md#crm-br-412) |
| [GAP-CUST-20](#gap-cust-20) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-413](current-state/business-rules-catalog.md#crm-br-413) |
| [GAP-CUST-21](#gap-cust-21) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-414](current-state/business-rules-catalog.md#crm-br-414) |
| [GAP-CUST-22](#gap-cust-22) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-415](current-state/business-rules-catalog.md#crm-br-415) |
| [GAP-CUST-23](#gap-cust-23) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-416](current-state/business-rules-catalog.md#crm-br-416) |
| [GAP-CUST-24](#gap-cust-24) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-417](current-state/business-rules-catalog.md#crm-br-417) |
| [GAP-CUST-25](#gap-cust-25) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-418](current-state/business-rules-catalog.md#crm-br-418) |
| [GAP-CUST-26](#gap-cust-26) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-420](current-state/business-rules-catalog.md#crm-br-420) |
| [GAP-CUST-27](#gap-cust-27) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-421](current-state/business-rules-catalog.md#crm-br-421) |
| [GAP-CUST-28](#gap-cust-28) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-422](current-state/business-rules-catalog.md#crm-br-422) |
| [GAP-CUST-29](#gap-cust-29) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-423](current-state/business-rules-catalog.md#crm-br-423) |
| [GAP-CUST-30](#gap-cust-30) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-424](current-state/business-rules-catalog.md#crm-br-424) |
| [GAP-CUST-31](#gap-cust-31) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-425](current-state/business-rules-catalog.md#crm-br-425) |
| [GAP-CUST-32](#gap-cust-32) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-426](current-state/business-rules-catalog.md#crm-br-426) |
| [GAP-CUST-33](#gap-cust-33) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-427](current-state/business-rules-catalog.md#crm-br-427) |
| [GAP-CUST-34](#gap-cust-34) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-428](current-state/business-rules-catalog.md#crm-br-428) |
| [GAP-CUST-35](#gap-cust-35) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-429](current-state/business-rules-catalog.md#crm-br-429) |
| [GAP-CUST-36](#gap-cust-36) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-430](current-state/business-rules-catalog.md#crm-br-430) |
| [GAP-CUST-37](#gap-cust-37) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-431](current-state/business-rules-catalog.md#crm-br-431) |
| [GAP-CUST-38](#gap-cust-38) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-432](current-state/business-rules-catalog.md#crm-br-432) |
| [GAP-CUST-39](#gap-cust-39) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-433](current-state/business-rules-catalog.md#crm-br-433) |
| [GAP-CUST-40](#gap-cust-40) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-434](current-state/business-rules-catalog.md#crm-br-434) |
| [GAP-CUST-41](#gap-cust-41) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-435](current-state/business-rules-catalog.md#crm-br-435) |
| [GAP-CUST-42](#gap-cust-42) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-436](current-state/business-rules-catalog.md#crm-br-436) |
| [GAP-CUST-43](#gap-cust-43) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-437](current-state/business-rules-catalog.md#crm-br-437) |
| [GAP-CUST-44](#gap-cust-44) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-438](current-state/business-rules-catalog.md#crm-br-438) |
| [GAP-CUST-45](#gap-cust-45) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-439](current-state/business-rules-catalog.md#crm-br-439) |
| [GAP-CUST-46](#gap-cust-46) | [INT-21](target-integration-architecture.md#int-21); [INT-01](target-integration-architecture.md#int-01); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-440](current-state/business-rules-catalog.md#crm-br-440) |
| [GAP-CUST-47](#gap-cust-47) | [INT-32](target-integration-architecture.md#int-32); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-441](current-state/business-rules-catalog.md#crm-br-441) |
| [GAP-CUST-48](#gap-cust-48) | [INT-27](target-integration-architecture.md#int-27); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-442](current-state/business-rules-catalog.md#crm-br-442) |
| [GAP-CUST-49](#gap-cust-49) | [INT-21](target-integration-architecture.md#int-21); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-443](current-state/business-rules-catalog.md#crm-br-443); [CRM-BR-444](current-state/business-rules-catalog.md#crm-br-444) |
| [GAP-CUST-50](#gap-cust-50) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-445](current-state/business-rules-catalog.md#crm-br-445) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-CUST-51](#gap-cust-51) | [INT-21](target-integration-architecture.md#int-21); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-446](current-state/business-rules-catalog.md#crm-br-446) |
| [GAP-CUST-52](#gap-cust-52) | [INT-10](target-integration-architecture.md#int-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-448](current-state/business-rules-catalog.md#crm-br-448) |
| [GAP-CUST-53](#gap-cust-53) | [INT-10](target-integration-architecture.md#int-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-449](current-state/business-rules-catalog.md#crm-br-449) |
| [GAP-CUST-54](#gap-cust-54) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-450](current-state/business-rules-catalog.md#crm-br-450) |
| [GAP-CUST-55](#gap-cust-55) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-451](current-state/business-rules-catalog.md#crm-br-451) |
| [GAP-CUST-56](#gap-cust-56) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-452](current-state/business-rules-catalog.md#crm-br-452) |
| [GAP-CUST-57](#gap-cust-57) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-453](current-state/business-rules-catalog.md#crm-br-453) |
| [GAP-CUST-58](#gap-cust-58) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-454](current-state/business-rules-catalog.md#crm-br-454) |
| [GAP-CUST-59](#gap-cust-59) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-455](current-state/business-rules-catalog.md#crm-br-455) |
| [GAP-CUST-60](#gap-cust-60) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-456](current-state/business-rules-catalog.md#crm-br-456) |
| [GAP-CUST-61](#gap-cust-61) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-457](current-state/business-rules-catalog.md#crm-br-457) |
| [GAP-CUST-62](#gap-cust-62) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-458](current-state/business-rules-catalog.md#crm-br-458) |
| [GAP-CUST-63](#gap-cust-63) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-459](current-state/business-rules-catalog.md#crm-br-459) |
| [GAP-CUST-64](#gap-cust-64) | [INT-09](target-integration-architecture.md#int-09); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-460](current-state/business-rules-catalog.md#crm-br-460) |
| [GAP-CUST-65](#gap-cust-65) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-461](current-state/business-rules-catalog.md#crm-br-461) |
| [GAP-CUST-66](#gap-cust-66) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-462](current-state/business-rules-catalog.md#crm-br-462) |
| [GAP-CUST-67](#gap-cust-67) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-463](current-state/business-rules-catalog.md#crm-br-463); [CRM-BR-464](current-state/business-rules-catalog.md#crm-br-464) |
| [GAP-CUST-68](#gap-cust-68) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-465](current-state/business-rules-catalog.md#crm-br-465) |
| [GAP-CUST-69](#gap-cust-69) | [INT-03](target-integration-architecture.md#int-03); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-466](current-state/business-rules-catalog.md#crm-br-466) |
| [GAP-CUST-70](#gap-cust-70) | [HLD-08](high-level-design.md#hld-08) | [CRM-BR-740](current-state/business-rules-catalog.md#crm-br-740) |

<a id="trace-vis"></a>
#### Record visibility trace

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-VIS-001](#gap-vis-001) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-097](current-state/business-rules-catalog.md#crm-br-097); [CRM-BR-098](current-state/business-rules-catalog.md#crm-br-098) |
| [GAP-VIS-002](#gap-vis-002) | [HLD-09](high-level-design.md#hld-09); [ARC-01](target-state-architecture.md#arc-01) | [CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099) |
| [GAP-VIS-003](#gap-vis-003) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-100](current-state/business-rules-catalog.md#crm-br-100) |
| [GAP-VIS-004](#gap-vis-004) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-101](current-state/business-rules-catalog.md#crm-br-101) |
| [GAP-VIS-005](#gap-vis-005) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-102](current-state/business-rules-catalog.md#crm-br-102) |
| [GAP-VIS-006](#gap-vis-006) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-103](current-state/business-rules-catalog.md#crm-br-103) |
| [GAP-VIS-007](#gap-vis-007) | [HLD-09](high-level-design.md#hld-09); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-104](current-state/business-rules-catalog.md#crm-br-104) |
| [GAP-VIS-008](#gap-vis-008) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-106](current-state/business-rules-catalog.md#crm-br-106) |
| [GAP-VIS-009](#gap-vis-009) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-107](current-state/business-rules-catalog.md#crm-br-107) |
| [GAP-VIS-010](#gap-vis-010) | [HLD-13](high-level-design.md#hld-13) | [CRM-BR-108](current-state/business-rules-catalog.md#crm-br-108) |
| [GAP-VIS-011](#gap-vis-011) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-109](current-state/business-rules-catalog.md#crm-br-109) |
| [GAP-VIS-012](#gap-vis-012) | [INT-05](target-integration-architecture.md#int-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-110](current-state/business-rules-catalog.md#crm-br-110); [CRM-BR-559](current-state/business-rules-catalog.md#crm-br-559) |
| [GAP-VIS-013](#gap-vis-013) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-467](current-state/business-rules-catalog.md#crm-br-467) |
| [GAP-VIS-014](#gap-vis-014) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-468](current-state/business-rules-catalog.md#crm-br-468) |
| [GAP-VIS-015](#gap-vis-015) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-469](current-state/business-rules-catalog.md#crm-br-469) |
| [GAP-VIS-016](#gap-vis-016) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-470](current-state/business-rules-catalog.md#crm-br-470) |
| [GAP-VIS-017](#gap-vis-017) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-471](current-state/business-rules-catalog.md#crm-br-471) |
| [GAP-VIS-018](#gap-vis-018) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-472](current-state/business-rules-catalog.md#crm-br-472) |
| [GAP-VIS-019](#gap-vis-019) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-473](current-state/business-rules-catalog.md#crm-br-473) |
| [GAP-VIS-020](#gap-vis-020) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-474](current-state/business-rules-catalog.md#crm-br-474) |
| [GAP-VIS-021](#gap-vis-021) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-475](current-state/business-rules-catalog.md#crm-br-475) |
| [GAP-VIS-022](#gap-vis-022) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-476](current-state/business-rules-catalog.md#crm-br-476) |
| [GAP-VIS-023](#gap-vis-023) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-477](current-state/business-rules-catalog.md#crm-br-477); [CRM-BR-478](current-state/business-rules-catalog.md#crm-br-478); [CRM-BR-484](current-state/business-rules-catalog.md#crm-br-484); [CRM-BR-485](current-state/business-rules-catalog.md#crm-br-485); [CRM-BR-486](current-state/business-rules-catalog.md#crm-br-486); [CRM-BR-487](current-state/business-rules-catalog.md#crm-br-487); [CRM-BR-493](current-state/business-rules-catalog.md#crm-br-493); [CRM-BR-494](current-state/business-rules-catalog.md#crm-br-494); [CRM-BR-539](current-state/business-rules-catalog.md#crm-br-539); [CRM-BR-542](current-state/business-rules-catalog.md#crm-br-542) |
| [GAP-VIS-024](#gap-vis-024) | [INT-06](target-integration-architecture.md#int-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-479](current-state/business-rules-catalog.md#crm-br-479) |
| [GAP-VIS-025](#gap-vis-025) | [INT-06](target-integration-architecture.md#int-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-480](current-state/business-rules-catalog.md#crm-br-480) |
| [GAP-VIS-026](#gap-vis-026) | [INT-06](target-integration-architecture.md#int-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-481](current-state/business-rules-catalog.md#crm-br-481) |
| [GAP-VIS-027](#gap-vis-027) | [INT-06](target-integration-architecture.md#int-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-482](current-state/business-rules-catalog.md#crm-br-482) |
| [GAP-VIS-028](#gap-vis-028) | [INT-06](target-integration-architecture.md#int-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-483](current-state/business-rules-catalog.md#crm-br-483) |
| [GAP-VIS-029](#gap-vis-029) | [INT-06](target-integration-architecture.md#int-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-488](current-state/business-rules-catalog.md#crm-br-488) |
| [GAP-VIS-030](#gap-vis-030) | [INT-05](target-integration-architecture.md#int-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-489](current-state/business-rules-catalog.md#crm-br-489) |
| [GAP-VIS-031](#gap-vis-031) | [INT-05](target-integration-architecture.md#int-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-490](current-state/business-rules-catalog.md#crm-br-490) |
| [GAP-VIS-032](#gap-vis-032) | [INT-05](target-integration-architecture.md#int-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-491](current-state/business-rules-catalog.md#crm-br-491) |
| [GAP-VIS-033](#gap-vis-033) | [INT-05](target-integration-architecture.md#int-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-492](current-state/business-rules-catalog.md#crm-br-492) |
| [GAP-VIS-034](#gap-vis-034) | [INT-05](target-integration-architecture.md#int-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-495](current-state/business-rules-catalog.md#crm-br-495) |
| [GAP-VIS-035](#gap-vis-035) | [INT-05](target-integration-architecture.md#int-05); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-496](current-state/business-rules-catalog.md#crm-br-496) |
| [GAP-VIS-036](#gap-vis-036) | [INT-08](target-integration-architecture.md#int-08); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-497](current-state/business-rules-catalog.md#crm-br-497) |
| [GAP-VIS-037](#gap-vis-037) | [INT-08](target-integration-architecture.md#int-08); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-498](current-state/business-rules-catalog.md#crm-br-498) |
| [GAP-VIS-038](#gap-vis-038) | [INT-08](target-integration-architecture.md#int-08); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-499](current-state/business-rules-catalog.md#crm-br-499) |
| [GAP-VIS-039](#gap-vis-039) | [INT-30](target-integration-architecture.md#int-30); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-500](current-state/business-rules-catalog.md#crm-br-500) |
| [GAP-VIS-040](#gap-vis-040) | [INT-30](target-integration-architecture.md#int-30); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-501](current-state/business-rules-catalog.md#crm-br-501) |
| [GAP-VIS-041](#gap-vis-041) | [INT-30](target-integration-architecture.md#int-30); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-502](current-state/business-rules-catalog.md#crm-br-502) |
| [GAP-VIS-042](#gap-vis-042) | [INT-30](target-integration-architecture.md#int-30); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-503](current-state/business-rules-catalog.md#crm-br-503) |
| [GAP-VIS-043](#gap-vis-043) | [INT-30](target-integration-architecture.md#int-30); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-504](current-state/business-rules-catalog.md#crm-br-504) |
| [GAP-VIS-044](#gap-vis-044) | [INT-30](target-integration-architecture.md#int-30); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-505](current-state/business-rules-catalog.md#crm-br-505) |
| [GAP-VIS-045](#gap-vis-045) | [INT-30](target-integration-architecture.md#int-30); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-506](current-state/business-rules-catalog.md#crm-br-506) |
| [GAP-VIS-046](#gap-vis-046) | [INT-30](target-integration-architecture.md#int-30); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-507](current-state/business-rules-catalog.md#crm-br-507) |
| [GAP-VIS-047](#gap-vis-047) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-508](current-state/business-rules-catalog.md#crm-br-508) |
| [GAP-VIS-048](#gap-vis-048) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-509](current-state/business-rules-catalog.md#crm-br-509) |
| [GAP-VIS-049](#gap-vis-049) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-510](current-state/business-rules-catalog.md#crm-br-510) |
| [GAP-VIS-050](#gap-vis-050) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-511](current-state/business-rules-catalog.md#crm-br-511) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-VIS-051](#gap-vis-051) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-512](current-state/business-rules-catalog.md#crm-br-512) |
| [GAP-VIS-052](#gap-vis-052) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-513](current-state/business-rules-catalog.md#crm-br-513) |
| [GAP-VIS-053](#gap-vis-053) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-514](current-state/business-rules-catalog.md#crm-br-514) |
| [GAP-VIS-054](#gap-vis-054) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-515](current-state/business-rules-catalog.md#crm-br-515) |
| [GAP-VIS-055](#gap-vis-055) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-516](current-state/business-rules-catalog.md#crm-br-516) |
| [GAP-VIS-056](#gap-vis-056) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-517](current-state/business-rules-catalog.md#crm-br-517) |
| [GAP-VIS-057](#gap-vis-057) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-518](current-state/business-rules-catalog.md#crm-br-518) |
| [GAP-VIS-058](#gap-vis-058) | [INT-21](target-integration-architecture.md#int-21); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-519](current-state/business-rules-catalog.md#crm-br-519) |
| [GAP-VIS-059](#gap-vis-059) | [INT-21](target-integration-architecture.md#int-21); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-520](current-state/business-rules-catalog.md#crm-br-520) |
| [GAP-VIS-060](#gap-vis-060) | [INT-21](target-integration-architecture.md#int-21); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-521](current-state/business-rules-catalog.md#crm-br-521) |
| [GAP-VIS-061](#gap-vis-061) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-522](current-state/business-rules-catalog.md#crm-br-522) |
| [GAP-VIS-062](#gap-vis-062) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-523](current-state/business-rules-catalog.md#crm-br-523) |
| [GAP-VIS-063](#gap-vis-063) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-524](current-state/business-rules-catalog.md#crm-br-524) |
| [GAP-VIS-064](#gap-vis-064) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-525](current-state/business-rules-catalog.md#crm-br-525) |
| [GAP-VIS-065](#gap-vis-065) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-526](current-state/business-rules-catalog.md#crm-br-526) |
| [GAP-VIS-066](#gap-vis-066) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-527](current-state/business-rules-catalog.md#crm-br-527) |
| [GAP-VIS-067](#gap-vis-067) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-528](current-state/business-rules-catalog.md#crm-br-528) |
| [GAP-VIS-068](#gap-vis-068) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-529](current-state/business-rules-catalog.md#crm-br-529) |
| [GAP-VIS-069](#gap-vis-069) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-530](current-state/business-rules-catalog.md#crm-br-530) |
| [GAP-VIS-070](#gap-vis-070) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-531](current-state/business-rules-catalog.md#crm-br-531) |
| [GAP-VIS-071](#gap-vis-071) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-532](current-state/business-rules-catalog.md#crm-br-532) |
| [GAP-VIS-072](#gap-vis-072) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-533](current-state/business-rules-catalog.md#crm-br-533) |
| [GAP-VIS-073](#gap-vis-073) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-534](current-state/business-rules-catalog.md#crm-br-534) |
| [GAP-VIS-074](#gap-vis-074) | [INT-23](target-integration-architecture.md#int-23); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-535](current-state/business-rules-catalog.md#crm-br-535) |
| [GAP-VIS-075](#gap-vis-075) | [INT-23](target-integration-architecture.md#int-23); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-536](current-state/business-rules-catalog.md#crm-br-536) |
| [GAP-VIS-076](#gap-vis-076) | [INT-21](target-integration-architecture.md#int-21); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-537](current-state/business-rules-catalog.md#crm-br-537) |
| [GAP-VIS-077](#gap-vis-077) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-538](current-state/business-rules-catalog.md#crm-br-538) |
| [GAP-VIS-078](#gap-vis-078) | [INT-22](target-integration-architecture.md#int-22); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-540](current-state/business-rules-catalog.md#crm-br-540) |
| [GAP-VIS-079](#gap-vis-079) | [INT-22](target-integration-architecture.md#int-22); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-541](current-state/business-rules-catalog.md#crm-br-541) |
| [GAP-VIS-080](#gap-vis-080) | [INT-15](target-integration-architecture.md#int-15); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-543](current-state/business-rules-catalog.md#crm-br-543) |
| [GAP-VIS-081](#gap-vis-081) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-544](current-state/business-rules-catalog.md#crm-br-544) |
| [GAP-VIS-082](#gap-vis-082) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-545](current-state/business-rules-catalog.md#crm-br-545) |
| [GAP-VIS-083](#gap-vis-083) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-546](current-state/business-rules-catalog.md#crm-br-546) |
| [GAP-VIS-084](#gap-vis-084) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-547](current-state/business-rules-catalog.md#crm-br-547) |
| [GAP-VIS-085](#gap-vis-085) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-548](current-state/business-rules-catalog.md#crm-br-548) |
| [GAP-VIS-086](#gap-vis-086) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-549](current-state/business-rules-catalog.md#crm-br-549) |
| [GAP-VIS-087](#gap-vis-087) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-550](current-state/business-rules-catalog.md#crm-br-550) |
| [GAP-VIS-088](#gap-vis-088) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-551](current-state/business-rules-catalog.md#crm-br-551) |
| [GAP-VIS-089](#gap-vis-089) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-552](current-state/business-rules-catalog.md#crm-br-552) |
| [GAP-VIS-090](#gap-vis-090) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-553](current-state/business-rules-catalog.md#crm-br-553) |
| [GAP-VIS-091](#gap-vis-091) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-554](current-state/business-rules-catalog.md#crm-br-554) |
| [GAP-VIS-092](#gap-vis-092) | [HLD-02](high-level-design.md#hld-02); [HLD-09](high-level-design.md#hld-09); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-555](current-state/business-rules-catalog.md#crm-br-555) |
| [GAP-VIS-093](#gap-vis-093) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-556](current-state/business-rules-catalog.md#crm-br-556) |
| [GAP-VIS-094](#gap-vis-094) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-557](current-state/business-rules-catalog.md#crm-br-557) |
| [GAP-VIS-095](#gap-vis-095) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-558](current-state/business-rules-catalog.md#crm-br-558) |
| [GAP-VIS-096](#gap-vis-096) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-560](current-state/business-rules-catalog.md#crm-br-560) |
| [GAP-VIS-097](#gap-vis-097) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-561](current-state/business-rules-catalog.md#crm-br-561) |
| [GAP-VIS-098](#gap-vis-098) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-562](current-state/business-rules-catalog.md#crm-br-562) |
| [GAP-VIS-099](#gap-vis-099) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-563](current-state/business-rules-catalog.md#crm-br-563) |
| [GAP-VIS-100](#gap-vis-100) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-564](current-state/business-rules-catalog.md#crm-br-564) |

Part 3

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-VIS-101](#gap-vis-101) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-565](current-state/business-rules-catalog.md#crm-br-565) |
| [GAP-VIS-102](#gap-vis-102) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-566](current-state/business-rules-catalog.md#crm-br-566) |
| [GAP-VIS-103](#gap-vis-103) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-567](current-state/business-rules-catalog.md#crm-br-567) |
| [GAP-VIS-104](#gap-vis-104) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-568](current-state/business-rules-catalog.md#crm-br-568) |
| [GAP-VIS-105](#gap-vis-105) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-569](current-state/business-rules-catalog.md#crm-br-569) |
| [GAP-VIS-106](#gap-vis-106) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-570](current-state/business-rules-catalog.md#crm-br-570) |
| [GAP-VIS-107](#gap-vis-107) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-571](current-state/business-rules-catalog.md#crm-br-571) |
| [GAP-VIS-108](#gap-vis-108) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-572](current-state/business-rules-catalog.md#crm-br-572) |
| [GAP-VIS-109](#gap-vis-109) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-573](current-state/business-rules-catalog.md#crm-br-573) |
| [GAP-VIS-110](#gap-vis-110) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-574](current-state/business-rules-catalog.md#crm-br-574) |
| [GAP-VIS-111](#gap-vis-111) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-575](current-state/business-rules-catalog.md#crm-br-575) |
| [GAP-VIS-112](#gap-vis-112) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-576](current-state/business-rules-catalog.md#crm-br-576) |
| [GAP-VIS-113](#gap-vis-113) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-577](current-state/business-rules-catalog.md#crm-br-577) |
| [GAP-VIS-114](#gap-vis-114) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-578](current-state/business-rules-catalog.md#crm-br-578) |
| [GAP-VIS-115](#gap-vis-115) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-579](current-state/business-rules-catalog.md#crm-br-579) |
| [GAP-VIS-116](#gap-vis-116) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-580](current-state/business-rules-catalog.md#crm-br-580) |
| [GAP-VIS-117](#gap-vis-117) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-581](current-state/business-rules-catalog.md#crm-br-581) |
| [GAP-VIS-118](#gap-vis-118) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-582](current-state/business-rules-catalog.md#crm-br-582) |
| [GAP-VIS-119](#gap-vis-119) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-583](current-state/business-rules-catalog.md#crm-br-583) |
| [GAP-VIS-120](#gap-vis-120) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-584](current-state/business-rules-catalog.md#crm-br-584) |
| [GAP-VIS-121](#gap-vis-121) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-585](current-state/business-rules-catalog.md#crm-br-585) |
| [GAP-VIS-122](#gap-vis-122) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-586](current-state/business-rules-catalog.md#crm-br-586) |
| [GAP-VIS-123](#gap-vis-123) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-587](current-state/business-rules-catalog.md#crm-br-587) |
| [GAP-VIS-124](#gap-vis-124) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-588](current-state/business-rules-catalog.md#crm-br-588) |
| [GAP-VIS-125](#gap-vis-125) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-589](current-state/business-rules-catalog.md#crm-br-589) |
| [GAP-VIS-126](#gap-vis-126) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-590](current-state/business-rules-catalog.md#crm-br-590) |
| [GAP-VIS-127](#gap-vis-127) | [INT-10](target-integration-architecture.md#int-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-591](current-state/business-rules-catalog.md#crm-br-591) |
| [GAP-VIS-128](#gap-vis-128) | [INT-03](target-integration-architecture.md#int-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-592](current-state/business-rules-catalog.md#crm-br-592) |
| [GAP-VIS-129](#gap-vis-129) | [INT-03](target-integration-architecture.md#int-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-593](current-state/business-rules-catalog.md#crm-br-593) |
| [GAP-VIS-130](#gap-vis-130) | [INT-03](target-integration-architecture.md#int-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-594](current-state/business-rules-catalog.md#crm-br-594) |
| [GAP-VIS-131](#gap-vis-131) | [INT-03](target-integration-architecture.md#int-03); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-595](current-state/business-rules-catalog.md#crm-br-595) |
| [GAP-VIS-132](#gap-vis-132) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-596](current-state/business-rules-catalog.md#crm-br-596) |
| [GAP-VIS-133](#gap-vis-133) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-597](current-state/business-rules-catalog.md#crm-br-597) |
| [GAP-VIS-134](#gap-vis-134) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-598](current-state/business-rules-catalog.md#crm-br-598) |
| [GAP-VIS-135](#gap-vis-135) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-599](current-state/business-rules-catalog.md#crm-br-599) |
| [GAP-VIS-136](#gap-vis-136) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-600](current-state/business-rules-catalog.md#crm-br-600) |
| [GAP-VIS-137](#gap-vis-137) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-601](current-state/business-rules-catalog.md#crm-br-601) |
| [GAP-VIS-138](#gap-vis-138) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-602](current-state/business-rules-catalog.md#crm-br-602) |
| [GAP-VIS-139](#gap-vis-139) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-603](current-state/business-rules-catalog.md#crm-br-603) |
| [GAP-VIS-140](#gap-vis-140) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-604](current-state/business-rules-catalog.md#crm-br-604) |
| [GAP-VIS-141](#gap-vis-141) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-605](current-state/business-rules-catalog.md#crm-br-605) |
| [GAP-VIS-142](#gap-vis-142) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-606](current-state/business-rules-catalog.md#crm-br-606) |
| [GAP-VIS-143](#gap-vis-143) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-607](current-state/business-rules-catalog.md#crm-br-607) |
| [GAP-VIS-144](#gap-vis-144) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-608](current-state/business-rules-catalog.md#crm-br-608) |
| [GAP-VIS-145](#gap-vis-145) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-609](current-state/business-rules-catalog.md#crm-br-609) |
| [GAP-VIS-146](#gap-vis-146) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-610](current-state/business-rules-catalog.md#crm-br-610) |
| [GAP-VIS-147](#gap-vis-147) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-611](current-state/business-rules-catalog.md#crm-br-611) |
| [GAP-VIS-148](#gap-vis-148) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-612](current-state/business-rules-catalog.md#crm-br-612) |
| [GAP-VIS-149](#gap-vis-149) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-613](current-state/business-rules-catalog.md#crm-br-613) |
| [GAP-VIS-150](#gap-vis-150) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-614](current-state/business-rules-catalog.md#crm-br-614) |

Part 4

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-VIS-151](#gap-vis-151) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-615](current-state/business-rules-catalog.md#crm-br-615) |
| [GAP-VIS-152](#gap-vis-152) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-616](current-state/business-rules-catalog.md#crm-br-616) |
| [GAP-VIS-153](#gap-vis-153) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-617](current-state/business-rules-catalog.md#crm-br-617) |
| [GAP-VIS-154](#gap-vis-154) | [INT-24](target-integration-architecture.md#int-24); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-618](current-state/business-rules-catalog.md#crm-br-618) |
| [GAP-VIS-155](#gap-vis-155) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-619](current-state/business-rules-catalog.md#crm-br-619) |
| [GAP-VIS-156](#gap-vis-156) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-620](current-state/business-rules-catalog.md#crm-br-620) |
| [GAP-VIS-157](#gap-vis-157) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-621](current-state/business-rules-catalog.md#crm-br-621) |
| [GAP-VIS-158](#gap-vis-158) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-622](current-state/business-rules-catalog.md#crm-br-622) |
| [GAP-VIS-159](#gap-vis-159) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-623](current-state/business-rules-catalog.md#crm-br-623) |
| [GAP-VIS-160](#gap-vis-160) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-624](current-state/business-rules-catalog.md#crm-br-624) |
| [GAP-VIS-161](#gap-vis-161) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-625](current-state/business-rules-catalog.md#crm-br-625) |
| [GAP-VIS-162](#gap-vis-162) | [HLD-13](high-level-design.md#hld-13); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-626](current-state/business-rules-catalog.md#crm-br-626) |
| [GAP-VIS-163](#gap-vis-163) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-627](current-state/business-rules-catalog.md#crm-br-627) |
| [GAP-VIS-164](#gap-vis-164) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-628](current-state/business-rules-catalog.md#crm-br-628) |
| [GAP-VIS-165](#gap-vis-165) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-629](current-state/business-rules-catalog.md#crm-br-629) |
| [GAP-VIS-166](#gap-vis-166) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-630](current-state/business-rules-catalog.md#crm-br-630) |
| [GAP-VIS-167](#gap-vis-167) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-631](current-state/business-rules-catalog.md#crm-br-631) |
| [GAP-VIS-168](#gap-vis-168) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-632](current-state/business-rules-catalog.md#crm-br-632) |
| [GAP-VIS-169](#gap-vis-169) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-633](current-state/business-rules-catalog.md#crm-br-633) |
| [GAP-VIS-170](#gap-vis-170) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-634](current-state/business-rules-catalog.md#crm-br-634) |
| [GAP-VIS-171](#gap-vis-171) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-635](current-state/business-rules-catalog.md#crm-br-635) |
| [GAP-VIS-172](#gap-vis-172) | [HLD-09](high-level-design.md#hld-09) | [CRM-BR-636](current-state/business-rules-catalog.md#crm-br-636) |
| [GAP-VIS-173](#gap-vis-173) | [HLD-06](high-level-design.md#hld-06); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-741](current-state/business-rules-catalog.md#crm-br-741) |

<a id="trace-quote"></a>
#### Quotation handoff trace

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-QUOTE-01](#gap-quote-01) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-111](current-state/business-rules-catalog.md#crm-br-111) |
| [GAP-QUOTE-02](#gap-quote-02) | [INT-15](target-integration-architecture.md#int-15); [HLD-10](high-level-design.md#hld-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-112](current-state/business-rules-catalog.md#crm-br-112); [CRM-BR-641](current-state/business-rules-catalog.md#crm-br-641) |
| [GAP-QUOTE-03](#gap-quote-03) | [INT-19](target-integration-architecture.md#int-19); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-113](current-state/business-rules-catalog.md#crm-br-113); [CRM-BR-647](current-state/business-rules-catalog.md#crm-br-647) |
| [GAP-QUOTE-04](#gap-quote-04) | [INT-18](target-integration-architecture.md#int-18); [HLD-10](high-level-design.md#hld-10); [HLD-09](high-level-design.md#hld-09) | [CRM-BR-114](current-state/business-rules-catalog.md#crm-br-114); [CRM-BR-115](current-state/business-rules-catalog.md#crm-br-115) |
| [GAP-QUOTE-05](#gap-quote-05) | [INT-17](target-integration-architecture.md#int-17); [HLD-10](high-level-design.md#hld-10); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-116](current-state/business-rules-catalog.md#crm-br-116) |
| [GAP-QUOTE-06](#gap-quote-06) | [INT-16](target-integration-architecture.md#int-16); [INT-20](target-integration-architecture.md#int-20); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-117](current-state/business-rules-catalog.md#crm-br-117) |
| [GAP-QUOTE-07](#gap-quote-07) | [INT-16](target-integration-architecture.md#int-16); [INT-20](target-integration-architecture.md#int-20); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-118](current-state/business-rules-catalog.md#crm-br-118) |
| [GAP-QUOTE-08](#gap-quote-08) | [HLD-10](high-level-design.md#hld-10); [INT-16](target-integration-architecture.md#int-16) | [CRM-BR-637](current-state/business-rules-catalog.md#crm-br-637); [CRM-BR-651](current-state/business-rules-catalog.md#crm-br-651) |
| [GAP-QUOTE-09](#gap-quote-09) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10); [HLD-13](high-level-design.md#hld-13) | [CRM-BR-638](current-state/business-rules-catalog.md#crm-br-638) |
| [GAP-QUOTE-10](#gap-quote-10) | [INT-18](target-integration-architecture.md#int-18); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-639](current-state/business-rules-catalog.md#crm-br-639); [CRM-BR-640](current-state/business-rules-catalog.md#crm-br-640); [CRM-BR-649](current-state/business-rules-catalog.md#crm-br-649); [CRM-BR-650](current-state/business-rules-catalog.md#crm-br-650) |
| [GAP-QUOTE-11](#gap-quote-11) | [INT-15](target-integration-architecture.md#int-15); [HLD-10](high-level-design.md#hld-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-642](current-state/business-rules-catalog.md#crm-br-642) |
| [GAP-QUOTE-12](#gap-quote-12) | [INT-15](target-integration-architecture.md#int-15); [HLD-10](high-level-design.md#hld-10); [HLD-08](high-level-design.md#hld-08) | [CRM-BR-643](current-state/business-rules-catalog.md#crm-br-643) |
| [GAP-QUOTE-13](#gap-quote-13) | [INT-15](target-integration-architecture.md#int-15); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-644](current-state/business-rules-catalog.md#crm-br-644) |
| [GAP-QUOTE-14](#gap-quote-14) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-645](current-state/business-rules-catalog.md#crm-br-645) |
| [GAP-QUOTE-15](#gap-quote-15) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-646](current-state/business-rules-catalog.md#crm-br-646) |
| [GAP-QUOTE-16](#gap-quote-16) | [INT-18](target-integration-architecture.md#int-18); [HLD-10](high-level-design.md#hld-10) | [CRM-BR-648](current-state/business-rules-catalog.md#crm-br-648) |
| [GAP-QUOTE-17](#gap-quote-17) | [INT-20](target-integration-architecture.md#int-20); [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-06](#gap-quote-06); See [GAP-QUOTE-07](#gap-quote-07) |
| [GAP-QUOTE-18](#gap-quote-18) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10) | See [GAP-QUOTE-01](#gap-quote-01); See [GAP-QUOTE-09](#gap-quote-09) |

<a id="trace-act"></a>
#### Mail, activities and meetings trace

Part 1

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-ACT-01](#gap-act-01) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-119](current-state/business-rules-catalog.md#crm-br-119) |
| [GAP-ACT-02](#gap-act-02) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-120](current-state/business-rules-catalog.md#crm-br-120) |
| [GAP-ACT-03](#gap-act-03) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-121](current-state/business-rules-catalog.md#crm-br-121) |
| [GAP-ACT-04](#gap-act-04) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-122](current-state/business-rules-catalog.md#crm-br-122) |
| [GAP-ACT-05](#gap-act-05) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-123](current-state/business-rules-catalog.md#crm-br-123) |
| [GAP-ACT-06](#gap-act-06) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-124](current-state/business-rules-catalog.md#crm-br-124) |
| [GAP-ACT-07](#gap-act-07) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-125](current-state/business-rules-catalog.md#crm-br-125) |
| [GAP-ACT-08](#gap-act-08) | [INT-10](target-integration-architecture.md#int-10); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-126](current-state/business-rules-catalog.md#crm-br-126) |
| [GAP-ACT-09](#gap-act-09) | [INT-23](target-integration-architecture.md#int-23); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-127](current-state/business-rules-catalog.md#crm-br-127); [CRM-BR-716](current-state/business-rules-catalog.md#crm-br-716) |
| [GAP-ACT-10](#gap-act-10) | [INT-27](target-integration-architecture.md#int-27); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-128](current-state/business-rules-catalog.md#crm-br-128) |
| [GAP-ACT-11](#gap-act-11) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-129](current-state/business-rules-catalog.md#crm-br-129) |
| [GAP-ACT-12](#gap-act-12) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-130](current-state/business-rules-catalog.md#crm-br-130) |
| [GAP-ACT-13](#gap-act-13) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-652](current-state/business-rules-catalog.md#crm-br-652) |
| [GAP-ACT-14](#gap-act-14) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-653](current-state/business-rules-catalog.md#crm-br-653) |
| [GAP-ACT-15](#gap-act-15) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-654](current-state/business-rules-catalog.md#crm-br-654) |
| [GAP-ACT-16](#gap-act-16) | [INT-33](target-integration-architecture.md#int-33); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-655](current-state/business-rules-catalog.md#crm-br-655) |
| [GAP-ACT-17](#gap-act-17) | [INT-30](target-integration-architecture.md#int-30); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-656](current-state/business-rules-catalog.md#crm-br-656) |
| [GAP-ACT-18](#gap-act-18) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-657](current-state/business-rules-catalog.md#crm-br-657) |
| [GAP-ACT-19](#gap-act-19) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-658](current-state/business-rules-catalog.md#crm-br-658) |
| [GAP-ACT-20](#gap-act-20) | [INT-27](target-integration-architecture.md#int-27); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-659](current-state/business-rules-catalog.md#crm-br-659); [CRM-BR-660](current-state/business-rules-catalog.md#crm-br-660); [CRM-BR-717](current-state/business-rules-catalog.md#crm-br-717) |
| [GAP-ACT-21](#gap-act-21) | [INT-09](target-integration-architecture.md#int-09); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-661](current-state/business-rules-catalog.md#crm-br-661) |
| [GAP-ACT-22](#gap-act-22) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-662](current-state/business-rules-catalog.md#crm-br-662) |
| [GAP-ACT-23](#gap-act-23) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-663](current-state/business-rules-catalog.md#crm-br-663) |
| [GAP-ACT-24](#gap-act-24) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-664](current-state/business-rules-catalog.md#crm-br-664) |
| [GAP-ACT-25](#gap-act-25) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-665](current-state/business-rules-catalog.md#crm-br-665) |
| [GAP-ACT-26](#gap-act-26) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-666](current-state/business-rules-catalog.md#crm-br-666) |
| [GAP-ACT-27](#gap-act-27) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-667](current-state/business-rules-catalog.md#crm-br-667) |
| [GAP-ACT-28](#gap-act-28) | [INT-02](target-integration-architecture.md#int-02); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-668](current-state/business-rules-catalog.md#crm-br-668); [CRM-BR-669](current-state/business-rules-catalog.md#crm-br-669) |
| [GAP-ACT-29](#gap-act-29) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-670](current-state/business-rules-catalog.md#crm-br-670) |
| [GAP-ACT-30](#gap-act-30) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-671](current-state/business-rules-catalog.md#crm-br-671) |
| [GAP-ACT-31](#gap-act-31) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-672](current-state/business-rules-catalog.md#crm-br-672) |
| [GAP-ACT-32](#gap-act-32) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-673](current-state/business-rules-catalog.md#crm-br-673) |
| [GAP-ACT-33](#gap-act-33) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-674](current-state/business-rules-catalog.md#crm-br-674) |
| [GAP-ACT-34](#gap-act-34) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-675](current-state/business-rules-catalog.md#crm-br-675) |
| [GAP-ACT-35](#gap-act-35) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-676](current-state/business-rules-catalog.md#crm-br-676) |
| [GAP-ACT-36](#gap-act-36) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-677](current-state/business-rules-catalog.md#crm-br-677) |
| [GAP-ACT-37](#gap-act-37) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-678](current-state/business-rules-catalog.md#crm-br-678) |
| [GAP-ACT-38](#gap-act-38) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-679](current-state/business-rules-catalog.md#crm-br-679) |
| [GAP-ACT-39](#gap-act-39) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-680](current-state/business-rules-catalog.md#crm-br-680) |
| [GAP-ACT-40](#gap-act-40) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-681](current-state/business-rules-catalog.md#crm-br-681) |
| [GAP-ACT-41](#gap-act-41) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-682](current-state/business-rules-catalog.md#crm-br-682) |
| [GAP-ACT-42](#gap-act-42) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-683](current-state/business-rules-catalog.md#crm-br-683) |
| [GAP-ACT-43](#gap-act-43) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-684](current-state/business-rules-catalog.md#crm-br-684) |
| [GAP-ACT-44](#gap-act-44) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-685](current-state/business-rules-catalog.md#crm-br-685) |
| [GAP-ACT-45](#gap-act-45) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-686](current-state/business-rules-catalog.md#crm-br-686) |
| [GAP-ACT-46](#gap-act-46) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-687](current-state/business-rules-catalog.md#crm-br-687) |
| [GAP-ACT-47](#gap-act-47) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-688](current-state/business-rules-catalog.md#crm-br-688) |
| [GAP-ACT-48](#gap-act-48) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-689](current-state/business-rules-catalog.md#crm-br-689) |
| [GAP-ACT-49](#gap-act-49) | [INT-10](target-integration-architecture.md#int-10); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-690](current-state/business-rules-catalog.md#crm-br-690) |
| [GAP-ACT-50](#gap-act-50) | [INT-10](target-integration-architecture.md#int-10); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-691](current-state/business-rules-catalog.md#crm-br-691) |

Part 2

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-ACT-51](#gap-act-51) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-692](current-state/business-rules-catalog.md#crm-br-692) |
| [GAP-ACT-52](#gap-act-52) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-693](current-state/business-rules-catalog.md#crm-br-693) |
| [GAP-ACT-53](#gap-act-53) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-694](current-state/business-rules-catalog.md#crm-br-694) |
| [GAP-ACT-54](#gap-act-54) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-695](current-state/business-rules-catalog.md#crm-br-695) |
| [GAP-ACT-55](#gap-act-55) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-696](current-state/business-rules-catalog.md#crm-br-696) |
| [GAP-ACT-56](#gap-act-56) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-697](current-state/business-rules-catalog.md#crm-br-697) |
| [GAP-ACT-57](#gap-act-57) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-698](current-state/business-rules-catalog.md#crm-br-698) |
| [GAP-ACT-58](#gap-act-58) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-699](current-state/business-rules-catalog.md#crm-br-699) |
| [GAP-ACT-59](#gap-act-59) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-700](current-state/business-rules-catalog.md#crm-br-700) |
| [GAP-ACT-60](#gap-act-60) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-701](current-state/business-rules-catalog.md#crm-br-701) |
| [GAP-ACT-61](#gap-act-61) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-702](current-state/business-rules-catalog.md#crm-br-702) |
| [GAP-ACT-62](#gap-act-62) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-703](current-state/business-rules-catalog.md#crm-br-703) |
| [GAP-ACT-63](#gap-act-63) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-704](current-state/business-rules-catalog.md#crm-br-704) |
| [GAP-ACT-64](#gap-act-64) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-705](current-state/business-rules-catalog.md#crm-br-705) |
| [GAP-ACT-65](#gap-act-65) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-706](current-state/business-rules-catalog.md#crm-br-706) |
| [GAP-ACT-66](#gap-act-66) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-707](current-state/business-rules-catalog.md#crm-br-707) |
| [GAP-ACT-67](#gap-act-67) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-708](current-state/business-rules-catalog.md#crm-br-708) |
| [GAP-ACT-68](#gap-act-68) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-709](current-state/business-rules-catalog.md#crm-br-709) |
| [GAP-ACT-69](#gap-act-69) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-710](current-state/business-rules-catalog.md#crm-br-710) |
| [GAP-ACT-70](#gap-act-70) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-711](current-state/business-rules-catalog.md#crm-br-711) |
| [GAP-ACT-71](#gap-act-71) | [INT-29](target-integration-architecture.md#int-29); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-712](current-state/business-rules-catalog.md#crm-br-712) |
| [GAP-ACT-72](#gap-act-72) | [INT-29](target-integration-architecture.md#int-29); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-713](current-state/business-rules-catalog.md#crm-br-713) |
| [GAP-ACT-73](#gap-act-73) | [INT-29](target-integration-architecture.md#int-29); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-714](current-state/business-rules-catalog.md#crm-br-714) |
| [GAP-ACT-74](#gap-act-74) | [INT-29](target-integration-architecture.md#int-29); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-715](current-state/business-rules-catalog.md#crm-br-715) |
| [GAP-ACT-75](#gap-act-75) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-718](current-state/business-rules-catalog.md#crm-br-718) |
| [GAP-ACT-76](#gap-act-76) | [INT-22](target-integration-architecture.md#int-22); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-719](current-state/business-rules-catalog.md#crm-br-719); [CRM-BR-720](current-state/business-rules-catalog.md#crm-br-720) |
| [GAP-ACT-77](#gap-act-77) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-721](current-state/business-rules-catalog.md#crm-br-721) |
| [GAP-ACT-78](#gap-act-78) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-722](current-state/business-rules-catalog.md#crm-br-722) |
| [GAP-ACT-79](#gap-act-79) | [HLD-11](high-level-design.md#hld-11) | [CRM-BR-723](current-state/business-rules-catalog.md#crm-br-723) |
| [GAP-ACT-80](#gap-act-80) | [INT-29](target-integration-architecture.md#int-29); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-724](current-state/business-rules-catalog.md#crm-br-724) |
| [GAP-ACT-81](#gap-act-81) | [INT-26](target-integration-architecture.md#int-26); [ARC-03](target-state-architecture.md#arc-03); [HLD-12](high-level-design.md#hld-12) | [CRM-BR-730](current-state/business-rules-catalog.md#crm-br-730) |
| [GAP-ACT-82](#gap-act-82) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-731](current-state/business-rules-catalog.md#crm-br-731) |
| [GAP-ACT-83](#gap-act-83) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-732](current-state/business-rules-catalog.md#crm-br-732) |
| [GAP-ACT-84](#gap-act-84) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-733](current-state/business-rules-catalog.md#crm-br-733) |
| [GAP-ACT-85](#gap-act-85) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-734](current-state/business-rules-catalog.md#crm-br-734) |
| [GAP-ACT-86](#gap-act-86) | [HLD-13](high-level-design.md#hld-13); [HLD-11](high-level-design.md#hld-11) | [CRM-BR-735](current-state/business-rules-catalog.md#crm-br-735) |

<a id="trace-plat"></a>
#### Platform and uncataloged trace

| Gap ID | Target design references | Legacy rule IDs |
| --- | --- | --- |
| [GAP-PLAT-01](#gap-plat-01) | [INT-04](target-integration-architecture.md#int-04); [HLD-11](high-level-design.md#hld-11) | Uncataloged |
| [GAP-PLAT-02](#gap-plat-02) | [INT-31](target-integration-architecture.md#int-31); [HLD-13](high-level-design.md#hld-13) | Uncataloged |
| [GAP-PLAT-03](#gap-plat-03) | [INT-04](target-integration-architecture.md#int-04); [HLD-11](high-level-design.md#hld-11) | Not applicable |
| [GAP-PLAT-04](#gap-plat-04) | [ARC-01](target-state-architecture.md#arc-01); [HLD-09](high-level-design.md#hld-09) | Not applicable |
| [GAP-PLAT-05](#gap-plat-05) | [ARC-01](target-state-architecture.md#arc-01); [ARC-05](target-state-architecture.md#arc-05) | Not applicable |
| [GAP-PLAT-06](#gap-plat-06) | [ARC-05](target-state-architecture.md#arc-05); [HLD-09](high-level-design.md#hld-09) | Not applicable |
| [GAP-PLAT-07](#gap-plat-07) | [ARC-04](target-state-architecture.md#arc-04); [INT-16](target-integration-architecture.md#int-16); [INT-17](target-integration-architecture.md#int-17) | Not applicable |
| [GAP-PLAT-08](#gap-plat-08) | [INT-26](target-integration-architecture.md#int-26); [ARC-03](target-state-architecture.md#arc-03) | Not applicable |
| [GAP-PLAT-09](#gap-plat-09) | [INT-16](target-integration-architecture.md#int-16); [ARC-03](target-state-architecture.md#arc-03); [HLD-09](high-level-design.md#hld-09) | Not applicable |
| [GAP-PLAT-10](#gap-plat-10) | [INT-16](target-integration-architecture.md#int-16); [HLD-10](high-level-design.md#hld-10) | Not applicable |
| [GAP-PLAT-11](#gap-plat-11) | [ARC-02](target-state-architecture.md#arc-02); [ARC-05](target-state-architecture.md#arc-05) | Not applicable |
| [GAP-PLAT-12](#gap-plat-12) | [HLD-07](high-level-design.md#hld-07); [HLD-08](high-level-design.md#hld-08) | Not applicable |
| [GAP-PLAT-13](#gap-plat-13) | [HLD-07](high-level-design.md#hld-07); [HLD-04](high-level-design.md#hld-04) | Not applicable |
| [GAP-PLAT-14](#gap-plat-14) | [HLD-07](high-level-design.md#hld-07); [HLD-11](high-level-design.md#hld-11) | Not applicable |
