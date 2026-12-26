# Salesforce Lightning target-state architecture

## Executive summary

This design covers lead capture through quotation handoff. Salesforce would own CRM and customer identity; Odoo would keep quoting, orders, billing data, projects and source channels. Salesforce setup depends on company isolation and edition; quoting needs ownership, access and recovery decisions. The catalog records shipped behavior, not customer deployment, volumes or entitlements. The request sets scope and constraints; no target choice is approved.

## Existing architecture

**Recorded.** Odoo 20.0 shares `crm.lead` across leads and opportunities and `res.partner` across CRM and Sales. Sales extends CRM in-process, links orders by foreign key and can update expected revenue during confirmation ([CRM-BR-003](current-state/business-rules-catalog.md#crm-br-003), [CRM-BR-116](current-state/business-rules-catalog.md#crm-br-116)). Team inbox addresses (aliases) route [mail](#legacy-channel-boundaries). Assignment ships inactive with a configurable daily schedule ([CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049)). JSON-2 is Odoo’s external web API; configured webhooks send after commit.

**Access.** Operation grants cover own/unassigned or all CRM records, intersected with enabled companies; company-less records pass the company test, not the grant test ([CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099)). Orders use separate seller grants and have no blank-company exception. CRM grants sellers general contact create/edit; Sale grants sellers read and managers create/edit. Independent own-contact and Contact Creation grants still apply.

**Unverified.** Which bridges, jobs, external calls and local grants are deployed remains open; see [INP-03](#inp-03), [INP-04](#inp-04), [INP-06](#inp-06) and [INP-09](#inp-09).

## Target architecture

<a id="arc-01"></a>**ARC-01 — Salesforce boundary.** One production Salesforce environment (org) is proposed, subject to [DEC-10](#dec-10). [High-level design](high-level-design.md) owns workflows and objects; [integration architecture](target-integration-architecture.md) owns contracts.

<a id="arc-02"></a>**ARC-02 — Retained capabilities.** Odoo would keep Sales, Projects, Website, Live Chat, Events, Surveys, and Email and SMS Marketing. Mail and calendars would stay on their platform. Removing `crm` would remove 23 non-test dependent add-ons where installed (28 dependents less five test-only). The losses are:

- Website, chat, event, survey, mailbox and SMS CRM bridges; partner grades, portal and public partner/customer directories.
- Opportunity links and quote prefills on orders; CRM counts, totals and confirmation-driven revenue updates. Orders keep their own totals.
- Project links, defaults and automatic order selection for rebilling project costs; the order field stays.
- CRM channel and mailing counts, counts-based A/B selection, digest metrics, sales goals and CRM-granted contact writes.

Google and Outlook Calendar connectors do not depend on CRM; [INT-04](target-integration-architecture.md#int-04) is a proposed replacement for CRM meeting sync, not an uninstall consequence.

```mermaid
---
config:
  look: classic
---
flowchart LR
    Users[Sales users and files]
    MailCal[Mail and calendar platform]
    Partners[Partner users]
    Providers[Prospect, company<br/>and address providers]
    SMSP[SMS provider]
    Callers[Outside callers]
    Targets[Outside webhook targets]
    NoticeAudience[Shortage notice audience pending]
    LegacyCRM[Odoo CRM<br/>proposed for retirement]
    subgraph SFORG[Proposed Salesforce org]
        CRM[CRM workspace<br/>Lead and opportunity records<br/>Activities]
        Intake[CRM channel records<br/>Intake, attribution<br/>and chat access]
        Deals[CRM sales handoff<br/>Quotation requests, project links<br/>Expected amount]
        Accounts[CRM customer identity]
        Enrich[CRM provider exchanges<br/>Prospecting, enrichment,<br/>geocoding and SMS]
        Summary[Private order<br/>summaries]
        Reports[Reports and forecasts]
    end
    subgraph ODOO[Retained Odoo systems, proposed]
        Web[Website<br/>Forms, visits and reveal]
        Chat[Live Chat<br/>Conversations and participants]
        Events[Events and Surveys]
        Mkt[Email and SMS Marketing]
        Digest[Digests and goals]
        CustO[Odoo Contacts<br/>Customer copy and billing data]
        Sales[Sales<br/>Quotations, orders, products and prices]
        Proj[Projects]
        Ref[Reference values]
    end
    Users -->|INT-13, INT-14| CRM
    MailCal -->|INT-02| CRM
    MailCal <-->|INT-03, INT-04| CRM
    Web -->|INT-01, INT-21| Intake
    Chat -->|INT-05| Intake
    Events -->|INT-06, INT-07| Intake
    Mkt -->|INT-21| Intake
    Accounts -->|INT-15| CustO
    Deals -->|INT-16| Sales
    Sales -->|INT-17| Deals
    Sales -->|INT-18| Summary
    Deals <-->|INT-19| Sales
    Deals -->|INT-20| Proj
    Ref -->|INT-26| CRM
    CRM --> Reports
    Summary --> Reports
    Partners <-.->|INT-10| CRM
    Enrich <-.->|INT-08, INT-09, INT-11| Providers
    Web -.->|INT-30| Providers
    Providers -.->|INT-30| Enrich
    Enrich <-.->|INT-23 SMS and delivery status| SMSP
    Callers -.->|INT-24| CRM
    Users -.->|INT-25 signed-in user| LegacyCRM
    CRM -.->|INT-31| Targets
    Sales -.->|INT-12| Deals
    LegacyCRM -.->|INT-22| Mkt
    Intake -.->|INT-28| Mkt
    LegacyCRM -.->|INT-22, INT-27, INT-32| Web
    LegacyCRM -.->|INT-22, INT-33| Chat
    LegacyCRM -.->|INT-22| Events
    LegacyCRM -.->|INT-29| Digest
    Users -.->|INT-29 recipient opt-out, proposed retirement| Digest
    LegacyCRM -.->|INT-34| CustO
    Intake <-.->|INT-35| Chat
    Web -.->|INT-36| NoticeAudience
```

*Salesforce would own CRM; Odoo would keep transactions and channels. Solid: proposed connections. Dotted: proposed retirements at Odoo CRM and the labeled digest opt-out; otherwise conditional exchanges. Arrows follow data; the [integration register](target-integration-architecture.md#interface-register) shows who starts exchanges.*

<a id="arc-03"></a>**ARC-03 — Data authority.** Copies do not become masters.

| Domain | Proposed authority | Copy or reference | Settled by |
| --- | --- | --- | --- |
| Leads and opportunities, including expected amounts (`Amount` on opportunities) | Salesforce | Salesforce opportunity ID on Odoo orders and projects | [DEC-03](#dec-03) |
| Customer/contact identity and sales relationship | Salesforce | Odoo copy via [INT-15](target-integration-architecture.md#int-15), replacing the shared record | [DEC-05](#dec-05) |
| Customer tax, payment, pricing and accounting | Odoo | Not copied | [DEC-05](#dec-05) |
| Quotations, orders and lines | Odoo Sales | Salesforce read-only summaries ([INT-18](target-integration-architecture.md#int-18)) and immutable confirmation application log ([INT-17](target-integration-architecture.md#int-17)) | [DEC-04](#dec-04) |
| Products, prices and projects | Odoo | Not copied | [DEC-04](#dec-04) |
| CRM users, roles, teams and queues | Salesforce | Mapped to Odoo sellers and teams via [INT-26](target-integration-architecture.md#int-26) | [DEC-10](#dec-10), [DEC-15](#dec-15) |
| Companies and currencies | Odoo | Mapped Salesforce references via [INT-26](target-integration-architecture.md#int-26) | [DEC-15](#dec-15) |
| Exchange rates | Odoo | Not copied. Odoo would convert order totals before sending; Salesforce rates only if multiple currencies are enabled | [DEC-15](#dec-15) |
| Order tags, campaigns, mediums and sources | Odoo | Mapped Salesforce references via [INT-26](target-integration-architecture.md#int-26) | [DEC-15](#dec-15) |
| CRM activities, messages and meetings | Salesforce | Mailboxes and calendars would stay on their platform | [INT-03](target-integration-architecture.md#int-03), [INT-04](target-integration-architecture.md#int-04) |
| Website visits, chats, registrations, survey answers and mailings | Odoo | Resulting Salesforce lead, source key and scoped channel data | [DEC-12](#dec-12) |
| Partner grade and assignment | Pending | Pending | [DEC-11](#dec-11) |

Administrators would maintain one-to-one mappings; Salesforce copies would be read-only. [INT-26](target-integration-architecture.md#reference-projections) defines reconciliation.

Odoo clears links to deleted campaigns, mediums or sources ([CRM-BR-730](current-state/business-rules-catalog.md#crm-br-730)). Salesforce would preserve historical names ([GAP-ACT-81](current-to-future-state-gap-analysis.md#gap-act-81), Sales Operations Manager).

## Patterns carried forward or changed

<a id="arc-04"></a>**ARC-04 — Pattern changes.** Cross-system updates would show delays and support recovery.

| Pattern | Recorded | Proposed |
| --- | --- | --- |
| Lead/opportunity | Conversion changes type in place ([CRM-BR-080](current-state/business-rules-catalog.md#crm-br-080)) | Separate objects; one-way conversion ([GAP-CONV-02](current-to-future-state-gap-analysis.md#gap-conv-02)) |
| Sales extension | In-process quotation opener ([CRM-BR-111](current-state/business-rules-catalog.md#crm-br-111)) | Direct JSON-2 contracts; no deprecated RPC ([GAP-QUOTE-01](current-to-future-state-gap-analysis.md#gap-quote-01)) |
| Transaction | Confirmation can update revenue in-process ([CRM-BR-116](current-state/business-rules-catalog.md#crm-br-116)) | Separate commits; reconcile and resend with original IDs (replay) ([GAP-QUOTE-05](current-to-future-state-gap-analysis.md#gap-quote-05)) |
| Customer | Shared contact ([CRM-BR-090](current-state/business-rules-catalog.md#crm-br-090)) | Edit identity on Salesforce Contact ([GAP-CUST-04](current-to-future-state-gap-analysis.md#gap-cust-04)) |
| Access | Grants and company restriction ([CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099)) | Private sharing; isolation proof ([GAP-VIS-002](current-to-future-state-gap-analysis.md#gap-vis-002)) |
| Jobs | Scheduled assignment ([CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049)) | Retire allocator; schedule collection separately ([GAP-ASGN-08](current-to-future-state-gap-analysis.md#gap-asgn-08)) |
| Assignment | Capacity weighting ([CRM-BR-052](current-state/business-rules-catalog.md#crm-br-052)); merge ([CRM-BR-053](current-state/business-rules-catalog.md#crm-br-053)); conversion ([CRM-BR-279](current-state/business-rules-catalog.md#crm-br-279)) | First eligible queue ([GAP-ASGN-09](current-to-future-state-gap-analysis.md#gap-asgn-09)); no merge ([GAP-ASGN-10](current-to-future-state-gap-analysis.md#gap-asgn-10)) or conversion ([GAP-ASGN-36](current-to-future-state-gap-analysis.md#gap-asgn-36)) |
| Duplicates | Mixed merge yields opportunity ([CRM-BR-366](current-state/business-rules-catalog.md#crm-br-366)); ordinary limit five ([CRM-BR-361](current-state/business-rules-catalog.md#crm-br-361)) | Close/link mixed or opportunity duplicates ([GAP-DUPE-03](current-to-future-state-gap-analysis.md#gap-dupe-03)); merge up to three leads per pass ([GAP-DUPE-15](current-to-future-state-gap-analysis.md#gap-dupe-15)) |
| Aliases | Team inbox intake ([CRM-BR-006](current-state/business-rules-catalog.md#crm-br-006)) | Retain via new contract ([GAP-LEAD-006](current-to-future-state-gap-analysis.md#gap-lead-006)) |
| Webhooks | Optional post-commit sends | Retire unless needed; authenticated replacement ([GAP-PLAT-02](current-to-future-state-gap-analysis.md#gap-plat-02)) |

## Requirements that drive the design

<a id="arc-05"></a>**ARC-05 — Capacity, access and audit.** Enterprise [inbound API](https://developer.salesforce.com/docs/platform/salesforce-app-limits-cheatsheet/guide/salesforce-app-limits-platform-api.html): 100,000 requests per rolling 24 hours, plus licence allowances (1,000 per Salesforce or Salesforce Platform licence) and purchased capacity. [Data storage](https://help.salesforce.com/s/articleView?id=limits.htm&language=en_US&type=5) starts at 10 GB plus 20 MB/user. Salesforce server code (Apex) has [separate limits](https://developer.salesforce.com/docs/platform/apex-dev/references/apex-dev/v68.0/apex-gov-limits.html): 100 outbound calls and 120 seconds total per transaction. Verify allocations and growth ([INP-01](#inp-01), [INP-02](#inp-02)). Lead/opportunity sharing rules require Enterprise or higher. [Standard field history](https://help.salesforce.com/s/articleView?id=000384812&language=en_US&type=1) tracks 20 fields per object for 18 months in the interface and 24 via API; confirm audit needs ([INP-11](#inp-11)).

## Key decisions

Evaluate standard then declarative options before custom work, products or retention. Enterprise Architect is a proposed role; Integration Owner gains proposed approval duties. [Gap owners](current-to-future-state-gap-analysis.md) remain distinct.

| Decision | Proposed position | Alternatives and trade-off | Approver | Blocks |
| --- | --- | --- | --- | --- |
| <a id="dec-01"></a>DEC-01 | One production org for all selling companies, pending [DEC-10](#dec-10) | Per-company orgs duplicate setup and reporting | Enterprise Architect | Org setup |
| <a id="dec-02"></a>DEC-02 | Enterprise minimum for sharing | Professional simplifies access; Unlimited adds features | Enterprise Architect | Org setup |
| <a id="dec-03"></a>DEC-03 | Separate Lead/Opportunity, business accounts, one-way conversion | Opportunities alone lose intake separation; legacy-shaped custom object adds upkeep; Person Accounts are irreversible | Sales Operations Manager | Lead/opportunity/conversion build; [partner date/interest/submission](#gate-partner-policy) |
| <a id="dec-04"></a>DEC-04 | Odoo quotes/orders; Salesforce requests and shows status | Salesforce Quotes or Agentforce Revenue Management also move products/prices | Sales Order Process Owner | Quotation path |
| <a id="dec-05"></a>DEC-05 | Salesforce identity; Odoo billing/commercial fields | Odoo master shifts stewardship; master-data product adds a system | Customer Data Steward | Quotation path; [INT-34](target-integration-architecture.md#int-34); [conversion identity](#gate-crm-identity); [contact reuse](#gate-contact-reuse); [optional enrichment scheduling](#gate-enrichment-scheduling) |
| <a id="dec-06"></a>DEC-06 | Salesforce initiates direct JSON-2; Odoo extension stores keys, replays results and captures confirmations/order changes | Standard API and Flow can orchestrate, not atomically persist Odoo commands with replay results or confirmations with durable snapshots. Middleware adds upkeep without closing that gap | Integration Owner | All [FAM-01](target-integration-architecture.md#fam-01)/[FAM-02](target-integration-architecture.md#fam-02) |
| <a id="dec-07"></a>DEC-07 | Lead rule, queues and round robin; no weighting, merge or conversion | Custom routing/product preserves behavior at higher cost | Sales Operations Manager | Assignment; [roster/queue](#gate-roster-access); [inbox defaults](#gate-inbox-defaults) |
| <a id="dec-08"></a>DEC-08 | Stage probability with override; Einstein separately if licensed | Stage-only loses scoring guidance; legacy model costs upkeep | Sales Operations Manager | Scoring |
| <a id="dec-09"></a>DEC-09 | Lead/contact duplicate rules; manually close/link duplicate opportunities instead of merging | Custom merge/product adds cost and survivor risk | Customer Data Steward | [Detection/matching, merge, conversion checks](#gate-crm-identity); [contact reuse](#gate-contact-reuse) |
| <a id="dec-10"></a>DEC-10 | Private defaults; prove company-scoped roles and teams | Multi-org duplicates administration; open access broadens visibility; territories add grants | Security and Access Owner | Org/access; [CRM](#gate-crm-identity), [quotation](#gate-quotation-access) and [interface](#gate-interface-access) access |
| <a id="dec-11"></a>DEC-11 | Salesforce partner site if [used](#inp-05); [partner licences required](#inp-01) | Odoo portal needs integration; retirement loses partner self-service | Sales Operations Manager | [INT-10](target-integration-architecture.md#int-10), [INT-11](target-integration-architecture.md#int-11), [INT-12](target-integration-architecture.md#int-12) |
| <a id="dec-12"></a>DEC-12 | Retain Odoo channels; collect results and report mailing lead counts in Salesforce | Salesforce products ([chat entitlement](#inp-01)); return counts via extra interfaces | Marketing Operations Manager | [Channel choices](#channel-decisions); [SMS exception](#gate-sms-exception) |
| <a id="dec-13"></a>DEC-13 | `Amount` holds legacy expected revenue; apply each confirmation snapshot once | Current-state polling misses changes; no update leaves manual amounts | Sales Order Process Owner | [INT-17](target-integration-architecture.md#int-17) |
| <a id="dec-14"></a>DEC-14 | Dedicated Odoo service users; verify actor/seller; summaries limited to approved roles | Per-user credentials add upkeep; all opportunity readers would see order data | Security and Access Owner | [INT-15–20](#quotation-interfaces); [INT-26 scope/grants](#gate-reference-collection) |
| <a id="dec-15"></a>DEC-15 | Mapped keys, replay, retries and reconciliation | Name matching risks ambiguity; manual-only reconciliation costs time | Integration Owner | [FAM-01](target-integration-architecture.md#fam-01)/[FAM-02](target-integration-architecture.md#fam-02); [INT-02](target-integration-architecture.md#int-02) retries |
| <a id="dec-16"></a>DEC-16 | Retire order-side opportunity creation; keep linking; rebuild project default and reinvoiced-order fill as separate choices | Retire each or rebuild unchanged; weigh manual effort against integration | Sales Order Process Owner | [INT-19](target-integration-architecture.md#int-19)/[INT-20](target-integration-architecture.md#int-20); [INT-16](target-integration-architecture.md#int-16) project steps |

**Company isolation.** Sharing only adds access; a company field cannot deny it. Standard-object hierarchy is mandatory; restriction rules exclude leads and opportunities. For each [access path](#company-isolation-review), the Security and Access Owner must verify a preventive control or accept its residual risk in writing. Otherwise [DEC-01](#dec-01) falls back to one org per company.

## Outstanding inputs, approvals and gates

Suppliers provide evidence; [approval routing](#input-routing) identifies who decides.

| Input | Needed | Supplier |
| --- | --- | --- |
| <a id="inp-01"></a>INP-01 | Org, edition, licences, allocations, user counts | Enterprise Architect |
| <a id="inp-02"></a>INP-02 | CRM records/files and growth; submissions/orders per day | CRM System Administrator |
| <a id="inp-03"></a>INP-03 | Add-ons, automations, actions, recycle rules, imports | CRM System Administrator |
| <a id="inp-04"></a>INP-04 | Settings, jobs, flags, languages, notices, digests, goals, device sharing, reporting | CRM System Administrator |
| <a id="inp-05"></a>INP-05 | Stages, teams, deal history, conversion, grades/products | Sales Operations Manager |
| <a id="inp-06"></a>INP-06 | Grants, companies/currencies, partner and mailing-owner access | Security and Access Owner |
| <a id="inp-07"></a>INP-07 | Duplicates, contact mergers, contact languages | Customer Data Steward |
| <a id="inp-08"></a>INP-08 | Channels, attribution, [Lead Recall](target-integration-architecture.md#int-28) (team-reply mailing), website SMS | Marketing Operations Manager |
| <a id="inp-09"></a>INP-09 | Aliases, provider responses/credits, link callers, geocoding, network/limits | Integration Owner |
| <a id="inp-10"></a>INP-10 | Won/Lost quoting, who quotes, event products | Sales Order Process Owner |
| <a id="inp-11"></a>INP-11 | Audit fields, retention, privacy | Security and Access Owner |
| <a id="inp-12"></a>INP-12 | Expected amount, recurring revenue and report definitions | Sales Operations Manager |

An open decision or `Blocks implementation:` gap holds only the work named. `Does not block:` holds nothing.

| Gate | Scope and blocking decisions |
| --- | --- |
| <a id="gate-01"></a>GATE-01 | Org/access: [DEC-01](#dec-01), [DEC-02](#dec-02), [DEC-10](#dec-10); [roster/queue access](#gate-roster-access). |
| <a id="gate-02"></a>GATE-02 | [DEC-03](#dec-03): Lead/Opportunity/conversion build; [DEC-07](#dec-07): assignment only; [DEC-08](#dec-08): scoring only. Scoped holds: [identity/duplicates/access](#gate-crm-identity), [automation](#gate-crm-automation), [recurring value/reporting](#gate-crm-reporting). |
| <a id="gate-03"></a>GATE-03 | [INT-15–20](#quotation-interfaces): [DEC-04](#dec-04), [DEC-05](#dec-05), [DEC-06](#dec-06), [DEC-14](#dec-14), [DEC-15](#dec-15) throughout; [DEC-13](#dec-13) only [INT-17](target-integration-architecture.md#int-17); [DEC-16](#dec-16) only [INT-19](target-integration-architecture.md#int-19)/[INT-20](target-integration-architecture.md#int-20) and [INT-16](target-integration-architecture.md#int-16) project steps; [order link/amount access](#gate-quotation-access). |
| <a id="gate-04"></a>GATE-04 | Other interfaces individually: [scoped decisions](#gate-interface-decisions) and [gap blockers](current-to-future-state-gap-analysis.md), including [INT-13 upload](#gate-file-upload), [INT-26](#gate-reference-collection) and [INT-32–36](#channel-decisions). |

## Evidence appendix

This appendix explains the evidence behind the context figure, which behaviors are recorded, and what remains to be verified or decided before implementation.

### Evidence and figure derivation

**Recorded behavior.** The [catalog](current-state/business-rules-catalog.md) and [rule inventory](current-state/business-rules-catalog.csv) describe Odoo 20.0 at `ee8c13eaa57177845e36b2aee2d8717d013310dd`. All 730 decisions are Pending review. [CRM-BR-108](current-state/business-rules-catalog.md#crm-br-108) remains Unverified, owned by the Security and Access Owner; [GAP-VIS-010](current-to-future-state-gap-analysis.md#gap-vis-010) holds only the affected configured automation. The prior guide identifies ten flagged rules and treats the catalog as a baseline, not a record of customer deployment or an approval: `blitzy/documentation/Project Guide - cb0b789d-33c2-482b-aa88-c6a3760c9c62.md::Critical Unresolved Issues::L31-L39`; `blitzy/documentation/Project Guide - cb0b789d-33c2-482b-aa88-c6a3760c9c62.md::Summary & Recommendations::L196-L202`.

| Claim | Pinned source and interpretation |
| --- | --- |
| Version and model | `odoo/release.py::version_info::L15-L17`; `addons/crm/models/crm_lead.py::CrmLead.type::L126-L128` defines the two types. `addons/crm/models/crm_lead.py::CrmLead.partner_id::L167-L169` and `addons/sale/models/sale_order.py::SaleOrder.partner_id::L76-L79` name `res.partner`; Sales requires it. |
| CRM and Sales share the process and database | `addons/sale_crm/models/crm_lead.py::CrmLead::L8-L13` extends CRM; `addons/sale_crm/models/sale_order.py::SaleOrder.opportunity_id::L10-L12` links orders; `addons/sale_crm/models/sale_order.py::SaleOrder.action_confirm::L14-L18` calls the CRM revenue hook in confirmation. |
| Access differs across CRM and orders | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L2-L5` shows grants and restriction; `addons/sale/security/ir.access.csv::sale_order_comp_rule::L32-L35` is separately scoped. `addons/crm/security/ir.access.csv::res_partner_rule_edit_all::L8-L10` adds general contact creation and editing for sales users; `addons/sale/security/ir.access.csv::res_partner_rule_edit_all::L19-L21` grants read to ordinary sellers and create/edit to sales managers. These are module grants, not effective permissions: `odoo/addons/base/security/ir.access.csv::res_partner_rule_write_self::L54-L59` independently lets internal users edit their own contact and Contact Creation users create and edit contacts, subject to contact rules. `odoo/addons/base/security/base_groups.xml::group_partner_manager::L73-L78` defines the Contact Creation group. |
| Mail and assignment | `addons/crm/models/crm_team.py::CrmTeam._alias_get_creation_values::L171-L181` sets team/type defaults; `addons/mail/models/mail_thread.py::MailThread._message_route_process::L1412-L1425` distinguishes updates from new threads. [CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049) records the inactive daily job; `addons/crm/data/ir_cron_data.xml::ir_cron_crm_lead_assign::L3-L12` and `addons/crm/models/res_config_settings.py::ResConfigSettings.set_values::L148-L163` show its configurable schedule. [CRM-BR-279](current-state/business-rules-catalog.md#crm-br-279) traces assignment and conversion to `addons/crm/models/crm_team.py::CrmTeam._assign_and_convert_leads._assign_lead::L676-L679` and `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842`; [HLD-04](high-level-design.md#hld-04) owns the workflow and exceptions. |
| CRM-dependent capabilities | The [catalog coverage](current-state/business-rules-catalog.md#coverage), `docs/current-state/business-rules-catalog.md::Coverage::L1131-L1158`, establishes the manifest closure; 28 rows minus five test-only rows gives 23 potentially affected non-test add-ons, not an installation count. `addons/partnership/models/sale_order.py::SaleOrder._add_partnership::L32-L36` writes the grade. [CRM-BR-129](current-state/business-rules-catalog.md#crm-br-129), [CRM-BR-720](current-state/business-rules-catalog.md#crm-br-720), [CRM-BR-218](current-state/business-rules-catalog.md#crm-br-218) and [CRM-BR-220](current-state/business-rules-catalog.md#crm-br-220) cover counts, A/B choice, digests and goals. |
| Order totals versus CRM summaries | `addons/sale_crm/models/crm_lead.py::CrmLead._compute_sale_data::L15-L27` calculates CRM indicators; `addons/sale_crm/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L77-L96` sets defaults; `addons/sale/models/sale_order.py::SaleOrder._compute_amounts::L725-L741` computes independent totals. |
| Project effects | `addons/crm_sale_project/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L103-L109` provides the default; `addons/crm_sale_project/models/sale_order.py::SaleOrder.create::L7-L17` fills eligible projects. `addons/sale_project/models/project_project.py::ProjectProject.reinvoiced_sale_order_id::L47-L49` defines the retained field. |
| Calendar connectors | `addons/google_calendar/__manifest__.py::depends::L6-L6` and `addons/microsoft_calendar/__manifest__.py::depends::L6-L6` list Calendar and the respective account connector, not CRM. **Uncataloged — Pending catalog and owner review.** The Sales Operations Manager owns [GAP-PLAT-01](current-to-future-state-gap-analysis.md#gap-plat-01); the proposed CRM calendar operation needs separate approval from the Security and Access Owner. |
| External API | `addons/rpc/controllers/json2.py::WebJson2Controller.web_json_2_rpc::L48-L57` defines the authenticated JSON-2 route. `odoo/http/retrying.py::retrying::L110-L113` shows the request commit. `addons/rpc/controllers/__init__.py::RPC_DEPRECATION_NOTICE::L6-L11` schedules the old RPC endpoints for Odoo 22 removal. |
| Outbound post-commit webhook | `odoo/addons/base/models/ir_actions.py::IrActionsServer._run_action_webhook::L1084-L1100` schedules the optional send after commit. **Uncataloged — Pending catalog and owner review.** The Integration Owner owns [GAP-PLAT-02](current-to-future-state-gap-analysis.md#gap-plat-02). |

**Proposed design.** The context figure groups proposed Salesforce and retained Odoo nodes by the authorities in [ARC-03](#arc-03) and shows outgoing Odoo CRM separately. Its edges use the [interface register](target-integration-architecture.md#interface-register), not an inventory of customer connections. Reports consume CRM data and access-scoped order summaries. [HLD-09](high-level-design.md#hld-09) and [HLD-10](high-level-design.md#hld-10) describe the access and quotation paths. Assessment links include [customer matching](current-to-future-state-gap-analysis.md#gap-quote-02), [quotation creation](current-to-future-state-gap-analysis.md#gap-quote-01), [confirmation amount](current-to-future-state-gap-analysis.md#gap-quote-05), [project default](current-to-future-state-gap-analysis.md#gap-quote-06) and [reinvoiced-order fill](current-to-future-state-gap-analysis.md#gap-quote-07).

**Platform evidence.** Salesforce product baseline: Winter ’27, API 68.0; research verification date 2026-12-25. [Sharing rules](https://help.salesforce.com/s/articleView?id=sf.security_sharing_rule_considerations.htm&language=en_US&type=5), [sharing model](https://help.salesforce.com/s/articleView?id=sf.managing_the_sharing_model.htm&language=en_US&type=0), [restriction rules](https://help.salesforce.com/s/articleView?id=platform.security_restriction_rule.htm&language=en_US&type=5) and [multi-org guidance](https://architect.salesforce.com/docs/architect/well-architected/guide/trust.html) inform isolation. [Conversion](https://help.salesforce.com/s/articleView?id=sf.leads_convert.htm&language=en_US&type=5), [person accounts](https://help.salesforce.com/s/articleView?id=sales.account_person_enable.htm&language=en_US&type=5) and [multiple currencies](https://help.salesforce.com/s/articleView?id=admin_enable_multicurrency_implications.htm&language=en_US&type=5) inform design alternatives. Capacity figures are platform baselines, not confirmed customer allocations or a throughput guarantee.

- <a id="dec-04-platform-evidence"></a>[DEC-04](#dec-04): A [standard Salesforce Quote](https://help.salesforce.com/s/articleView?id=quotes_overview.htm&language=en_US&type=5) can stand alone without an opportunity; priced lines require products and price books. [Agentforce Revenue Management](https://www.salesforce.com/sales/revenue-lifecycle-management/) also uses a product catalog and pricing. Moving priced quoting to either alternative would move the product and price catalog; retaining quotations and orders in Odoo remains proposed ([GAP-QUOTE-01](current-to-future-state-gap-analysis.md#gap-quote-01)).
- [DEC-07](#dec-07): [Lead assignment rules](https://help.salesforce.com/s/articleView?id=service.customize_leadrules.htm&language=en_US&type=5) stop at the first match; [queues](https://help.salesforce.com/s/articleView?id=queues_overview.htm&language=en_US&type=0) can own leads, not opportunities. [Flow supports round-robin lead assignment](https://help.salesforce.com/s/articleView?id=platform.automate_flow_build_example_route_leads_round_robin.htm&language=en_US&type=5).
- [DEC-08](#dec-08): [Opportunity probability](https://help.salesforce.com/s/articleView?id=sales.opp_fields.htm&language=en_US&type=5) follows stage and can be overridden. An org-specific [Einstein lead model](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_els_setup_considerations.htm&language=en_US&type=5) requires at least 1,000 leads and 120 conversions in 200 days; the org-specific [opportunity model](https://help.salesforce.com/s/articleView?id=sf.einstein_sales_setup_opportunity_scoring_considerations.htm&language=en_US&type=5) requires at least 200 won and 200 lost opportunities in 24 months. Confirm entitlement under [INP-01](#inp-01) and qualifying history under [INP-05](#inp-05); neither is established.
- [DEC-09](#dec-09): Salesforce supplies [duplicate rules for leads and contacts](https://trailhead.salesforce.com/content/learn/modules/sales_admin_duplicate_management/sales_admin_duplicate_management_unit_1). Lightning [merges up to three leads](https://help.salesforce.com/s/articleView?id=leads_merge_lex.htm&language=en_US&type=5); [Apex merge](https://developer.salesforce.com/docs/platform/apex-ref/references/apex-ref/v68.0/apex-methods-system-database.html) supports accounts, contacts and leads, up to three records, not opportunities.
- [DEC-11](#dec-11): Partner users need [Experience Cloud partner licences](https://help.salesforce.com/s/articleView?id=users_license_types_communities.htm&language=en_US&type=0). Entitlement ([INP-01](#inp-01)) and partner channel use ([INP-05](#inp-05)) remain unconfirmed.

[Field Audit Trail](https://help.salesforce.com/s/articleView?id=platform.field_audit_trail.htm&language=en_US&type=5) is a paid add-on that increases both the number of tracked fields and retention beyond [standard field history](https://help.salesforce.com/s/articleView?id=000384812&language=en_US&type=1). Salesforce’s pages disagree on the paid field count. Consider the add-on only if the required field count or retention exceeds standard history; entitlement, applicable limits and selection remain pending under [INP-11](#inp-11).

### Legacy channel boundaries

The [catalog](current-state/business-rules-catalog.md) records these in-process bridges and optional provider exchanges. It does not establish which are deployed or used, or how a provider responds in production ([INP-03](#inp-03), [INP-08](#inp-08), [INP-09](#inp-09)).

| Record owner | Recorded directions | Evidence |
| --- | --- | --- |
| Odoo Website owns forms, visitors and page tracking | Enabled forms pass submitted fields and files to CRM; linked visitors supply page-view history. CRM supplies visitor lead counts and fallback email/mobile values, and can supply context for the visitor email/SMS composer. | [CRM-BR-148](current-state/business-rules-catalog.md#crm-br-148), [CRM-BR-151](current-state/business-rules-catalog.md#crm-br-151), [CRM-BR-446](current-state/business-rules-catalog.md#crm-br-446), [CRM-BR-445](current-state/business-rules-catalog.md#crm-br-445), [CRM-BR-441](current-state/business-rules-catalog.md#crm-br-441), [CRM-BR-659](current-state/business-rules-catalog.md#crm-br-659), [CRM-BR-128](current-state/business-rules-catalog.md#crm-br-128) |
| Odoo Live Chat owns conversations, participants and chatbot scripts | Eligible chatbot steps and operator commands pass conversation history and origin to CRM. CRM returns an operator-created record link to the chat and attributed CRM counts to chatbot scripts. | [CRM-BR-009](current-state/business-rules-catalog.md#crm-br-009), [CRM-BR-010](current-state/business-rules-catalog.md#crm-br-010), [CRM-BR-655](current-state/business-rules-catalog.md#crm-br-655), [CRM-BR-493](current-state/business-rules-catalog.md#crm-br-493) |
| Odoo Events owns events and registrations | Event rules send qualifying registration data to CRM, and eligible registration edits update contact details there. CRM supplies lead counts and drill-downs on events and registrations. | [CRM-BR-013](current-state/business-rules-catalog.md#crm-br-013), [CRM-BR-015](current-state/business-rules-catalog.md#crm-br-015), [CRM-BR-484](current-state/business-rules-catalog.md#crm-br-484), [CRM-BR-485](current-state/business-rules-catalog.md#crm-br-485), [CRM-BR-486](current-state/business-rules-catalog.md#crm-br-486), [CRM-BR-487](current-state/business-rules-catalog.md#crm-br-487) |
| Odoo Surveys owns surveys, marked answers and responses | Qualifying completed responses create linked CRM opportunities; CRM supplies attributed lead counts back to Surveys. | [CRM-BR-012](current-state/business-rules-catalog.md#crm-br-012), [CRM-BR-477](current-state/business-rules-catalog.md#crm-br-477) |
| Odoo Email and SMS Marketing own mailings and campaigns | CRM links results to a mailing's attribution reference and supplies counts for statistics and Email/SMS A/B winner selection. Lead Recall defaults its audience to contacts and uses a CRM team alias when available; admitted replies can reach CRM. | [CRM-BR-129](current-state/business-rules-catalog.md#crm-br-129), [CRM-BR-719](current-state/business-rules-catalog.md#crm-br-719), [CRM-BR-720](current-state/business-rules-catalog.md#crm-br-720), [CRM-BR-219](current-state/business-rules-catalog.md#crm-br-219) |
| Prospect provider owns search results | Odoo CRM sends mining criteria and existing reveal IDs; returned prospects can create CRM records. | [CRM-BR-017](current-state/business-rules-catalog.md#crm-br-017); `addons/crm_iap_mine/models/crm_iap_lead_mining_request.py::CrmIapLeadMiningRequest._perform_request::L191-L224` |
| Company provider owns enrichment responses | CRM sends eligible email domains; usable company data fills empty mapped CRM fields. | [CRM-BR-096](current-state/business-rules-catalog.md#crm-br-096); `addons/crm_iap_enrich/models/crm_lead.py::CrmLead._process_leads::L70-L84` |
| Address provider supplies coordinates | CRM sends a lead address for geocoding when eligible; returned coordinates support partner routing. | [CRM-BR-406](current-state/business-rules-catalog.md#crm-br-406) |
| Odoo SMS owns message records; the SMS provider supplies delivery results | The CRM composer initiates SMS; Odoo SMS sends numbers and text to the provider and processes returned status. | [CRM-BR-127](current-state/business-rules-catalog.md#crm-br-127); `addons/sms/models/sms_sms.py::SmsSms._send_with_api::L193-L224` |
| Odoo Website owns recorded visits and reveal rules; the reveal provider supplies matches | Website reveal sends visitor IP addresses and rule criteria; usable matches create CRM records. The job can email rule creators on a credit shortage. | [CRM-BR-170](current-state/business-rules-catalog.md#crm-br-170), [CRM-BR-656](current-state/business-rules-catalog.md#crm-br-656); `addons/website_crm_iap_reveal/models/crm_reveal_rule.py::CrmRevealRule._prepare_iap_payload::L242-L262` |

### Company isolation review

The Security and Access Owner can approve one org under [DEC-10](#dec-10) only after reviewing every path: each needs either a proven preventive control or the owner’s written acceptance of that path’s residual risk. Periodic access reports detect mistakes but do not prevent disclosure. [GAP-VIS-002](current-to-future-state-gap-analysis.md#gap-vis-002) and [GAP-PLAT-04](current-to-future-state-gap-analysis.md#gap-plat-04) track the decisions.

| Path | Proposed treatment and pending evidence |
| --- | --- |
| Company-less records | The proposed **Selling company** field on Leads and Opportunities would hold the Odoo company and be required on new records. The standard [Lead `Company` field](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/v68.0/object-lead.html) holds the prospect’s company, not the selling company. The Security and Access Owner decides how to scope existing company-less records, which pass the legacy company test but still require an access grant ([CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099)). |
| Ownership | A validation rule refuses an owner whose selling company differs from the record’s. Prove the rule applies on ownership transfers, conversion and imports. |
| Roles, sharing rules, queues and teams | Private organization-wide defaults; one role branch and one set of queues per company. Flow rejects cross-company team membership. Prove inherited and explicit grants do not cross branches. |
| Manual sharing | No preventive control or platform switch was identified for these objects. Prove a control or obtain written acceptance of this path’s residual risk. |
| Accounts and contacts | Private by default; share only with companies that sell to the customer. Prove account access does not expose opportunities of other companies. |
| Senior users and administrators | Require the Security and Access Owner to approve a named list; verify that only listed senior users and administrators receive all-company access. |
| Partner users | If [DEC-11](#dec-11) retains the channel, prove users can see only records assigned to their partner account, not the buyer account. |
| Order summaries | Under [DEC-14](#dec-14), the mapped seller would own each summary. A [custom lookup to Opportunity](https://help.salesforce.com/s/articleView?id=000395996&language=en_US&type=1) would allow summaries to use their own private sharing, limited to approved roles. Prove opportunity access alone cannot expose a summary, and writes and reassignments reject a mapped seller outside the summary’s selling company. |

### Channel decisions

For [DEC-12](#dec-12), see [INT-01](target-integration-architecture.md#int-01), [INT-05](target-integration-architecture.md#int-05), [INT-06](target-integration-architecture.md#int-06), [INT-07](target-integration-architecture.md#int-07), [INT-21](target-integration-architecture.md#int-21), [INT-22](target-integration-architecture.md#int-22) and [INT-28](target-integration-architecture.md#int-28). For mailing counts, the Marketing Operations Manager settles the interface; the Sales Operations Manager owns [GAP-ACT-11](current-to-future-state-gap-analysis.md#gap-act-11).

- [INT-32](target-integration-architecture.md#int-32) would retire the flow of CRM-derived visitor contact values back to Website ([CRM-BR-441](current-state/business-rules-catalog.md#crm-br-441), [GAP-CUST-47](current-to-future-state-gap-analysis.md#gap-cust-47)), independently of visit collection or the visitor composer.
- [INT-33](target-integration-architecture.md#int-33) would retire the automatic CRM creation backlink to Live Chat ([CRM-BR-655](current-state/business-rules-catalog.md#crm-br-655), [GAP-ACT-16](current-to-future-state-gap-analysis.md#gap-act-16)), independently of chat intake. [DEC-10](#dec-10) also applies to chat visibility.
- [INT-34](target-integration-architecture.md#int-34) proposes retiring CRM counts and drill-down from Odoo Contacts, including assigned-partner relationships ([CRM-BR-095](current-state/business-rules-catalog.md#crm-br-095), [CRM-BR-448](current-state/business-rules-catalog.md#crm-br-448), [CRM-BR-740](current-state/business-rules-catalog.md#crm-br-740)). The Customer Data Steward decides under [DEC-05](#dec-05). Authorized Salesforce users would view the customer there; no new Odoo count feed is proposed. See the [drill-down](current-to-future-state-gap-analysis.md#gap-cust-09), [partner counts](current-to-future-state-gap-analysis.md#gap-cust-52) and [contact counts](current-to-future-state-gap-analysis.md#gap-cust-70) assessments.
- [INT-35](target-integration-architecture.md#int-35) is pending under [DEC-10](#dec-10) and [DEC-12](#dec-12), separately from intake and the creation backlink. CRM initiates access; Live Chat holds the origin conversation, participants and visitor-linked sessions. The Security and Access Owner settles permission to open the origin, read or add participants, and count or open visitor sessions ([CRM-BR-491](current-state/business-rules-catalog.md#crm-br-491), [CRM-BR-492](current-state/business-rules-catalog.md#crm-br-492), [CRM-BR-495](current-state/business-rules-catalog.md#crm-br-495), [CRM-BR-496](current-state/business-rules-catalog.md#crm-br-496)), in consultation with the Marketing Operations Manager, who separately settles channel retention. See the [origin](current-to-future-state-gap-analysis.md#gap-vis-032), [participants](current-to-future-state-gap-analysis.md#gap-vis-033), [count](current-to-future-state-gap-analysis.md#gap-vis-034) and [navigation](current-to-future-state-gap-analysis.md#gap-vis-035) assessments.
- [INT-36](target-integration-architecture.md#int-36): In Odoo, the reveal job attempts to email reveal-rule creators when the provider reports insufficient credit ([CRM-BR-656](current-state/business-rules-catalog.md#crm-br-656)). The notice would end if [INT-30](target-integration-architecture.md#int-30) retires. Only if the Marketing Operations Manager retains reveal would the Sales Operations Manager separately decide whether to send a notice, who receives it and how often it repeats. The target audience is pending; a named account owner is one option ([GAP-ACT-17](current-to-future-state-gap-analysis.md#gap-act-17)).

Under [GATE-04](#gate-04), any hold applies only to the interface it names.

#### Conditional products

No product is selected, and business need is unconfirmed. Decide separately whether to retire each exchange or assess a product against the [operation contract](target-integration-architecture.md#product-operations).

| Interface and candidate capability | Standard/declarative fit limit | Cost if retired | Status | Approver |
| --- | --- | --- | --- | --- |
| [INT-08](target-integration-architecture.md#int-08) prospect mining | Standard Lead entry/import and Flow can process supplied prospects, not find external companies and contacts by market criteria. | Staff would source prospects elsewhere and enter or import them. | Pending | Marketing Operations Manager |
| [INT-09](target-integration-architecture.md#int-09) company enrichment | Standard fields and Flow can store and validate known company data, not supply company details from an email domain without an external source. | Staff would research and fill missing company details. | Pending | Customer Data Steward |
| [INT-11](target-integration-architecture.md#int-11) address geocoding for partner routing | Standard address fields and Flow can route using known data; equivalent coordinates for the proposed routing scope are not established. | If partner routing stays, staff would route without coordinates or supply them separately. | Pending | Sales Operations Manager |
| [INT-23](target-integration-architecture.md#int-23) CRM SMS delivery/status | Standard email and Flow notifications can support follow-up; neither supplies this outbound SMS and provider delivery-status exchange. | Sellers would lose CRM texting and SMS delivery visibility. | Pending | Sales Operations Manager |
| [INT-28](target-integration-architecture.md#int-28) Lead Recall mailing | Standard campaign lists and declarative mail automation can select and notify audiences; they do not establish reply routing to the mapped team inbox or authorized reply correlation. | Marketing would lose the CRM-driven Recall and its reply route; follow-up would need a separate process. | Pending | Marketing Operations Manager; Integration Owner for replies |
| [INT-30](target-integration-architecture.md#int-30) website visitor reveal | Standard forms identify people who submit; Flow can route known visitor data but does not identify companies from anonymous visits. | Marketing would lose prospect leads inferred from anonymous traffic. | Pending | Marketing Operations Manager; Security and Access Owner for visitor privacy |

<a id="quotation-interfaces"></a>

### Quotation path interfaces

The quotation path covers [INT-15](target-integration-architecture.md#int-15), [INT-16](target-integration-architecture.md#int-16), [INT-17](target-integration-architecture.md#int-17), [INT-18](target-integration-architecture.md#int-18), [INT-19](target-integration-architecture.md#int-19) and [INT-20](target-integration-architecture.md#int-20).

### Scoped gate decisions

These routes supplement the gate table. Each review applies only to the work named; interface adoption, business policy and access or contract approval remain separate.

| Gate and affected work | Pending decision and approver | Gap evidence |
| --- | --- | --- |
| <a id="gate-roster-access"></a>[GATE-01](#gate-01): roster and queue access | Sales Operations Manager settles roster and ownership policy ([DEC-07](#dec-07)); Security and Access Owner approves roster and queue access under [DEC-10](#dec-10). | [GAP-ASGN-19](current-to-future-state-gap-analysis.md#gap-asgn-19), [GAP-VIS-001](current-to-future-state-gap-analysis.md#gap-vis-001), [GAP-VIS-016](current-to-future-state-gap-analysis.md#gap-vis-016) |
| <a id="gate-crm-identity"></a>[GATE-02](#gate-02): duplicate detection, matching, merge and conversion identity checks | Customer Data Steward settles duplicate detection, matching and merge ([DEC-09](#dec-09)) and the identity checks for conversion ([DEC-05](#dec-05), [DEC-09](#dec-09)). Sales Operations Manager owns conversion eligibility ([DEC-03](#dec-03)). Security and Access Owner approves read enforcement for duplicate indicators and the access and company checks for conversion under [DEC-10](#dec-10). | [GAP-DUPE-01](current-to-future-state-gap-analysis.md#gap-dupe-01), [GAP-DUPE-02](current-to-future-state-gap-analysis.md#gap-dupe-02), [GAP-CONV-03](current-to-future-state-gap-analysis.md#gap-conv-03), [GAP-PLAT-12](current-to-future-state-gap-analysis.md#gap-plat-12) |
| <a id="gate-crm-automation"></a>[GATE-02](#gate-02): CRM work affected by an unverified required action | Security and Access Owner decides the CRM effect in [HLD-13](high-level-design.md#hld-13) from [INP-03](#inp-03). Integration Owner decides any required [INT-31](target-integration-architecture.md#int-31) contract separately under [GATE-04](#gate-04). | [GAP-VIS-010](current-to-future-state-gap-analysis.md#gap-vis-010), [GAP-PLAT-02](current-to-future-state-gap-analysis.md#gap-plat-02) |
| <a id="gate-crm-reporting"></a>[GATE-02](#gate-02): retained recurring-value and CRM reporting slices | Sales Operations Manager decides definitions and reporting under [INP-12](#inp-12), separately from scoring. Security and Access Owner approves field and report readership where required ([DEC-10](#dec-10), [INP-06](#inp-06)). | [GAP-LEAD-071](current-to-future-state-gap-analysis.md#gap-lead-071), [GAP-SCORE-18](current-to-future-state-gap-analysis.md#gap-score-18), [GAP-SCORE-36](current-to-future-state-gap-analysis.md#gap-score-36), [GAP-SCORE-42](current-to-future-state-gap-analysis.md#gap-score-42) |
| <a id="gate-quotation-access"></a>[GATE-03](#gate-03): company scope for [INT-19](target-integration-architecture.md#int-19) order linking and [INT-17](target-integration-architecture.md#int-17) confirmation-to-Amount | Security and Access Owner approves company scope and access under [DEC-10](#dec-10) and [DEC-14](#dec-14); Sales Order Process Owner retains the link and amount decisions. | [GAP-QUOTE-03](current-to-future-state-gap-analysis.md#gap-quote-03), [GAP-QUOTE-05](current-to-future-state-gap-analysis.md#gap-quote-05) |

<a id="gate-interface-decisions"></a>**GATE-04 reviews by operation**

| Affected operation | Pending decision and approver | Gap evidence |
| --- | --- | --- |
| <a id="gate-interface-access"></a>Loader, channel mapping and chat access | Under [DEC-10](#dec-10), Security and Access Owner verifies [INT-14](target-integration-architecture.md#int-14) loader write authorization and identifier mapping, [INT-02](target-integration-architecture.md#int-02) new-message company/access and [INT-01](target-integration-architecture.md#int-01) trusted company mapping. The same owner reviews visibility for [INT-33](target-integration-architecture.md#int-33) backlink retirement and authorizes any retained [INT-35](target-integration-architecture.md#int-35) origin read, participant read/add, session count or navigation separately. Marketing Operations Manager retains [DEC-12](#dec-12) channel decisions; these chat reviews do not hold inbound chat intake. | [GAP-LEAD-005](current-to-future-state-gap-analysis.md#gap-lead-005), [GAP-LEAD-006](current-to-future-state-gap-analysis.md#gap-lead-006), [GAP-LEAD-008](current-to-future-state-gap-analysis.md#gap-lead-008), [GAP-ACT-16](current-to-future-state-gap-analysis.md#gap-act-16), [GAP-VIS-032](current-to-future-state-gap-analysis.md#gap-vis-032), [GAP-VIS-033](current-to-future-state-gap-analysis.md#gap-vis-033), [GAP-VIS-034](current-to-future-state-gap-analysis.md#gap-vis-034), [GAP-VIS-035](current-to-future-state-gap-analysis.md#gap-vis-035) |
| <a id="gate-inbox-defaults"></a>[INT-02](target-integration-architecture.md#int-02) new-message defaults | Sales Operations Manager settles the assignment and queue defaults under [DEC-07](#dec-07), Security and Access Owner approves company/access under [DEC-10](#dec-10), and Integration Owner settles the inbox contract. The assignment dependency does not apply to replies. | [GAP-LEAD-006](current-to-future-state-gap-analysis.md#gap-lead-006) |
| <a id="gate-reference-collection"></a>[INT-26](target-integration-architecture.md#int-26) reference collection | Security and Access Owner approves scope and verifies effective grants under [DEC-14](#dec-14); Integration Owner owns complete reads, mapping and reconciliation under [DEC-15](#dec-15). | [GAP-PLAT-08](current-to-future-state-gap-analysis.md#gap-plat-08) |
| <a id="gate-file-upload"></a>[INT-13](target-integration-architecture.md#int-13) upload only | Sales Operations Manager confirms file policy, eligible clients and enforceability with [INP-04](#inp-04); Security and Access Owner approves company/file access with [INP-06](#inp-06). Retiring the device shortcut does not block. | [GAP-LEAD-128](current-to-future-state-gap-analysis.md#gap-lead-128), [GAP-LEAD-088](current-to-future-state-gap-analysis.md#gap-lead-088) |
| <a id="gate-partner-policy"></a>[INT-10](target-integration-architecture.md#int-10) forecast date, interest and submission if retained | Sales Operations Manager settles these policies under [DEC-03](#dec-03), separately from channel adoption under [DEC-11](#dec-11); Security and Access Owner approves access under [DEC-10](#dec-10). | [GAP-STAGE-08](current-to-future-state-gap-analysis.md#gap-stage-08), [GAP-CONV-07](current-to-future-state-gap-analysis.md#gap-conv-07), [GAP-CONV-09](current-to-future-state-gap-analysis.md#gap-conv-09) |
| <a id="gate-contact-reuse"></a>[INT-03](target-integration-architecture.md#int-03) existing-contact reuse | Customer Data Steward settles matching and reuse under [DEC-05](#dec-05)/[DEC-09](#dec-09); Security and Access Owner approves the contact-read scope under [DEC-10](#dec-10). This does not hold mailbox search, new Contact creation, or Lead/file intake. | [GAP-CUST-67](current-to-future-state-gap-analysis.md#gap-cust-67) |
| <a id="gate-enrichment-scheduling"></a>[INT-09](target-integration-architecture.md#int-09) automatic scheduling only if selected | Customer Data Steward settles contact policy under [DEC-05](#dec-05) and the provider choice; Sales Operations Manager decides automatic scheduling with the steward. Security and Access Owner reviews provider data/access. | [GAP-LEAD-105](current-to-future-state-gap-analysis.md#gap-lead-105) |
| <a id="gate-sms-exception"></a>[INT-27](target-integration-architecture.md#int-27) CRM-derived visitor SMS target only if reconsidered | Retirement stays proposed. If the exception is considered, Marketing Operations Manager approves that channel choice under [DEC-12](#dec-12); Sales Operations Manager settles the recipient policy. Standard CRM follow-up and Website-only SMS are unaffected. | [GAP-ACT-10](current-to-future-state-gap-analysis.md#gap-act-10) |

### Input routing

Every numbered catalog request below maps to exactly one `INP` item. The `L` values refer to `docs/current-state/business-rules-catalog.md::Deployment evidence to request::L1017-L1043`. The [gap CSV](current-to-future-state-gap-analysis.csv) records rule-level evidence requests and suppliers. Suppliers provide evidence; approvers decide the affected work. The rows below name the principal affected work and approvers; the [pending contract decisions](target-integration-architecture.md#pending-contract-decisions) specify the evidence each interface operation needs. For catalog rules, `decision_owner` names the catalog owner; `dependency_or_risk` names any different approver. For example, the Marketing Operations Manager approves [DEC-12](#dec-12), while the Sales Operations Manager owns the mailing-count rules ([CRM-BR-129](current-state/business-rules-catalog.md#crm-br-129), [CRM-BR-719](current-state/business-rules-catalog.md#crm-br-719), [CRM-BR-720](current-state/business-rules-catalog.md#crm-br-720)).

| Input | Catalog lines | Affected work and approval routing |
| --- | --- | --- |
| [INP-01](#inp-01) | Target-only | Enterprise Architect confirms org, edition, allocations and user counts for [DEC-01](#dec-01) and [DEC-02](#dec-02). Integration Owner uses the allocations to size direct calls and collections ([DEC-06](#dec-06), [DEC-15](#dec-15)). Einstein ([DEC-08](#dec-08)), Experience Cloud partner licences ([DEC-11](#dec-11)), [mailbox integration](https://help.salesforce.com/s/articleView?id=000388711&language=en_US&type=1), [activity capture](https://help.salesforce.com/s/articleView?id=sf.eac_email_activity.htm&language=en_US&type=5) and the [Salesforce chat](https://help.salesforce.com/s/articleView?id=service.messaging_editions.htm&language=en_US&type=5) alternative depend on unconfirmed entitlements. Sales Operations Manager decides scoring, partner site, [INT-03](target-integration-architecture.md#int-03) search and Lead/files, and [INT-04](target-integration-architecture.md#int-04) email capture. Customer Data Steward decides INT-03 Contact matching and creation; Security and Access Owner decides calendar privacy; Marketing Operations Manager decides the chat alternative ([DEC-12](#dec-12)). |
| [INP-02](#inp-02) | Target-only | CRM System Administrator supplies separate counts and growth for leads, opportunities, contacts, activities and files, plus daily submissions and orders. Enterprise Architect decides edition/capacity ([DEC-02](#dec-02)); Integration Owner sizes direct calls and collections ([DEC-06](#dec-06), [DEC-15](#dec-15)); Marketing Operations Manager uses volume for [INT-01](target-integration-architecture.md#int-01) website intake and [INT-21](target-integration-architecture.md#int-21) visit collection, not the mailings leg ([GAP-CUST-51](current-to-future-state-gap-analysis.md#gap-cust-51)). |
| [INP-03](#inp-03) | L1017, L1020 | CRM System Administrator supplies evidence of installed add-ons, states and bridges (including custom and licensed add-ons); deployed automation definitions, filters, bindings, operators and schedules; custom server actions and targets; recycle rules; and import mappings and practices, including backfills. Security and Access Owner decides the affected [HLD-13](high-level-design.md#hld-13) CRM automation under [GATE-02](#gate-crm-automation); Integration Owner decides [INT-24](target-integration-architecture.md#int-24) and [INT-31](target-integration-architecture.md#int-31) separately. Marketing Operations Manager uses source and field availability for [INT-05](target-integration-architecture.md#int-05) chat, [INT-06](target-integration-architecture.md#int-06) event registrations, [INT-07](target-integration-architecture.md#int-07) survey responses and [INT-21](target-integration-architecture.md#int-21) mailings under [DEC-12](#dec-12). Sales Operations Manager for [INT-14](target-integration-architecture.md#int-14); Enterprise Architect for [product/extension review](current-to-future-state-gap-analysis.md#gap-plat-11); Customer Data Steward for [INT-34](target-integration-architecture.md#int-34). |
| [INP-04](#inp-04) | L1018, L1019, L1021, L1025, L1029, L1033, L1035, L1036, L1041 | Include field defaults, tracking and notice flags, and job checkpoint settings. For assignment, scoring, enrichment and generation jobs, request the actual executing user, active flag, interval and next run. Also request the live campaign reporting setting and mailing queue job active flag, interval and next run. Sales Operations Manager for entry defaults, assignment, scoring, activities, reporting and digests ([DEC-03](#dec-03), [DEC-07](#dec-07), [DEC-08](#dec-08), [HLD-11](high-level-design.md#hld-11), [HLD-12](high-level-design.md#hld-12), [INT-29](target-integration-architecture.md#int-29)), the [INT-13 upload-only hold](#gate-file-upload) ([GAP-LEAD-128](current-to-future-state-gap-analysis.md#gap-lead-128)) and configured reveal-notice recipients ([INT-36](target-integration-architecture.md#int-36)); Marketing Operations Manager for [INT-22](target-integration-architecture.md#int-22). |
| [INP-05](#inp-05) | L1022, L1023, L1034, L1039, L1040 | Include loss reasons, team routing, stage history, closed-deal history and scoring frequency, conversion practice, partner grades and declines, configured partnership product-to-grade mappings and confirmed partnership order history. Sales Operations Manager for [DEC-03](#dec-03), [DEC-07](#dec-07), [DEC-08](#dec-08), [DEC-11](#dec-11); Integration Owner for [INT-26](target-integration-architecture.md#int-26) team/seller mappings under [DEC-15](#dec-15). |
| [INP-06](#inp-06) | L1024, L1043 | Security and Access Owner supplies grants (including user, file and chat access), active-company context and currencies. The same role approves [DEC-10](#dec-10)/[DEC-14](#dec-14) access, the [INT-26 scope and grants](#gate-reference-collection), [INT-04](target-integration-architecture.md#int-04) calendar rights with [INP-11](#inp-11) privacy, and [INT-35](target-integration-architecture.md#int-35) access. Integration Owner uses company/currency evidence for INT-26 mappings. Sales Operations Manager uses it for [HLD-07](high-level-design.md#hld-07)/[DEC-03](#dec-03) attach-to-existing conversion validation and [HLD-12](high-level-design.md#hld-12) multicurrency and Amount reporting design; Sales Order Process Owner retains [DEC-13](#dec-13) confirmation-to-Amount policy. Enterprise Architect for org boundary; Marketing Operations Manager for [INT-22](target-integration-architecture.md#int-22) and [INT-33](target-integration-architecture.md#int-33) disposition; Customer Data Steward for [INT-34](target-integration-architecture.md#int-34). |
| [INP-07](#inp-07) | L1026, L1027 | Customer Data Steward for identity, duplication and matching ([DEC-05](#dec-05), [DEC-09](#dec-09), [INT-15](target-integration-architecture.md#int-15)), [INT-03 existing-contact reuse](#gate-contact-reuse) and [INT-34](target-integration-architecture.md#int-34) Contacts stewardship. Security and Access Owner supplies contact permission evidence under [INP-06](#inp-06). |
| [INP-08](#inp-08) | L1028, L1042 | Marketing Operations Manager supplies channel use and attribution and owns [DEC-12](#dec-12) eligibility and field choices for [INT-05](target-integration-architecture.md#int-05) chatbot intake, [INT-06](target-integration-architecture.md#int-06) event rules, [INT-07](target-integration-architecture.md#int-07) survey flags and [INT-21](target-integration-architecture.md#int-21) visits and mailings as separate legs. For attendee refresh after an event order’s customer changes ([GAP-CUST-16](current-to-future-state-gap-analysis.md#gap-cust-16)), Marketing supplies the practice in consultation with the Sales Order Process Owner and Customer Data Steward. Integration Owner owns collection and attribution mappings, including [INT-26](target-integration-architecture.md#int-26) attribution references under [DEC-15](#dec-15). Marketing supplies actual [INT-28](target-integration-architecture.md#int-28) Recall and visitor SMS use; CRM System Administrator supplies website SMS installation and settings evidence. Sales Operations Manager for [INT-27](target-integration-architecture.md#int-27); Security and Access Owner for chat visibility ([INT-35](target-integration-architecture.md#int-35)). |
| [INP-09](#inp-09) | L1030, L1032, L1037, L1038 | Include sender policies, mail delivery, supplier limits and Odoo network reachability. Integration Owner uses them for direct calls and collection bounds ([DEC-06](#dec-06), [DEC-15](#dec-15)), [INT-02](target-integration-architecture.md#int-02) inbox, [INT-28](target-integration-architecture.md#int-28) Recall reply correlation and [INT-31](target-integration-architecture.md#int-31) delivery/recovery. Sales Operations Manager decides [INT-10](target-integration-architecture.md#int-10) partner forwarding using delivery evidence; Security and Access Owner reviews disclosure. Marketing Operations Manager for [INT-08](target-integration-architecture.md#int-08)/[INT-30](target-integration-architecture.md#int-30); Customer Data Steward for [INT-09](target-integration-architecture.md#int-09); Sales Operations Manager for [INT-11](target-integration-architecture.md#int-11)/[INT-25](target-integration-architecture.md#int-25) and credit history for [INT-36](target-integration-architecture.md#int-36). |
| [INP-10](#inp-10) | L1031 | Sales Order Process Owner for [DEC-04](#dec-04) and [HLD-10](high-level-design.md#hld-10), including event-product handling. |
| [INP-11](#inp-11) | Target-only | Security and Access Owner supplies audit requirements ([ARC-05](#arc-05)) and decides audit coverage, history choice, readership and retention ([GAP-PLAT-06](current-to-future-state-gap-analysis.md#gap-plat-06)). If required fields or retention exceed standard history, Enterprise Architect verifies Field Audit Trail entitlement and limits and decides licence/edition implications ([DEC-02](#dec-02)); entitlement and audit choice remain pending. Independently, Security and Access Owner approves privacy for each [DEC-12](#dec-12) channel operation: retained data, permitted keys, access and retention for [INT-05](target-integration-architecture.md#int-05) chat, [INT-06](target-integration-architecture.md#int-06) events, [INT-07](target-integration-architecture.md#int-07) surveys and the distinct [INT-21](target-integration-architecture.md#int-21) visit and mailing legs. The same owner decides [INT-04](target-integration-architecture.md#int-04) calendar exclusion/masking and retention ([GAP-VIS-146](current-to-future-state-gap-analysis.md#gap-vis-146)), and the retention/legal-hold policy for [permanent CRM purge](current-to-future-state-gap-analysis.md#gap-vis-167) only if purge is selected. Marketing Operations Manager retains channel adoption. |
| [INP-12](#inp-12) | Target-only | Sales Operations Manager for [DEC-08](#dec-08) scoring and [HLD-12](high-level-design.md#hld-12), including [recurring-value and reporting decisions](#gate-crm-reporting) that do not depend on scoring; Sales Order Process Owner for [DEC-13](#dec-13) amount policy. |

**Unverified expectations and open choices.** One-org isolation, channel use and product entitlement are assumptions to resolve, not observations ([INP-06](#inp-06), [INP-08](#inp-08), [INP-01](#inp-01)). Capacity, scoring history and audit needs have no customer evidence ([INP-02](#inp-02), [INP-05](#inp-05), [INP-11](#inp-11)). No middleware or product is selected. All listed decisions and affected gates remain open. Use the [gap analysis](current-to-future-state-gap-analysis.md), its [companion CSV](current-to-future-state-gap-analysis.csv) and the [catalog CSV](current-state/business-rules-catalog.csv) for the rule-to-design trail.
