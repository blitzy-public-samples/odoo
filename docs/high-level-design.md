# Salesforce Lightning high-level design

## Executive summary

This proposal covers lead capture through opportunity management and quotation handoff. Salesforce would separate leads from opportunities, make conversion one-way and validate eligibility before requesting an Odoo draft. Assignment would stop merging or converting records. Customer identity would move to Salesforce; pricing and orders would stay in Odoo. Company isolation must be demonstrated before adopting one org. The catalog describes shipped behavior, not live settings, volumes, entitlements or use. The request establishes scope and constraints; no target choice is approved.

## Workflow map

Representative rules explain each workflow; the linked assessments record the decisions.

| Design | Recorded Odoo behavior | Proposed Salesforce capability | Assessment |
| --- | --- | --- | --- |
| <a id="hld-01"></a>HLD-01 Creation | One model, two types; only the title is required. It can default from the linked customer ([CRM-BR-003](current-state/business-rules-catalog.md#crm-br-003), [CRM-BR-190](current-state/business-rules-catalog.md#crm-br-190)). | Separate objects, required intake data and [manual ownership](#manual-ownership). | [GAP-LEAD-072](current-to-future-state-gap-analysis.md#gap-lead-072) |
| <a id="hld-02"></a>HLD-02 Stages | Shared or team stages can default ([CRM-BR-023](current-state/business-rules-catalog.md#crm-br-023)). | Shared sales process, guided Path and [stage age](#stage-age). | [GAP-STAGE-01](current-to-future-state-gap-analysis.md#gap-stage-01) |
| <a id="hld-03"></a>HLD-03 Outcomes | Lost archives and zeros both probabilities ([CRM-BR-037](current-state/business-rules-catalog.md#crm-br-037)). | Disqualified leads; visible Closed Won/Lost opportunities. | [GAP-OUTC-07](current-to-future-state-gap-analysis.md#gap-outc-07) |
| <a id="hld-04"></a>HLD-04 Assignment | Weighted allocation and conversion during rotation ([CRM-BR-052](current-state/business-rules-catalog.md#crm-br-052), [CRM-BR-279](current-state/business-rules-catalog.md#crm-br-279)). | [Manual ownership](#manual-ownership), owner-only routing and [queue triage](#team-counts). | [GAP-ASGN-09](current-to-future-state-gap-analysis.md#gap-asgn-09), [GAP-ASGN-36](current-to-future-state-gap-analysis.md#gap-asgn-36) |
| <a id="hld-05"></a>HLD-05 Scoring | Automatic and displayed probabilities can differ ([CRM-BR-061](current-state/business-rules-catalog.md#crm-br-061)). | Stage probability; independent score. | [GAP-SCORE-01](current-to-future-state-gap-analysis.md#gap-score-01) |
| <a id="hld-06"></a>HLD-06 Duplicates | Ordinary merges take two to five leads or opportunities ([CRM-BR-361](current-state/business-rules-catalog.md#crm-br-361)). | Duplicate rules; lead merge only for pipeline records. | [GAP-DUPE-03](current-to-future-state-gap-analysis.md#gap-dupe-03), [GAP-DUPE-15](current-to-future-state-gap-analysis.md#gap-dupe-15) |
| <a id="hld-07"></a>HLD-07 Conversion | Changes type on the same record ([CRM-BR-080](current-state/business-rules-catalog.md#crm-br-080)). | One-way create or link. | [GAP-CONV-02](current-to-future-state-gap-analysis.md#gap-conv-02) |
| <a id="hld-08"></a>HLD-08 Customers | CRM edits can update the shared contact ([CRM-BR-090](current-state/business-rules-catalog.md#crm-br-090)). | Match before creation; edit on Contact. | [GAP-CUST-04](current-to-future-state-gap-analysis.md#gap-cust-04) |
| <a id="hld-09"></a>HLD-09 Visibility | Own/unassigned or all grants intersect with enabled companies or no company ([CRM-BR-097](current-state/business-rules-catalog.md#crm-br-097), [CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099)). | Private sharing with isolation proof and [opportunity views](#opportunity-views). | [GAP-VIS-002](current-to-future-state-gap-analysis.md#gap-vis-002) |
| <a id="hld-10"></a>HLD-10 Quotation | Opens a prefilled order form ([CRM-BR-111](current-state/business-rules-catalog.md#crm-br-111)). | Request an Odoo draft; show status. | [GAP-QUOTE-01](current-to-future-state-gap-analysis.md#gap-quote-01) |
| <a id="hld-11"></a>HLD-11 Activities | Replies stay on the thread; creation can notify followers ([CRM-BR-120](current-state/business-rules-catalog.md#crm-br-120), [CRM-BR-121](current-state/business-rules-catalog.md#crm-br-121)). | Tasks, events, logged email and Chatter. | [GAP-ACT-02](current-to-future-state-gap-analysis.md#gap-act-02), [GAP-ACT-03](current-to-future-state-gap-analysis.md#gap-act-03) |
| <a id="hld-12"></a>HLD-12 Reporting | Displayed probability weights revenue ([CRM-BR-067](current-state/business-rules-catalog.md#crm-br-067)). | Reports ([stage age](#stage-age), [team counts](#team-counts)), [opportunity views](#opportunity-views), dashboards, forecasts and subscriptions. | [GAP-SCORE-04](current-to-future-state-gap-analysis.md#gap-score-04) |
| <a id="hld-13"></a>HLD-13 Enforcement | Form restrictions need not apply to model writes ([CRM-BR-026](current-state/business-rules-catalog.md#crm-br-026), [CRM-BR-638](current-state/business-rules-catalog.md#crm-br-638)). | Enforce at save or action, not just on screen. | [GAP-STAGE-04](current-to-future-state-gap-analysis.md#gap-stage-04), [GAP-QUOTE-09](current-to-future-state-gap-analysis.md#gap-quote-09) |

## Conceptual objects and relationships

System ownership follows [ARC-03](target-state-architecture.md#arc-03). The Salesforce copies are not masters for Odoo data.

| Proposed record | Legacy source | Owner and purpose |
| --- | --- | --- |
| Lead; Opportunity | `crm.lead` by type | Salesforce: intake and deals; conversion links records. |
| Account; Contact | `res.partner` company/person | Salesforce: business account and its people; Odoo keeps an identity copy and owns commercial/billing fields. Partner Account is a separate role. |
| Activity | CRM tasks, messages, calendar events | Salesforce: CRM history on either record; mail/calendar sources stay external. |
| Campaign reference | Odoo campaign, medium and source | Odoo master; read-only Salesforce attribution mapping. |
| Team or queue | `crm.team`, membership and assignment | Salesforce: Lead queue and deal team; opportunity owner is a user. Odoo sellers/teams are mapped. |
| Selling company | `res.company` | Odoo master; Salesforce maps it to both workflows. |
| Order summary | `sale.order` and CRM indicators | Salesforce: private read-only projection; Odoo owns orders and lines. |
| Applied-confirmation log | Confirmation hook | Salesforce: records application of immutable Odoo confirmation snapshots to the opportunity. |

```mermaid
---
config:
  layout: dagre
---
erDiagram
    SF_LEAD["Lead (Salesforce)"]
    SF_OPP["Opportunity (Salesforce)"]
    SF_ACCOUNT["Account (Salesforce)"]
    SF_CONTACT["Contact (Salesforce)"]
    SF_ACTIVITY["Activity (Salesforce)"]
    SF_CAMPAIGN["Campaign reference (Salesforce copy; Odoo master)"]
    SF_TEAM["Team or queue (Salesforce)"]
    ODOO_COMPANY["Selling company (Odoo master; Salesforce copy)"]
    ODOO_ORDER["Quotation or order (Odoo Sales)"]
    SF_SUMMARY["Private order summary (Salesforce)"]
    SF_CONFIRM["Applied-confirmation log (Salesforce)"]
    SF_LEAD }o..o| SF_OPP : converts_into_or_attaches_to
    SF_LEAD }o..o| SF_ACCOUNT : resolves_on_conversion
    SF_LEAD }o..o| SF_CONTACT : resolves_on_conversion
    SF_ACCOUNT ||..o{ SF_CONTACT : contains
    SF_ACCOUNT |o..o{ SF_OPP : buyer_for
    SF_ACCOUNT |o..o{ SF_OPP : assigned_partner_for
    SF_OPP }o..o| SF_CONTACT : names_order_contact
    SF_LEAD |o..o{ SF_ACTIVITY : records
    SF_OPP |o..o{ SF_ACTIVITY : records
    SF_CAMPAIGN |o..o{ SF_LEAD : attributes
    SF_CAMPAIGN |o..o{ SF_OPP : attributes
    SF_TEAM |o..o{ SF_LEAD : routes
    SF_TEAM |o..o{ SF_OPP : supports
    ODOO_COMPANY ||..o{ SF_LEAD : scopes
    ODOO_COMPANY ||..o{ SF_OPP : scopes
    SF_OPP |o..o{ ODOO_ORDER : linked_by_salesforce_id
    SF_OPP ||..o{ SF_SUMMARY : displays
    ODOO_ORDER ||..o| SF_SUMMARY : supplies
    ODOO_ORDER ||..o{ SF_CONFIRM : supplies_snapshot
    SF_OPP ||..o{ SF_CONFIRM : records_application
```

*Salesforce would hold the sales records, history and restricted order views. Odoo would keep the orders themselves. The buyer and the assigned partner are separate relationships.*

## Lifecycle states

Intake determines the initial record and required data.

| Event | Proposed effect |
| --- | --- |
| Accepted [website intake](target-integration-architecture.md#int-01), eligible chat or survey, retained mining/reveal, mailbox add-in | Create a Lead. |
| [Team email](target-integration-architecture.md#int-02) | Admitted new mail creates a Lead; append only authorized replies. |
| Device file | Create the Lead manually, then attach; no file-to-lead shortcut ([INT-13](target-integration-architecture.md#int-13), [GAP-LEAD-088](current-to-future-state-gap-analysis.md#gap-lead-088)). |
| Event registration | Create once if eligible; refresh by registration ID only on an editable linked Lead. |
| Enrichment or geocoding, if retained | Fill empty fields only. |
| Import | Upsert by external ID; verify operator company and write scope, matched record company and owner eligibility. Never transfer selling company; deny out-of-scope matches without disclosure ([INT-14](target-integration-architecture.md#int-14)). |
| <a id="manual-ownership"></a>Internal entry | The creating seller owns manual Leads and Opportunities unless routing or transfer selects another eligible user ([GAP-LEAD-002](current-to-future-state-gap-analysis.md#gap-lead-002)). |
| Partner submission | Create an Opportunity only if [DEC-11](target-state-architecture.md#dec-11) retains the channel. |
| Odoo order screen | No CRM creation under [DEC-16](target-state-architecture.md#dec-16). |

Before saving a Lead, fill missing last name or prospect Company with `Not provided`; conversion requires real values. **Selling company** is mandatory: website intake uses trusted site context, never browser values. Map inbox, event company, survey list or requester; verify the required import column. The Security and Access Owner must approve mappings before launch ([DEC-10](target-state-architecture.md#dec-10)); never guess. Opportunities require name, stage and close date. Flow proposes the first stage and a close date a set number of days ahead. The Sales Operations Manager sets that number ([DEC-03](target-state-architecture.md#dec-03)); the converter confirms both defaults.

Channel changes need Marketing Operations Manager approval ([DEC-12](target-state-architecture.md#dec-12)); hold only the affected feed. Eligible surveys with marked answers create Opportunities today ([CRM-BR-012](current-state/business-rules-catalog.md#crm-br-012)); [INT-07](target-integration-architecture.md#int-07) would create one Lead per response with a listed answer. Cutover, live-session membership, test entries and missing email remain pending. Active event rules set triggers, filters, type and attendee/order grouping; each match can create records ([CRM-BR-013](current-state/business-rules-catalog.md#crm-br-013), [GAP-LEAD-013](current-to-future-state-gap-analysis.md#gap-lead-013)). [INT-06](target-integration-architecture.md#int-06) would use the latest observed state: one Lead per listed, eligible registration, not per rule; group bookings can yield several. Between-poll transitions do not create Leads. Mining offers either type; retained [INT-08](target-integration-architecture.md#int-08) would create only Leads ([GAP-LEAD-017](current-to-future-state-gap-analysis.md#gap-lead-017)).

Partner submissions would use the submitted title, the responsible internal user as owner, and ordinary stage/date defaults. Partner Account scopes visibility, not buying identity ([CRM-BR-020](current-state/business-rules-catalog.md#crm-br-020), [GAP-LEAD-019](current-to-future-state-gap-analysis.md#gap-lead-019)). The buyer Account starts empty until linked internally; only buyer details go to quoting. The current grade gate has no settled replacement. [INT-10](target-integration-architecture.md#int-10) would allow only assigned partners to submit the permitted stage, activity and interest updates.

| Record | Proposed states | Proposed transition rules |
| --- | --- | --- |
| Lead | New, Working, Qualified, Disqualified, Converted | Disqualified requires a reason, stays visible and can return to Working. Converted is final. |
| Opportunity | Open stages, Closed Won, Closed Lost | Closed Lost requires a reason and stays visible. To reopen, an authorized user chooses an open stage and confirms close date; stage resets Probability and Flow clears Loss Reason. Quotes and confirmations remain unchanged. Standard reopened-date retention is unverified. |

Use separate sales processes and record types only if [INP-05](target-state-architecture.md#inp-05) substantiates team-specific stages; they complicate cross-team reporting.

<a id="stage-age"></a>Stage history would measure Opportunity stage age from creation, restarting only on a stage change, not on same-stage saves or unrelated edits ([GAP-STAGE-10](current-to-future-state-gap-analysis.md#gap-stage-10)). Thresholds remain a [separate decision](current-to-future-state-gap-analysis.md#gap-stage-11).

**Assignment.** Odoo ships scheduled allocation disabled. Enabled allocation weights teams by member capacity and can merge normalized-email duplicates. Rotation invokes conversion, except for archived or Won records it assigns ([CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049), [CRM-BR-053](current-state/business-rules-catalog.md#crm-br-053)). Under [DEC-07](target-state-architecture.md#dec-07), one first-match rule would route leads to company/team queues; eligible members accept or receive them by Flow round robin. If none qualify, the lead stays queued and the team lead is alerted. No weights, merges or conversions on assignment. The Lead owner converts a Qualified Lead. Opportunities always have an eligible internal user ([GAP-LEAD-020](current-to-future-state-gap-analysis.md#gap-lead-020), [GAP-ASGN-10](current-to-future-state-gap-analysis.md#gap-asgn-10)).

**Duplicates and customers.** Under [DEC-09](target-state-architecture.md#dec-09), lead/contact matching would alert at entry and feed a daily steward list. Merge up to three leads per pass; the steward confirms the survivor and retained values. Legacy ranking/value precedence remains pending with that steward ([GAP-DUPE-05](current-to-future-state-gap-analysis.md#gap-dupe-05), [GAP-DUPE-06](current-to-future-state-gap-analysis.md#gap-dupe-06)). Close and link duplicate opportunities manually. Match existing customers before creating them; known links are retained. Edit approved details on Contact, not by writing through the prospect or deal. No CRM-derived visitor contact writeback ([INT-32](target-integration-architecture.md#int-32), [GAP-CUST-47](current-to-future-state-gap-analysis.md#gap-cust-47)).

## Business-rule enforcement

Require data at entry and validate integrity and permissions server-side. Use Flow for defaults and lifecycle actions; consider Apex only when declarative controls fall short. Layouts guide users; they do not enforce rules. Apply equivalent checks across screens, APIs, imports and automation. Unproven paths remain pending under [GATE-01](target-state-architecture.md#gate-01) or [GATE-02](target-state-architecture.md#gate-02).

Deployed legacy automation remains Unverified ([CRM-BR-108](current-state/business-rules-catalog.md#crm-br-108), [GAP-VIS-010](current-to-future-state-gap-analysis.md#gap-vis-010)). Pending decision owner: Security and Access Owner. [INP-03](target-state-architecture.md#inp-03) deployment evidence supplier: CRM System Administrator.

## Lead conversion

Shared Odoo conversion can reassign skipped records ([CRM-BR-389](current-state/business-rules-catalog.md#crm-br-389)); propose retirement ([GAP-CONV-11](current-to-future-state-gap-analysis.md#gap-conv-11)).

| Path | Recorded customer effect | Proposal |
| --- | --- | --- |
| Direct | Keeps/matches/creates even if type unchanged ([CRM-BR-081](current-state/business-rules-catalog.md#crm-br-081)). | Standard after qualification ([GAP-CONV-03](current-to-future-state-gap-analysis.md#gap-conv-03)). |
| Mass | Match/create and owner overwrite are separate options, both shipped off ([CRM-BR-084](current-state/business-rules-catalog.md#crm-br-084), [CRM-BR-390](current-state/business-rules-catalog.md#crm-br-390)). | Retire unless [INP-05](target-state-architecture.md#inp-05) shows regular use; then propose a custom action. |
| Partner acceptance | Keeps customer ([CRM-BR-085](current-state/business-rules-catalog.md#crm-br-085)). | Internal user converts if retained. |
| Signed link | Keeps customer under caller's rights ([CRM-BR-086](current-state/business-rules-catalog.md#crm-br-086)). | Retire with [INT-25](target-integration-architecture.md#int-25). |

1. **Match.** Select the [confirmed buyer's](current-to-future-state-gap-analysis.md#gap-cust-01) existing readable Account and Contact without rematching. Without a confirmed buyer, Flow would store [protected normalized-email matches](current-to-future-state-gap-analysis.md#gap-cust-19) at Qualified. Choose among readable pairs; conceal unreadable matches without blocking selection. Never auto-link. **New** requires authorized absence verification beyond seller visibility. No authorized outcome: generic steward notice; stay unconverted. Conversion skips cross-object duplicate rules.
2. **Validate.** Enable **Require Validation for Converted Leads**. Check real last name, prospect Company, current match decision, eligible owner and Selling company on every path.
3. **Convert.** Create/link Account and Contact; create an Opportunity. Attachment stays Pending under [DEC-03](target-state-architecture.md#dec-03) until every permitted path proves pre-conversion server checks: open Opportunity, same Account and Selling company, matching Lead and Opportunity record currencies if multicurrency ([INP-06](target-state-architecture.md#inp-06)). Failure leaves the Lead unconverted; explain currency mismatch without identifying records. Conversion closes the Lead.

| Conversion result | New opportunity | Existing opportunity |
| --- | --- | --- |
| Owner | Lead owner or chosen user if queued; owns new Accounts/Contacts. | Unchanged; same queue-user rule. |
| Deal values | Confirm name, stage and close date. Map custom Lead Estimated amount to a custom Opportunity field; Flow sets `Amount` only on creation. | Keep name, stage, close date, `Amount` and currency; show the estimate. |
| History | Associate eligible activities and Salesforce Files. | Add eligible associations without replacing history. |

Sales Engagement cadence activities are excluded. Standard conversion [does not transfer the Lead's Chatter feed](https://help.salesforce.com/s/articleView?id=000385450&language=en_US&type=1); separate history access is nonblocking.

Stop and name missing fields. Without a chosen user, Leads stay queued. The steward handles duplicates and owner access requests. Merge more than three duplicate Leads in reviewed passes. Reopen Disqualified Leads before qualifying; Converted is final.

Close mistaken new Opportunities as `Converted in error`; replace the Lead. Leave wrongly attached Opportunities open; an authorized owner corrects associations without deleting shared records before replacing the Lead. The steward merges or marks mistaken Accounts/Contacts unused.

## Opportunity-to-quote handoff

**Recorded path.** Sale CRM hides **New Quotation** for Leads or inactive 0% records; the action checks only customer linkage. The wizard creates, links or leaves the customer unset; orders require one ([GAP-QUOTE-02](current-to-future-state-gap-analysis.md#gap-quote-02)). The picker allows same-company or company-less opportunities; the server refuses cross-company links ([GAP-QUOTE-03](current-to-future-state-gap-analysis.md#gap-quote-03)). Opening one prefilled form creates no order and changes no stage or outcome, contrary to the manifest's closure and batch claims.

**Proposed path.** Check server-side: Opportunity, not Closed Lost. Closed Won remains eligible pending [INP-10](target-state-architecture.md#inp-10). Link or create a buyer Account and optionally select its contact; retire no-link.

1. [INT-15](target-integration-architecture.md#int-15) resolves the customer; [INT-16](target-integration-architecture.md#int-16) creates one draft and returns its number. Salesforce shows Created; stage and outcome stay unchanged. Odoo Sales retains pricing and confirmation checks. With Event Sales installed, confirmation refuses event-tracked lines without an event ([CRM-BR-637](current-state/business-rules-catalog.md#crm-br-637)). Separate approval remains unverified ([INP-10](target-state-architecture.md#inp-10)).
2. [INT-18](target-integration-architecture.md#int-18) updates read-only status for authorized viewers; it can lag Odoo. [INT-17](target-integration-architecture.md#int-17) separately applies confirmations per [DEC-13](target-state-architecture.md#dec-13).
3. [INT-19](target-integration-architecture.md#int-19) links unlinked orders or confirms the same link; it never transfers orders, creates opportunities or triggers draft project effects. [INT-20](target-integration-architecture.md#int-20) links projects. INT-16 defaults Odoo's last linked project only if eligible, company-compatible, readable and settable on the draft by the actor. Reinvoicing requires a Project User, a readable linked project compatible with draft company and customer, an empty reinvoiced-order field, and actor write rights on both project and field. Denial skips the effect, not the draft. Report separate outcomes without revealing unavailable projects ([DEC-14](target-state-architecture.md#dec-14), [DEC-16](target-state-architecture.md#dec-16), [GATE-03](target-state-architecture.md#gate-03)).

| Exception | Proposed outcome |
| --- | --- |
| Missing buyer data | Send nothing; complete the Account. |
| Possible or ambiguous Odoo match | No write or draft; steward resolves, then user resends ([ERR-04](target-integration-architecture.md#err-04)). |
| Company/seller/actor or mapping mismatch | Refuse before draft ([ERR-08](target-integration-architecture.md#err-08), [ERR-02](target-integration-architecture.md#err-02), [ERR-03](target-integration-architecture.md#err-03)). |
| Repeated request | Same request ID and content return the existing draft; a new request may create another. |
| Customer saved, quotation refused | Customer stays; show a safe reason and correlation ID, correct and resend. |
| No reply | Requested, then Needs attention. Reconcile the original ID before replacing ([ERR-06](target-integration-architecture.md#err-06)). |
| Confirmed order edited/cancelled | Update the private summary and notify only permitted readers; never lower `Amount`. |

## Permissions and sharing

[DEC-10](target-state-architecture.md#dec-10) proposes private defaults and company-scoped roles, queues, sharing rules and teams. Flow would refuse a team member from another selling company. Prove role-branch isolation and owner/company validation on transfers, conversion and imports. Classify legacy company-less records. Share private Accounts and Contacts with each company that sells to them; prove sharing cannot expose another company's Opportunities. Limit partners to assigned partner-account records. A named senior staff and administrator list for all-company visibility remains pending with the Security and Access Owner.

Manual sharing remains unresolved. Sharing and mandatory standard-object hierarchy only add access; restriction rules exclude Leads and Opportunities. Fields and reports cannot prevent disclosure. Each path requires proven prevention or that owner's written risk acceptance; otherwise use one org per company.

[DEC-14](target-state-architecture.md#dec-14): validate Odoo actor/seller eligibility. Mapped sellers own separately shared private summaries. Count and total visible summaries only; store no all-order aggregate on Opportunity ([GAP-QUOTE-04](current-to-future-state-gap-analysis.md#gap-quote-04)).

<a id="opportunity-views"></a>Personal views show sellers' own Opportunities; alternate views obey sharing. Neither grants access ([GAP-VIS-007](current-to-future-state-gap-analysis.md#gap-vis-007)).

## Activities

Propose tasks, events, logged email and Chatter; follower notices remain unconfirmed. Restrict history/files by record, owner and partner access; exclude private meetings from capture. [INT-02](target-integration-architecture.md#int-02): deduplicate by company, mailbox and Message-ID; reply references only locate candidates. Verify one thread in the inbox-mapped company and sender participation rights before posting. Hold unverifiable or unauthorized replies without disclosure or Lead creation. [INT-03](target-integration-architecture.md#int-03) and [INT-04](target-integration-architecture.md#int-04) depend on entitlement and privacy. Open Salesforce directly, without chat creation backlinks ([INT-33](target-integration-architecture.md#int-33), [GAP-ACT-16](current-to-future-state-gap-analysis.md#gap-act-16)).

## Reporting

Use access-scoped reports, dashboards, forecasts and subscriptions; CRM-dependent Odoo digest metrics/goals end ([INT-29](target-integration-architecture.md#int-29)).

<a id="team-counts"></a>Team triage would count only queue-owned Leads ([GAP-ASGN-34](current-to-future-state-gap-analysis.md#gap-asgn-34)). Team opportunity reports would count user-owned Opportunities ([GAP-ASGN-65](current-to-future-state-gap-analysis.md#gap-asgn-65)).

| Legacy measure | Proposed Salesforce treatment |
| --- | --- |
| Opportunity expected revenue | `Amount` in selling-company currency. Editable without products; products derive it from lines. Product pricing stays in Odoo. |
| Lead expected revenue | Estimated amount; copied only to a new opportunity. |
| Weighted forecast | Salesforce calculates `ExpectedRevenue` = `Amount` × `Probability`; never write it. |
| Displayed probability | Stage resets `Probability`; authorized users may override. |
| Automatic estimate | Einstein if entitled; separate guidance, never forecast probability ([DEC-08](target-state-architecture.md#dec-08)). |
| Recurring revenue | Define custom fields after [INP-12](target-state-architecture.md#inp-12). |

[INT-17](target-integration-architecture.md#int-17) would apply each confirmation once. Lock and re-read `Amount` (blank is zero); raise it only to a higher untaxed snapshot whose currency matches both the Opportunity's and its selling company's. Hold missing snapshot amounts, currency mismatches or noneditable `Amount`; never convert ([GAP-QUOTE-05](current-to-future-state-gap-analysis.md#gap-quote-05)). Enable irreversible multicurrency only if [INP-06](target-state-architecture.md#inp-06) confirms different selling currencies.

## Evidence appendix

**Recorded quotation prefill.** Customer wizard defaults precede email matching. Creation or linking saves the buyer before the form opens. Prefill passes opportunity, customer, campaign, medium, source, tracking reference, title as origin, company (current company fallback), tags and any team or seller. See the [integration evidence](target-integration-architecture.md#legacy-interface-evidence) for the source locators and the manifest discrepancy.

### Recorded behavior and source locators

The [legacy catalog](current-state/business-rules-catalog.md) and [rule inventory](current-state/business-rules-catalog.csv) are primary. Source below corroborates specific paths at the catalog's pinned Odoo 20.0 revision. Test references show assertions in the repository, not results from an execution in this design review.

| Topic | Evidence and limits |
| --- | --- |
| Records and stages | `addons/crm/models/crm_lead.py::CrmLead.type::L126-L128` defines the two types; `addons/crm/models/crm_lead.py::CrmLead._compute_stage_id::L339-L343` supplies a stage when needed. `addons/crm/models/crm_stage.py::CrmStage.write::L70-L85` shows configuration edits can affect existing records. |
| Loss and assignment | `addons/crm/models/crm_lead.py::CrmLead.action_set_lost::L1051-L1055` archives/zeros. [CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049) records the shipped inactive daily job. `addons/crm/models/crm_team.py::CrmTeam._allocate_leads_deduplicate::L558-L604` merges; `addons/crm/models/crm_team.py::CrmTeam._assign_and_convert_leads::L676-L679` invokes conversion. |
| Customer and conversion | `addons/crm/models/crm_lead.py::CrmLead._inverse_email_from::L456-L459` and `addons/crm/models/crm_lead.py::CrmLead._inverse_phone::L475-L478` can write the linked contact. `addons/crm/models/crm_lead.py::CrmLead.action_convert_to_opportunity::L1320-L1326` handles the direct path; `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842` separates type change from assignment. `addons/crm/controllers/main.py::CrmController.crm_lead_convert::L35-L44` passes the current customer. For path decisions see [GAP-CONV-06](current-to-future-state-gap-analysis.md#gap-conv-06), [GAP-CONV-07](current-to-future-state-gap-analysis.md#gap-conv-07), [GAP-CONV-08](current-to-future-state-gap-analysis.md#gap-conv-08) and [GAP-CONV-12](current-to-future-state-gap-analysis.md#gap-conv-12); the catalog flags the two mass-option default classifications. |
| Partner and channels | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.create_opp_portal::L300-L326` applies grade eligibility and stores the assigned partner; `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.partner_interested::L219-L226` retains the customer. `addons/event_crm/models/event_lead_rule.py::EventLeadRule::L77-L106` defines event rule controls; `addons/event_crm/models/event_lead_rule.py::EventLeadRule._run_on_registrations::L150-L194` applies per-rule filtering/grouping. `addons/survey_crm/models/survey_user_input.py::SurveyUser_Input._mark_done::L11-L28` filters survey type; `addons/survey_crm/models/survey_user_input.py::SurveyUser_Input._create_leads_from_generative_answers::L30-L46` selects marked answers; `addons/survey_crm/models/survey_user_input.py::SurveyUser_Input._prepare_common_survey_lead_values::L48-L66` sets opportunity type. `addons/crm_iap_mine/models/crm_iap_lead_mining_request.py::CrmIapLeadMiningRequest.lead_type::L46-L46` is the mining type choice. |
| Quotation entry and customer | `addons/sale_crm/views/crm_lead_views.xml::crm_case_form_view_oppor::L9-L12` hides the button, not the action. `addons/sale_crm/models/crm_lead.py::CrmLead.action_sale_quotations_new::L29-L39` returns the wizard/form; `addons/sale_crm/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L77-L96` enforces a singleton and prefill. `addons/sale_crm/wizard/crm_opportunity_to_quotation.py::CrmQuotationPartner.default_get::L13-L39` sets defaults; `addons/crm/models/crm_lead.py::CrmLead._find_matching_partner::L1950-L1963` finds the email match. `addons/sale_crm/wizard/crm_opportunity_to_quotation.py::CrmQuotationPartner.action_apply::L43-L52` writes only the create/link choices; `addons/sale/models/sale_order.py::SaleOrder.partner_id::L76-L79` requires a customer. For the conflicting description see `addons/sale_crm/__manifest__.py::description::L6-L12`. `addons/sale_crm/tests/test_crm_lead_convert_quotation.py::TestLeadConvertToTicket::L20-L120` corroborates customer-choice branches and returned defaults, not stage, whether a draft was persisted, or company enforcement. |
| Company, amounts and projects | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L2-L5` covers grants and company scope. `addons/sale_crm/models/sale_order.py::SaleOrder.opportunity_id::L10-L12` separates picker domain and checked company link. At order confirmation, `addons/sale_crm/models/sale_order.py::SaleOrder.action_confirm::L14-L18` invokes `addons/sale_crm/models/crm_lead.py::CrmLead._update_revenues_from_so::L104-L111`. The hook raises expected revenue only if the untaxed amount exceeds current expected revenue (unset counts as zero) and the order currency matches the opportunity company's currency ([CRM-BR-116](current-state/business-rules-catalog.md#crm-br-116)). `addons/sale_crm/tests/test_sale_crm.py::TestSaleCrm.test_sale_crm_revenue::L56-L63` corroborates matching/mismatched currencies. `addons/crm_sale_project/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L103-L109` defaults the last related project using elevated lookup; for a Project User creating a context-flagged batch, `addons/crm_sale_project/models/sale_order.py::SaleOrder.create::L7-L17` inspects only the first returned order, even if none of its opportunity's projects qualifies. It uses an elevated write to fill empty reinvoiced-order fields on that opportunity's readable projects with the first order ([CRM-BR-118](current-state/business-rules-catalog.md#crm-br-118)). Review the two effects separately ([GAP-QUOTE-06](current-to-future-state-gap-analysis.md#gap-quote-06), [GAP-QUOTE-07](current-to-future-state-gap-analysis.md#gap-quote-07)). |

### Proposed model and platform references

The conceptual figure splits the catalog's two-type CRM record, separates partner from buyer and derives object ownership from [ARC-03](target-state-architecture.md#arc-03). The activity links represent attachment to the relevant record, not mandatory dual attachment. Links to orders use the Salesforce opportunity identifier; the summary and applied-confirmation log are different records and neither is an order master. Company and campaign references are mappings, not authority transfers. No record counts are inferred from the figure.

For channel changes, compare the website form ([GAP-LEAD-008](current-to-future-state-gap-analysis.md#gap-lead-008)), chat ([GAP-LEAD-009](current-to-future-state-gap-analysis.md#gap-lead-009)), survey ([GAP-LEAD-012](current-to-future-state-gap-analysis.md#gap-lead-012)), reveal ([GAP-LEAD-018](current-to-future-state-gap-analysis.md#gap-lead-018)), enrichment ([GAP-CUST-10](current-to-future-state-gap-analysis.md#gap-cust-10)), geocoding ([GAP-CUST-14](current-to-future-state-gap-analysis.md#gap-cust-14)), and order-side creation ([GAP-LEAD-100](current-to-future-state-gap-analysis.md#gap-lead-100)).

The supplied Salesforce reference baseline is Winter ’27/API 68.0, verified 2026-12-25. These product references do not establish customer licences or a configured control.

| Topic | Official product evidence |
| --- | --- |
| Required data and process | [Lead fields](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/v68.0/object-lead.html) and [Opportunity fields](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/v68.0/object-opportunity.html). Distinct stage sets need separate [sales processes](https://help.salesforce.com/s/articleView?id=sf.customize_processes.htm&language=en_US&type=5) assigned through record types in Enterprise edition or higher. |
| Conversion | [Convert leads](https://help.salesforce.com/s/articleView?id=sf.leads_convert.htm&language=en_US&type=5), [Conversion considerations](https://help.salesforce.com/s/articleView?id=leads_notes.htm&language=en_US&type=5): cross-object duplicate rules do not run, cadence activities do not carry over, and deleting a shared activity from one conversion result removes it from the others. [The Lead's Chatter feed does not transfer](https://help.salesforce.com/s/articleView?id=000385450&language=en_US&type=1). See also [Validation setting](https://help.salesforce.com/s/articleView?id=000386851&language=en_US&type=1), [Queue ownership at conversion](https://developer.salesforce.com/docs/platform/api/guide/sforce-api-calls-convertlead.html). Lead has no standard deal amount; [custom Lead fields map only to custom Opportunity fields](https://help.salesforce.com/s/articleView?id=customize_mapleads_guidelines.htm&language=en_US&type=5). The [defaulting Flow example](https://help.salesforce.com/s/articleView?id=000384436&language=en_US&type=1) applies to new Opportunities, and the [converted-Lead setting](https://help.salesforce.com/s/articleView?id=005133039&language=en_US&type=1) does not govern Flows on other objects. Neither proves enforcement before attaching to an existing Opportunity. [Conversion can change an existing Opportunity's currency or fail on a product/currency mismatch](https://help.salesforce.com/s/articleView?id=000382564&language=en_US&type=1). |
| Assignment and merge | Salesforce permits only one active [Lead assignment rule](https://help.salesforce.com/s/articleView?id=service.customize_leadrules.htm&language=en_US&type=5) at a time. The rule stops at its first matching entry. [Flow round robin](https://help.salesforce.com/s/articleView?id=platform.automate_flow_build_example_route_leads_round_robin.htm&language=en_US&type=5) would distribute Leads from [queues](https://help.salesforce.com/s/articleView?id=queues_overview.htm&language=en_US&type=0) in a separate step. [Lightning Lead merge](https://help.salesforce.com/s/articleView?id=leads_merge_lex.htm&language=en_US&type=5) combines up to three Leads. [Apex `Database.merge`](https://developer.salesforce.com/docs/platform/apex-ref/references/apex-ref/v68.0/apex-methods-system-database.html) combines up to three records of the same type: Accounts, Contacts or Leads, not Opportunities. |
| Access and calendar | [Sharing model](https://help.salesforce.com/s/articleView?id=sf.managing_the_sharing_model.htm&language=en_US&type=0), [Restriction rules](https://help.salesforce.com/s/articleView?id=platform.security_restriction_rule.htm&language=en_US&type=5), [Lookup sharing](https://help.salesforce.com/s/articleView?id=000395996&language=en_US&type=1), [Partner licences](https://help.salesforce.com/s/articleView?id=users_license_types_communities.htm&language=en_US&type=0), [Outlook](https://help.salesforce.com/s/articleView?id=000388711&language=en_US&type=1), [Activity capture](https://help.salesforce.com/s/articleView?id=sf.eac_email_activity.htm&language=en_US&type=5). |
| Amount and scoring | [Opportunity amount and probability](https://help.salesforce.com/s/articleView?id=sales.opp_fields.htm&language=en_US&type=5), [Multiple currencies](https://help.salesforce.com/s/articleView?id=admin_enable_multicurrency_implications.htm&language=en_US&type=5). Use the org-specific setup counts for planning, not as proof of eligibility: 1,000 Leads and 120 conversions in 200 days per segment ([Lead scoring setup](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_els_setup_considerations.htm&language=en_US&type=5)); 200 Won and 200 Lost Opportunities in 24 months ([Opportunity scoring setup](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_setup_opportunity_scoring_considerations.htm&language=en_US&type=5)). Confirm entitlement, [actual Lead segment eligibility](https://help.salesforce.com/s/articleView?id=005459331&language=en_US&type=1) and [Opportunity history quality](https://help.salesforce.com/s/articleView?id=000394217&language=en_US&type=1) (lifespan, open-stage history and update activity) under [INP-01](target-state-architecture.md#inp-01) and [INP-05](target-state-architecture.md#inp-05). An ineligible Lead segment may be unscored. Global scoring is not guaranteed, and a global model is not trained on this business's data. Under [DEC-08](target-state-architecture.md#dec-08), Einstein would be optional guidance, separate from stage probability and forecasts. |

### Unverified expectations and open decisions

No business intent beyond the requested scope and constraints is recorded as approved. The checks in the [gap review](current-to-future-state-gap-analysis.md) and [companion gap CSV](current-to-future-state-gap-analysis.csv) describe future acceptance, not exercised scenarios. Filter the CSV by `target_design_ref` for the full rule sets behind each HLD; the Markdown supplies the corresponding decision anchors.

- **Core:** Sales Operations Manager settles conversion (including mass conversion), lifecycle and date defaults, assignment and scoring ([DEC-03](target-state-architecture.md#dec-03), [DEC-07](target-state-architecture.md#dec-07), [DEC-08](target-state-architecture.md#dec-08)); Customer Data Steward settles match and survivor policy ([DEC-05](target-state-architecture.md#dec-05), [DEC-09](target-state-architecture.md#dec-09), [INP-07](target-state-architecture.md#inp-07)). The steward and Security and Access Owner must settle the non-disclosing match control before enabling conversion under DEC-03 and [DEC-10](target-state-architecture.md#dec-10) ([GATE-01](target-state-architecture.md#gate-01), [GATE-02](target-state-architecture.md#gate-02)). Under DEC-03, consider a controlled attachment action if the standard path cannot prove the checks; keep unproven paths disabled. Separate Chatter history access is a nonblocking Sales Operations decision ([GAP-PLAT-14](current-to-future-state-gap-analysis.md#gap-plat-14)). Standard reopened close-date retention remains unverified; the proposed date confirmation does not rely on it.
- **Access and channels:** Security and Access Owner must settle all company paths under [DEC-10](target-state-architecture.md#dec-10) and [INP-06](target-state-architecture.md#inp-06). Sales Operations Manager settles the partner and activity choices; Marketing Operations Manager settles retained intake behavior when [INP-08](target-state-architecture.md#inp-08) is known. Entitlements, live automation, notices and alias behavior remain inputs ([INP-01](target-state-architecture.md#inp-01), [INP-03](target-state-architecture.md#inp-03), [INP-04](target-state-architecture.md#inp-04), [INP-09](target-state-architecture.md#inp-09)); the affected interfaces are reviewed separately under [GATE-04](target-state-architecture.md#gate-04).
- **Quote and reporting:** Sales Order Process Owner settles eligibility, projects and amount timing ([DEC-04](target-state-architecture.md#dec-04), [DEC-13](target-state-architecture.md#dec-13), [DEC-16](target-state-architecture.md#dec-16), INP-10). The documented `Amount` update assumes prices and products are not managed on Salesforce opportunity lines. Sales Operations Manager settles report measures and recurring revenue under INP-12; Security and Access Owner supplies retention and privacy needs ([INP-11](target-state-architecture.md#inp-11)).
