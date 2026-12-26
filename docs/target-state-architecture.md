# Salesforce Lightning target-state architecture

## Executive summary

This design covers lead capture through quotation handoff. Salesforce would own CRM and customer identity; Odoo would keep quoting, orders, billing data, projects and source channels. Org setup depends on company isolation and edition; the quotation path depends on ownership, access and a recoverable interface. The catalog records shipped Odoo behavior, not customer deployment, volumes or entitlements. The request establishes scope and constraints only; no target choice is approved.

## Existing architecture

**Recorded.** In Odoo 20.0, lead and opportunity share `crm.lead`; CRM and Sales reference the same `res.partner`. Sales extends CRM in-process, links orders by foreign key and can update expected revenue in the confirmation transaction ([CRM-BR-003](current-state/business-rules-catalog.md#crm-br-003), [CRM-BR-116](current-state/business-rules-catalog.md#crm-br-116)). Team aliases route mail; see [legacy channel boundaries](#legacy-channel-boundaries). Assignment ships inactive on a configurable daily schedule ([CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049)). External calls can use JSON-2; configured outgoing webhooks run after commit.

**Access.** Operation grants cover own/unassigned or all CRM records, intersected with enabled companies; company-less records pass the company test, not the grant test ([CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099)). Orders use separate seller grants and have no blank-company exception. CRM grants sellers general contact create/edit; Sale grants sellers read and managers create/edit. Independent own-contact and Contact Creation grants still apply.

**Unverified.** Which bridges, jobs, external calls and local grants are deployed remains open; see [INP-03](#inp-03), [INP-04](#inp-04), [INP-06](#inp-06) and [INP-09](#inp-09).

## Target architecture

<a id="arc-01"></a>**ARC-01 — Org boundary.** One production org is proposed, conditional on [DEC-10](#dec-10). [High-level design](high-level-design.md) owns workflow and objects; the [integration architecture](target-integration-architecture.md) owns contracts.

<a id="arc-02"></a>**ARC-02 — Retained capabilities.** Odoo would keep Sales, Projects, Website, Live Chat, Events, Surveys, and Email and SMS Marketing. Mail and calendar stay on their platform. Removing `crm` would remove 23 non-test dependent add-ons where installed (28 dependents less five test-only). The losses are:

- Website, chat, event, survey, mailbox and SMS CRM bridges; partner grades, portal and public partner/customer directories.
- Opportunity links and quote prefills on orders; CRM counts, totals and confirmation-driven revenue updates. Orders keep their own totals.
- Project links, defaults and automatic reinvoiced-order fill, not the Sale Project field itself.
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
    Callers[Outside callers and signed links]
    Targets[Outside webhook targets]
    RuleCreators[Reveal rule creators]
    subgraph SFORG[Proposed Salesforce org]
        CRM[CRM workspace<br/>Lead and opportunity records<br/>Activities]
        Intake[CRM channel records<br/>Intake, attribution<br/>and chat access]
        Feedback[CRM channel feedback]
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
    Enrich -.->|INT-23| SMSP
    Callers -.->|INT-24, INT-25| CRM
    CRM -.->|INT-31| Targets
    Sales -.->|INT-12| Deals
    Feedback -.->|INT-22, INT-28| Mkt
    Feedback -.->|INT-22, INT-27, INT-32| Web
    Feedback -.->|INT-22, INT-33| Chat
    Feedback -.->|INT-22| Events
    Feedback -.->|INT-29| Digest
    Accounts -.->|INT-34| CustO
    Intake <-.->|INT-35| Chat
    Web -.->|INT-36| RuleCreators
```

*Salesforce would own CRM; Odoo would keep transaction and channel operations. Solid lines show proposed connections; dotted lines mark conditional exchanges or proposed retirements. Arrows show where data moves; the [integration register](target-integration-architecture.md#interface-register) identifies who starts each exchange.*

<a id="arc-03"></a>**ARC-03 — Data authority.** Copies do not become masters.

| Domain | Proposed authority | Copy or reference | Settled by |
| --- | --- | --- | --- |
| Leads and opportunities, including expected amounts (`Amount` on opportunities) | Salesforce | Salesforce opportunity ID on Odoo orders and projects | [DEC-03](#dec-03) |
| Customer/contact identity and sales relationship | Salesforce | Odoo copy via [INT-15](target-integration-architecture.md#int-15) replaces the shared record | [DEC-05](#dec-05) |
| Customer tax, payment, pricing and accounting | Odoo | Not copied | [DEC-05](#dec-05) |
| Quotations, orders and lines | Odoo Sales | Salesforce read-only summaries ([INT-18](target-integration-architecture.md#int-18)) and immutable confirmation application log ([INT-17](target-integration-architecture.md#int-17)) | [DEC-04](#dec-04) |
| Products, prices and projects | Odoo | Not copied | [DEC-04](#dec-04) |
| CRM users, roles, teams and queues | Salesforce | Mapped to Odoo sellers and teams via [INT-26](target-integration-architecture.md#int-26) | [DEC-10](#dec-10), [DEC-15](#dec-15) |
| Companies and currencies | Odoo | Mapped Salesforce references via [INT-26](target-integration-architecture.md#int-26) | [DEC-15](#dec-15) |
| Exchange rates | Odoo | Not copied. Odoo converts order totals before sending; Salesforce uses its own rates only if multiple currencies are enabled | [DEC-15](#dec-15) |
| Order tags, campaigns, mediums and sources | Odoo | Mapped Salesforce references via [INT-26](target-integration-architecture.md#int-26) | [DEC-15](#dec-15) |
| CRM activities, messages and meetings | Salesforce | Mailboxes and calendars stay on their own platform | [INT-03](target-integration-architecture.md#int-03), [INT-04](target-integration-architecture.md#int-04) |
| Website visits, chats, registrations, survey answers and mailings | Odoo | Resulting Salesforce lead, source key and scoped channel data | [DEC-12](#dec-12) |
| Partner grade and assignment | Pending | Pending | [DEC-11](#dec-11) |

Mapped Salesforce reference values would be read-only, with administrator-maintained one-to-one mappings. Daily [INT-26](target-integration-architecture.md#int-26) would scan all active and inactive values. Only complete scans verifying scope and grants could disable future use on Odoo-confirmed archival or deletion. Absence alone is inconclusive; unsafe scans leave mappings unchanged.

Odoo clears CRM links to deleted campaigns, mediums or sources ([CRM-BR-730](current-state/business-rules-catalog.md#crm-br-730)). Existing Salesforce records would retain historical names; the Sales Operations Manager reviews [GAP-ACT-81](current-to-future-state-gap-analysis.md#gap-act-81).

## Patterns carried forward or changed

<a id="arc-04"></a>**ARC-04 — Pattern changes.** In-process updates may become asynchronous, with observable delay and recovery.

| Pattern | Recorded Odoo form | Proposed treatment |
| --- | --- | --- |
| Lead/opportunity | One model, two types | Separate objects; irreversible conversion |
| Sales extension | Shared model | Direct JSON-2 contracts; no dependency on deprecated RPC routes |
| Transaction | CRM and Sales can commit together | Separate commits; replay and reconciliation |
| Customer | Shared contact | Identity master and synchronized copy |
| Access | Grants plus company restriction | Private sharing plus company isolation proof |
| Jobs | Odoo assignment and collection schedules | Retain scheduling where needed; separate routing and collection |
| Aliases | Routed team inbox | Retain email intake behind a new contract |
| Webhooks | Optional post-commit sends | Retire unless needed; require authenticated replacement |

## Requirements that drive the design

<a id="arc-05"></a>**ARC-05 — Capacity, access and audit.** Enterprise [inbound API](https://developer.salesforce.com/docs/platform/salesforce-app-limits-cheatsheet/guide/salesforce-app-limits-platform-api.html) allows 100,000 requests per rolling 24 hours plus allowances by licence type (1,000 per Salesforce or Salesforce Platform licence) and purchased API capacity. [Data storage](https://help.salesforce.com/s/articleView?id=limits.htm&language=en_US&type=5) starts at 10 GB plus 20 MB/user. Outbound [Apex callout limits](https://developer.salesforce.com/docs/platform/apex-dev/references/apex-dev/v68.0/apex-gov-limits.html) are separate: 100 callouts and 120 seconds total per transaction. Check actual allocations and growth ([INP-01](#inp-01), [INP-02](#inp-02)). Lead/opportunity sharing rules require Enterprise or higher. [Standard field history](https://help.salesforce.com/s/articleView?id=000384812&language=en_US&type=1) tracks 20 fields per object for 18 months in the UI and 24 via API; confirm audit needs under [INP-11](#inp-11).

## Key decisions

Every position below is **Proposed**. Evaluate standard, then declarative options before custom work, products or retention. The Enterprise Architect is a new proposed role; the Integration Owner also gains proposed approval duties. [Gap owners](current-to-future-state-gap-analysis.md) remain distinct.

| Decision | Proposed position | Alternatives and trade-off | Approver | Blocks |
| --- | --- | --- | --- | --- |
| <a id="dec-01"></a>DEC-01 | One production org for all selling companies, subject to [DEC-10](#dec-10) | One org per company, with separate setup and reporting | Enterprise Architect | Org setup |
| <a id="dec-02"></a>DEC-02 | Enterprise minimum for sharing | Professional simplifies access; Unlimited adds features | Enterprise Architect | Org setup |
| <a id="dec-03"></a>DEC-03 | Separate Lead/Opportunity, business accounts, one-way conversion | Opportunities only lose intake separation; legacy-shaped custom object adds upkeep. Enabling Person Accounts cannot be undone for the org | Sales Operations Manager | Lead/opportunity/conversion build |
| <a id="dec-04"></a>DEC-04 | Odoo quotes/orders; Salesforce requests and shows status | Salesforce Quotes or Agentforce Revenue Management also move products/prices | Sales Order Process Owner | Quotation path |
| <a id="dec-05"></a>DEC-05 | Salesforce identity; Odoo billing/commercial fields | Odoo master moves stewardship; master-data product adds a system | Customer Data Steward | Quotation path; [INT-34](target-integration-architecture.md#int-34) |
| <a id="dec-06"></a>DEC-06 | Salesforce initiates direct JSON-2; Odoo extension stores keys, replays results and captures confirmations/order changes | Generic methods risk duplicates/missed changes; middleware adds operations | Integration Owner | All [FAM-01](target-integration-architecture.md#fam-01)/[FAM-02](target-integration-architecture.md#fam-02) |
| <a id="dec-07"></a>DEC-07 | Lead rule, queues and round robin; no weighting, merge or conversion | Custom routing/product preserves behavior at higher cost | Sales Operations Manager | Assignment |
| <a id="dec-08"></a>DEC-08 | Stage probability with override; Einstein separately if licensed | Stage-only loses scoring guidance; legacy model costs upkeep | Sales Operations Manager | Scoring |
| <a id="dec-09"></a>DEC-09 | Lead/contact duplicate rules. Retire opportunity merge; close and link duplicate opportunities manually | Custom merge/product adds cost and survivor risk | Customer Data Steward | Merge |
| <a id="dec-10"></a>DEC-10 | Private defaults; company-scoped roles and teams, subject to proof | Multi-org duplicates administration; open company access broadens visibility; territories add another grant path | Security and Access Owner | Org/access |
| <a id="dec-11"></a>DEC-11 | Salesforce partner site if [used](#inp-05); [partner licences required](#inp-01) | Odoo portal needs integration; retirement loses partner self-service | Sales Operations Manager | [INT-10](target-integration-architecture.md#int-10), [INT-11](target-integration-architecture.md#int-11), [INT-12](target-integration-architecture.md#int-12) |
| <a id="dec-12"></a>DEC-12 | Keep Odoo channels; collect results and report mailing lead counts in Salesforce | Move to Salesforce products ([chat entitlement](#inp-01)); return counts via additional interfaces | Marketing Operations Manager | [Channel interface choices](#channel-decisions) |
| <a id="dec-13"></a>DEC-13 | `Amount` holds legacy expected revenue; apply each confirmation snapshot once | Current-state polling misses changes; no update leaves manual amounts | Sales Order Process Owner | [INT-17](target-integration-architecture.md#int-17) |
| <a id="dec-14"></a>DEC-14 | Dedicated Odoo service users; check acting user and seller; summaries limited to approved roles | Per-user Odoo credentials add upkeep; summaries for all opportunity readers expose order data | Security and Access Owner | [INT-15–20](#quotation-interfaces) |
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
| <a id="inp-08"></a>INP-08 | Channels, attribution, Lead Recall, website SMS | Marketing Operations Manager |
| <a id="inp-09"></a>INP-09 | Aliases, provider responses/credits, link callers, geocoding, network/limits | Integration Owner |
| <a id="inp-10"></a>INP-10 | Won/Lost quoting, who quotes, event products | Sales Order Process Owner |
| <a id="inp-11"></a>INP-11 | Audit fields, retention, privacy | Security and Access Owner |
| <a id="inp-12"></a>INP-12 | Expected amount, recurring revenue and report definitions | Sales Operations Manager |

An open decision or `Blocks implementation:` gap holds only the work named. `Does not block:` holds nothing.

| Gate | Scope and blocking decisions |
| --- | --- |
| <a id="gate-01"></a>GATE-01 | Org/access: [DEC-01](#dec-01), [DEC-02](#dec-02), [DEC-10](#dec-10). |
| <a id="gate-02"></a>GATE-02 | CRM core: [DEC-03](#dec-03) holds the lead, opportunity and conversion build. [DEC-07](#dec-07) holds only assignment; [DEC-08](#dec-08) only scoring; [DEC-09](#dec-09) only merge. |
| <a id="gate-03"></a>GATE-03 | [INT-15–20](#quotation-interfaces): [DEC-04](#dec-04), [DEC-05](#dec-05), [DEC-06](#dec-06), [DEC-14](#dec-14), [DEC-15](#dec-15) apply throughout; [DEC-13](#dec-13) only [INT-17](target-integration-architecture.md#int-17); [DEC-16](#dec-16) only [INT-19](target-integration-architecture.md#int-19)/[INT-20](target-integration-architecture.md#int-20) and [INT-16](target-integration-architecture.md#int-16) project steps. |
| <a id="gate-04"></a>GATE-04 | Other interfaces individually, including [INT-26](target-integration-architecture.md#int-26), [INT-32](target-integration-architecture.md#int-32), [INT-33](target-integration-architecture.md#int-33), [INT-34](target-integration-architecture.md#int-34), [INT-35](target-integration-architecture.md#int-35) and [INT-36](target-integration-architecture.md#int-36), only for named decisions and [gap blockers](current-to-future-state-gap-analysis.md). |

## Evidence appendix


### Evidence and figure derivation

**Recorded behavior.** The [catalog](current-state/business-rules-catalog.md) and [rule inventory](current-state/business-rules-catalog.csv) describe Odoo 20.0 at `ee8c13eaa57177845e36b2aee2d8717d013310dd`. All 730 decisions are Pending review. [CRM-BR-108](current-state/business-rules-catalog.md#crm-br-108) remains Unverified, owned by the Security and Access Owner; [GAP-VIS-010](current-to-future-state-gap-analysis.md#gap-vis-010) holds only the affected configured automation. The repository `blitzy/documentation/Project Guide - cb0b789d-33c2-482b-aa88-c6a3760c9c62.md` (§§1.4 and 8) is review context, not approval.

| Claim | Pinned source and interpretation |
| --- | --- |
| Version and model | `odoo/release.py::version_info::L15-L17`; `addons/crm/models/crm_lead.py::CrmLead.type::L126-L128` defines the two types. `addons/crm/models/crm_lead.py::CrmLead.partner_id::L167-L169` and `addons/sale/models/sale_order.py::SaleOrder.partner_id::L76-L79` name `res.partner`; Sales requires it. |
| CRM and Sales share the process and database | `addons/sale_crm/models/crm_lead.py::CrmLead::L8-L13` extends CRM; `addons/sale_crm/models/sale_order.py::SaleOrder.opportunity_id::L10-L12` links orders; `addons/sale_crm/models/sale_order.py::SaleOrder.action_confirm::L14-L18` calls the CRM revenue hook in confirmation. |
| Access differs across CRM and orders | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L2-L5` shows grants and restriction; `addons/sale/security/ir.access.csv::sale_order_comp_rule::L32-L35` is separately scoped. `addons/crm/security/ir.access.csv::res_partner_rule_edit_all::L8-L10` adds general contact creation and editing for sales users; `addons/sale/security/ir.access.csv::res_partner_rule_edit_all::L19-L21` grants read to ordinary sellers and create/edit to sales managers. These are module grants, not effective permissions: `odoo/addons/base/security/ir.access.csv::res_partner_rule_write_self::L54-L59` independently lets internal users edit their own contact and Contact Creation users create and edit contacts, subject to contact rules. `odoo/addons/base/security/base_groups.xml::group_partner_manager::L73-L78` defines the Contact Creation group. |
| Mail and assignment | `addons/crm/models/crm_team.py::CrmTeam._alias_get_creation_values::L171-L181` sets team/type defaults; `addons/mail/models/mail_thread.py::MailThread._message_route_process::L1412-L1425` distinguishes updates from new threads. [CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049) records the inactive daily job; `addons/crm/data/ir_cron_data.xml::ir_cron_crm_lead_assign::L3-L12` and `addons/crm/models/res_config_settings.py::ResConfigSettings.set_values::L148-L163` show its configurable schedule. Under [CRM-BR-279](current-state/business-rules-catalog.md#crm-br-279), rotation to an eligible member requests conversion (`addons/crm/models/crm_team.py::CrmTeam._assign_and_convert_leads._assign_lead::L676-L679`). Archived or Won records reached by rotation are assigned without conversion (`addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842`). See [HLD-04](high-level-design.md#hld-04). |
| CRM-dependent capabilities | The [catalog coverage](current-state/business-rules-catalog.md#coverage), `docs/current-state/business-rules-catalog.md::Coverage::L1131-L1158`, establishes the manifest closure; 28 rows minus five test-only rows gives 23 potentially affected non-test add-ons, not an installation count. `addons/partnership/models/sale_order.py::SaleOrder._add_partnership::L32-L36` writes the grade. [CRM-BR-129](current-state/business-rules-catalog.md#crm-br-129), [CRM-BR-720](current-state/business-rules-catalog.md#crm-br-720), [CRM-BR-218](current-state/business-rules-catalog.md#crm-br-218) and [CRM-BR-220](current-state/business-rules-catalog.md#crm-br-220) cover counts, A/B choice, digests and goals. |
| Order totals versus CRM summaries | `addons/sale_crm/models/crm_lead.py::CrmLead._compute_sale_data::L15-L27` calculates CRM indicators; `addons/sale_crm/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L77-L96` sets defaults; `addons/sale/models/sale_order.py::SaleOrder._compute_amounts::L725-L741` computes independent totals. |
| Project effects | `addons/crm_sale_project/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L103-L109` provides the default; `addons/crm_sale_project/models/sale_order.py::SaleOrder.create::L7-L17` fills eligible projects. `addons/sale_project/models/project_project.py::ProjectProject.reinvoiced_sale_order_id::L47-L49` defines the retained field. |
| Calendar independence | `addons/google_calendar/__manifest__.py::depends::L6-L6` and `addons/microsoft_calendar/__manifest__.py::depends::L6-L6` list Calendar and the respective account connector, not CRM. See [GAP-PLAT-01](current-to-future-state-gap-analysis.md#gap-plat-01) for the separate CRM decision. |
| External boundary | `addons/rpc/controllers/json2.py::WebJson2Controller.web_json_2_rpc::L48-L57` defines the authenticated JSON-2 route. `odoo/http/retrying.py::retrying::L110-L113` shows the request commit. `addons/rpc/controllers/__init__.py::RPC_DEPRECATION_NOTICE::L6-L11` schedules the old RPC endpoints for Odoo 22 removal. `odoo/addons/base/models/ir_actions.py::IrActionsServer._run_action_webhook::L1084-L1100` schedules the optional send after commit. |

**Proposed design.** The context figure groups nodes by the authorities in [ARC-03](#arc-03); its edges use the [interface register](target-integration-architecture.md#interface-register), not an inventory of customer connections. Reports consume CRM data and access-scoped order summaries. [HLD-09](high-level-design.md#hld-09) and [HLD-10](high-level-design.md#hld-10) describe the access and quotation paths. Assessment links include [customer matching](current-to-future-state-gap-analysis.md#gap-quote-02), [quotation creation](current-to-future-state-gap-analysis.md#gap-quote-01), [confirmation amount](current-to-future-state-gap-analysis.md#gap-quote-05), [project default](current-to-future-state-gap-analysis.md#gap-quote-06) and [reinvoiced-order fill](current-to-future-state-gap-analysis.md#gap-quote-07).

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
| Company-less records | **Selling company** holds the Odoo company on leads and opportunities and is required on new records; standard Company holds the prospect’s company. The Security and Access Owner decides how to scope existing company-less records, which pass the legacy company test but still require an access grant ([CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099)). |
| Ownership | A validation rule refuses an owner whose selling company differs from the record’s. Prove the rule applies on ownership transfers, conversion and imports. |
| Roles, sharing rules, queues and teams | Private organization-wide defaults; one role branch and one set of queues per company. Flow rejects cross-company team membership. Prove inherited and explicit grants do not cross branches. |
| Manual sharing | No preventive control or platform switch was identified for these objects. Prove a control or obtain written acceptance of this path’s residual risk. |
| Accounts and contacts | Private by default; share only with companies that sell to the customer. Prove account access does not expose opportunities of other companies. |
| Senior users and administrators | Require the Security and Access Owner to approve a named list; verify that only listed senior users and administrators receive all-company access. |
| Partner users | If [DEC-11](#dec-11) retains the channel, prove users can see only records assigned to their partner account, not the buyer account. |
| Order summaries | The mapped seller owns each summary. Under [DEC-14](#dec-14), use independent private sharing limited to approved roles; opportunity access does not grant summary access. On writes and reassignments, prove the same ownership check rejects a mapped seller outside the summary’s selling company. |

### Channel decisions

For [DEC-12](#dec-12), see [INT-01](target-integration-architecture.md#int-01), [INT-05](target-integration-architecture.md#int-05), [INT-06](target-integration-architecture.md#int-06), [INT-07](target-integration-architecture.md#int-07), [INT-21](target-integration-architecture.md#int-21), [INT-22](target-integration-architecture.md#int-22) and [INT-28](target-integration-architecture.md#int-28). For mailing counts, the Marketing Operations Manager settles the interface; the Sales Operations Manager owns [GAP-ACT-11](current-to-future-state-gap-analysis.md#gap-act-11).

- [INT-32](target-integration-architecture.md#int-32) would retire the flow of CRM-derived visitor contact values back to Website ([CRM-BR-441](current-state/business-rules-catalog.md#crm-br-441), [GAP-CUST-47](current-to-future-state-gap-analysis.md#gap-cust-47)), independently of visit collection or the visitor composer.
- [INT-33](target-integration-architecture.md#int-33) would retire the automatic CRM creation backlink to Live Chat ([CRM-BR-655](current-state/business-rules-catalog.md#crm-br-655), [GAP-ACT-16](current-to-future-state-gap-analysis.md#gap-act-16)), independently of chat intake. [DEC-10](#dec-10) also applies to chat visibility.
- [INT-34](target-integration-architecture.md#int-34) proposes retiring CRM counts and drill-down from Odoo Contacts, including assigned-partner relationships ([CRM-BR-095](current-state/business-rules-catalog.md#crm-br-095), [CRM-BR-448](current-state/business-rules-catalog.md#crm-br-448), [CRM-BR-740](current-state/business-rules-catalog.md#crm-br-740)). The Customer Data Steward decides under [DEC-05](#dec-05). Authorized Salesforce users would view the customer there; no new Odoo count feed is proposed. See the [drill-down](current-to-future-state-gap-analysis.md#gap-cust-09), [partner counts](current-to-future-state-gap-analysis.md#gap-cust-52) and [contact counts](current-to-future-state-gap-analysis.md#gap-cust-70) assessments.
- [INT-35](target-integration-architecture.md#int-35) is pending under [DEC-10](#dec-10) and [DEC-12](#dec-12), separately from intake and the creation backlink. CRM initiates access; Live Chat holds the origin conversation, participants and visitor-linked sessions. The Security and Access Owner settles permission to open the origin, read or add participants, and count or open visitor sessions ([CRM-BR-491](current-state/business-rules-catalog.md#crm-br-491), [CRM-BR-492](current-state/business-rules-catalog.md#crm-br-492), [CRM-BR-495](current-state/business-rules-catalog.md#crm-br-495), [CRM-BR-496](current-state/business-rules-catalog.md#crm-br-496)), in consultation with the Marketing Operations Manager, who separately settles channel retention. See the [origin](current-to-future-state-gap-analysis.md#gap-vis-032), [participants](current-to-future-state-gap-analysis.md#gap-vis-033), [count](current-to-future-state-gap-analysis.md#gap-vis-034) and [navigation](current-to-future-state-gap-analysis.md#gap-vis-035) assessments.
- [INT-36](target-integration-architecture.md#int-36) would email reveal-rule creators when the reveal job reports insufficient credit ([CRM-BR-656](current-state/business-rules-catalog.md#crm-br-656)). The Sales Operations Manager settles the [notice decision](current-to-future-state-gap-analysis.md#gap-act-17) only if the Marketing Operations Manager keeps reveal through [INT-30](target-integration-architecture.md#int-30).

Under [GATE-04](#gate-04), any hold applies only to the interface it names.

#### Conditional products

No product is selected. Each choice is separate: retire the exchange, or consider a product if evidence confirms the business need.

| Interface | Candidate capability | Business need |
| --- | --- | --- |
| [INT-08](target-integration-architecture.md#int-08) | Prospect mining | Unconfirmed |
| [INT-09](target-integration-architecture.md#int-09) | Company enrichment | Unconfirmed |
| [INT-11](target-integration-architecture.md#int-11) | Address geocoding for partner routing | Unconfirmed |
| [INT-23](target-integration-architecture.md#int-23) | CRM SMS delivery and status | Unconfirmed |
| [INT-28](target-integration-architecture.md#int-28) | Lead Recall mailing | Unconfirmed |
| [INT-30](target-integration-architecture.md#int-30) | Website visitor reveal | Unconfirmed |

<a id="quotation-interfaces"></a>

### Quotation path interfaces

The quotation path covers [INT-15](target-integration-architecture.md#int-15), [INT-16](target-integration-architecture.md#int-16), [INT-17](target-integration-architecture.md#int-17), [INT-18](target-integration-architecture.md#int-18), [INT-19](target-integration-architecture.md#int-19) and [INT-20](target-integration-architecture.md#int-20).

### Input routing

Every numbered catalog request below maps to exactly one `INP` item. The `L` values refer to `docs/current-state/business-rules-catalog.md::Deployment evidence to request::L1017-L1043`. The [gap CSV](current-to-future-state-gap-analysis.csv) records rule-level evidence requests and suppliers. Suppliers provide evidence; approvers decide the affected work. For catalog rules, keep the catalog owner in `decision_owner` and name any different approver in `dependency_or_risk`. For example, the Marketing Operations Manager approves [DEC-12](#dec-12), while the Sales Operations Manager owns the mailing-count rules ([CRM-BR-129](current-state/business-rules-catalog.md#crm-br-129), [CRM-BR-719](current-state/business-rules-catalog.md#crm-br-719), [CRM-BR-720](current-state/business-rules-catalog.md#crm-br-720)).

| Input | Catalog lines | Affected work and approval routing |
| --- | --- | --- |
| [INP-01](#inp-01) | Target-only | Enterprise Architect confirms org, edition, allocations and user counts for [DEC-01](#dec-01) and [DEC-02](#dec-02). Entitlement is unconfirmed for Einstein ([DEC-08](#dec-08)) and the Experience Cloud licences required for partner users ([DEC-11](#dec-11)). [Mailbox integration](https://help.salesforce.com/s/articleView?id=000388711&language=en_US&type=1) ([INT-03](target-integration-architecture.md#int-03)), [activity capture](https://help.salesforce.com/s/articleView?id=sf.eac_email_activity.htm&language=en_US&type=5) ([INT-04](target-integration-architecture.md#int-04)), and the [Salesforce chat](https://help.salesforce.com/s/articleView?id=service.messaging_editions.htm&language=en_US&type=5) alternative ([DEC-12](#dec-12)) vary by edition and licence; their availability is unconfirmed. Sales Operations Manager decides scoring, partner site, mailbox and capture; Marketing Operations Manager decides the chat alternative; Security and Access Owner decides calendar privacy. |
| [INP-02](#inp-02) | Target-only | Request separate counts and growth for leads, opportunities, contacts, activities and files, plus daily submissions and orders. Enterprise Architect for edition/capacity ([DEC-02](#dec-02)); Integration Owner for direct interfaces ([DEC-06](#dec-06)); Marketing Operations Manager for website intake ([INT-01](target-integration-architecture.md#int-01)). |
| [INP-03](#inp-03) | L1017, L1020 | Request the installed add-on inventory and states, including custom and licensed add-ons and bridges; automation rules, bindings and operators; custom server actions and targets; recycle rules; and deployed import mappings and practices, including backfills. Sales Operations Manager for [INT-14](target-integration-architecture.md#int-14); Integration Owner for [INT-24](target-integration-architecture.md#int-24) and [INT-31](target-integration-architecture.md#int-31); Enterprise Architect for [product/extension review](current-to-future-state-gap-analysis.md#gap-plat-11); Customer Data Steward for [INT-34](target-integration-architecture.md#int-34). |
| [INP-04](#inp-04) | L1018, L1019, L1021, L1025, L1029, L1033, L1035, L1036, L1041 | Include field defaults, tracking and notice flags, and job checkpoint settings. For assignment, scoring, enrichment and generation jobs, request the actual executing user, active flag, interval and next run. Also request the live campaign reporting setting and mailing queue job active flag, interval and next run. Sales Operations Manager for assignment, scoring, activities, reporting, file sharing, digests ([DEC-07](#dec-07), [DEC-08](#dec-08), [HLD-11](high-level-design.md#hld-11), [HLD-12](high-level-design.md#hld-12), [INT-13](target-integration-architecture.md#int-13), [INT-29](target-integration-architecture.md#int-29)) and configured reveal-notice recipients ([INT-36](target-integration-architecture.md#int-36)); Marketing Operations Manager for [INT-22](target-integration-architecture.md#int-22). |
| [INP-05](#inp-05) | L1022, L1023, L1034, L1039, L1040 | Include loss reasons, team routing, stage history, closed-deal history and scoring frequency, conversion practice, partner grades and declines, configured partnership product-to-grade mappings and confirmed partnership order history. Sales Operations Manager for [DEC-03](#dec-03), [DEC-07](#dec-07), [DEC-08](#dec-08), [DEC-11](#dec-11); Integration Owner for mapped teams/sellers. |
| [INP-06](#inp-06) | L1024, L1043 | Include active-company context and user, attachment and chat grants. Security and Access Owner for [DEC-10](#dec-10)/[DEC-14](#dec-14) and [INT-35](target-integration-architecture.md#int-35); Enterprise Architect for org boundary; Marketing Operations Manager for [INT-22](target-integration-architecture.md#int-22) and [INT-33](target-integration-architecture.md#int-33) disposition; Customer Data Steward for [INT-34](target-integration-architecture.md#int-34). |
| [INP-07](#inp-07) | L1026, L1027 | Customer Data Steward for identity, duplication and matching ([DEC-05](#dec-05), [DEC-09](#dec-09), [INT-15](target-integration-architecture.md#int-15)); Security and Access Owner supplies contact permission evidence under [INP-06](#inp-06). |
| [INP-08](#inp-08) | L1028, L1042 | Include live visitor flows, chatbot scripts, event rules, survey flags and actual Lead Recall/SMS use; CRM System Administrator supplies installed website SMS and settings evidence. Marketing Operations Manager for [DEC-12](#dec-12); Sales Operations Manager for [INT-27](target-integration-architecture.md#int-27); Security and Access Owner for chat visibility ([INT-35](target-integration-architecture.md#int-35)). |
| [INP-09](#inp-09) | L1030, L1032, L1037, L1038 | Include sender policies, mail delivery, supplier limits and Odoo network reachability. Integration Owner for [DEC-06](#dec-06) and [INT-02](target-integration-architecture.md#int-02); Marketing Operations Manager for [INT-08](target-integration-architecture.md#int-08)/[INT-30](target-integration-architecture.md#int-30); Customer Data Steward for [INT-09](target-integration-architecture.md#int-09); Sales Operations Manager for [INT-11](target-integration-architecture.md#int-11)/[INT-25](target-integration-architecture.md#int-25) and credit history for [INT-36](target-integration-architecture.md#int-36). |
| [INP-10](#inp-10) | L1031 | Sales Order Process Owner for [DEC-04](#dec-04) and [HLD-10](high-level-design.md#hld-10), including event-product handling. |
| [INP-11](#inp-11) | Target-only | Security and Access Owner confirms fields, retention and privacy needs ([ARC-05](#arc-05)). If either field count or retention exceeds standard history, the Enterprise Architect confirms Field Audit Trail entitlement and applicable limits before a selection decision. Both entitlement and selection are pending; see [DEC-02](#dec-02) for edition implications. |
| [INP-12](#inp-12) | Target-only | Sales Operations Manager for [DEC-08](#dec-08) and [HLD-12](high-level-design.md#hld-12); Sales Order Process Owner for [DEC-13](#dec-13). |

**Unverified expectations and open choices.** One-org isolation, channel use and product entitlement are assumptions to resolve, not observations ([INP-06](#inp-06), [INP-08](#inp-08), [INP-01](#inp-01)). Capacity, scoring history and audit needs have no customer evidence ([INP-02](#inp-02), [INP-05](#inp-05), [INP-11](#inp-11)). No middleware or product is selected. All listed decisions and affected gates remain open. Use the [gap analysis](current-to-future-state-gap-analysis.md), its [companion CSV](current-to-future-state-gap-analysis.csv) and the [catalog CSV](current-state/business-rules-catalog.csv) for the rule-to-design trail.
