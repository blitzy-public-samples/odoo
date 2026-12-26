# Salesforce Lightning target-state architecture

## Executive summary

This design covers lead capture through quotation handoff. Salesforce would own CRM and customer identity; Odoo would keep quoting, orders, billing data, projects and source channels. Org setup depends on company isolation and edition; the quotation path depends on ownership, access and a recoverable interface. The catalog records shipped Odoo behavior, not customer deployment, volumes or entitlements. The request establishes scope and constraints only; no target choice is approved.

## Existing architecture

**Recorded.** In Odoo 20.0, lead and opportunity share `crm.lead`; CRM and Sales reference the same `res.partner`. Sales extends CRM in-process, links orders by foreign key and can update expected revenue in the confirmation transaction ([CRM-BR-003](current-state/business-rules-catalog.md#crm-br-003), [CRM-BR-116](current-state/business-rules-catalog.md#crm-br-116)). Team aliases route accepted mail; optional channel add-ons exchange records inside Odoo. Assignment ships inactive on a daily interval that settings can change ([CRM-BR-049](current-state/business-rules-catalog.md#crm-br-049)). Odoo supports JSON-2 externally; configured outgoing webhooks run after commit.

**Access.** Operation grants cover own/unassigned or all CRM records, intersected with enabled companies; company-less records pass the company test, not the grant test ([CRM-BR-099](current-state/business-rules-catalog.md#crm-br-099)). Orders use separate seller grants and have no blank-company exception. CRM gives Sales users contact create/update; Sales alone gives them read and reserves those writes for managers.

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
flowchart LR
    Users[Sales users and files]
    MailCal[Mail and calendar platform]
    Partners[Partner users]
    Providers[Prospect, company and address providers]
    SMSP[SMS provider]
    Callers[Outside callers and signed links]
    Targets[Outside webhook targets]
    subgraph SFORG[Proposed Salesforce org]
        CRM[CRM records and activities]
        Summary[Order summaries]
        Reports[Reports and forecasts]
    end
    subgraph ODOO[Retained Odoo systems, proposed]
        Web[Website]
        Chat[Live Chat]
        Events[Events and Surveys]
        Mkt[Email and SMS Marketing]
        Digest[Digests and goals]
        CustO[Customer copy and billing data]
        Sales[Sales: quotations, orders, products and prices]
        Proj[Projects]
        Ref[Reference values]
    end
    Users -->|INT-13, INT-14| CRM
    MailCal -->|INT-02| CRM
    MailCal <-->|INT-03, INT-04| CRM
    Web -->|INT-01, INT-21| CRM
    Chat -->|INT-05| CRM
    Events -->|INT-06, INT-07| CRM
    Mkt -->|INT-21| CRM
    CRM -->|INT-15| CustO
    CRM -->|INT-16| Sales
    Sales -->|INT-17| CRM
    Sales -->|INT-18| Summary
    CRM <-->|INT-19| Sales
    CRM -->|INT-20| Proj
    Ref -->|INT-26| CRM
    CRM --> Reports
    Summary --> Reports
    Partners <-.->|INT-10| CRM
    CRM <-.->|INT-08, INT-09, INT-11| Providers
    Web -.->|INT-30| Providers
    Providers -.->|INT-30| CRM
    CRM -.->|INT-23| SMSP
    Callers -.->|INT-24, INT-25| CRM
    CRM -.->|INT-31| Targets
    Sales -.->|INT-12| CRM
    CRM -.->|INT-22, INT-28| Mkt
    CRM -.->|INT-22, INT-27, INT-32| Web
    CRM -.->|INT-22, INT-33| Chat
    CRM -.->|INT-22| Events
    CRM -.->|INT-29| Digest
```

*Salesforce would own CRM; Odoo would keep transaction and channel operations. Arrows show data direction, not who starts the exchange. Dotted lines mark conditional connections or proposed retirements.*

<a id="arc-03"></a>**ARC-03 — Data authority.** Copies do not become masters.

| Domain | Proposed authority | Copy or reference |
| --- | --- | --- |
| Leads, opportunities and `Amount` | Salesforce | Salesforce opportunity ID on Odoo orders/projects |
| Customer/contact identity and sales relationship | Salesforce | Odoo customer copy via [INT-15](target-integration-architecture.md#int-15), replacing the shared record |
| Tax, payment, pricing and accounting | Odoo | No CRM master copy |
| Quotations, orders and lines | Odoo Sales | Salesforce read-only summaries and immutable confirmation application log |
| Products, prices and projects | Odoo | No CRM master copy |
| CRM users, roles, teams and queues | Salesforce | Mapped Odoo sellers and teams |
| Companies, currencies, order tags, campaigns, mediums and sources | Odoo | Mapped Salesforce references |
| Exchange rates | Odoo | Odoo converts order totals before sending; Salesforce needs its own rates only with multiple currencies |
| CRM activities, messages and meetings | Salesforce | Source mailboxes and calendars remain authoritative for their own data |
| Visits, chats, registrations, answers and mailings | Odoo | Salesforce lead, source key and scoped channel data |
| Partner grade and assignment | Pending [DEC-11](#dec-11) | Undecided |

Administrators maintain one-to-one reference mappings. Daily full [INT-26](target-integration-architecture.md#int-26) checks active and inactive values; a missing Odoo value inactivates its mapping. Salesforce would not edit authoritative values. Unlike [CRM-BR-730](current-state/business-rules-catalog.md#crm-br-730), existing CRM records would retain historical attribution names; Sales Operations Manager reviews [GAP-ACT-81](current-to-future-state-gap-analysis.md#gap-act-81).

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

<a id="arc-05"></a>**ARC-05 — Capacity, access and audit.** Size Enterprise against [documented inbound API](https://developer.salesforce.com/docs/platform/salesforce-app-limits-cheatsheet/guide/salesforce-app-limits-platform-api.html) (100,000 requests/24h plus 1,000 per eligible licence) and [data storage](https://help.salesforce.com/s/articleView?id=limits.htm&language=en_US&type=5) (10 GB plus 20 MB/user). Outbound [Apex callout limits](https://developer.salesforce.com/docs/platform/apex-dev/references/apex-dev/v68.0/apex-gov-limits.html) are separate: 100 callouts and 120 seconds total per transaction. Check actual allocations and growth ([INP-01](#inp-01), [INP-02](#inp-02)). Lead/opportunity sharing rules require Enterprise or higher. [Standard field history](https://help.salesforce.com/s/articleView?id=000384812&language=en_US&type=1) tracks 20 fields per object, retained 18 months in UI and 24 via API; paid limits conflict across vendor pages. Confirm field, retention and privacy needs ([INP-11](#inp-11)).

## Key decisions

Every position below is **Proposed**. Evaluate standard, then declarative options before custom work, products or retention. The Enterprise Architect is a new proposed role; the Integration Owner also gains proposed approval duties. [Gap owners](current-to-future-state-gap-analysis.md) remain distinct.

| Decision | Proposed position | Alternatives and trade-off | Approver | Blocks |
| --- | --- | --- | --- | --- |
| <a id="dec-01"></a>DEC-01 | One production org only with [DEC-10](#dec-10) clearance | Separate orgs isolate, but duplicate setup/reporting | Enterprise Architect | Org setup |
| <a id="dec-02"></a>DEC-02 | Enterprise minimum for sharing | Professional simplifies access; Unlimited adds features | Enterprise Architect | Org setup |
| <a id="dec-03"></a>DEC-03 | Separate Lead/Opportunity, business accounts, one-way conversion | Opportunities only lose intake separation; legacy-shaped custom object adds upkeep; person accounts are irreversible | Sales Operations Manager | Lead/opportunity work |
| <a id="dec-04"></a>DEC-04 | Odoo quotes/orders; Salesforce requests and shows status | Salesforce Quotes or Agentforce Revenue Management also move products/prices | Sales Order Process Owner | Quotation path |
| <a id="dec-05"></a>DEC-05 | Salesforce identity; Odoo billing/commercial fields | Odoo master moves stewardship; master-data product adds a system | Customer Data Steward | Quotation path |
| <a id="dec-06"></a>DEC-06 | Salesforce initiates direct JSON-2; Odoo extension stores keys, replays results and captures confirmations/order changes | Generic methods risk duplicates/missed changes; middleware adds operations | Integration Owner | All [FAM-01](target-integration-architecture.md#fam-01)/[FAM-02](target-integration-architecture.md#fam-02) |
| <a id="dec-07"></a>DEC-07 | Lead rule, queues and round robin; no weighting, merge or conversion | Custom routing/product preserves behavior at higher cost | Sales Operations Manager | Assignment |
| <a id="dec-08"></a>DEC-08 | Stage probability with override; Einstein separately if licensed | Stage-only loses scoring guidance; legacy model costs upkeep | Sales Operations Manager | Scoring |
| <a id="dec-09"></a>DEC-09 | Lead/contact duplicate rules; close/link duplicate opportunities | Custom merge/product adds cost and survivor risk | Customer Data Steward | Merge |
| <a id="dec-10"></a>DEC-10 | Private defaults; company-scoped roles and teams, subject to proof | Multi-org duplicates administration; open company access broadens visibility; territories add another grant path | Security and Access Owner | Org/access |
| <a id="dec-11"></a>DEC-11 | Salesforce partner site only if used | Odoo portal needs integration; retirement loses partner self-service | Sales Operations Manager | [INT-10–12](target-integration-architecture.md#int-10) |
| <a id="dec-12"></a>DEC-12 | Keep Odoo channels; collect results and report mailing lead counts in Salesforce | Move channels with products; return counts with more interfaces | Marketing Operations Manager | [INT-01/05–07/21/22/28/32/33](#channel-decisions) |
| <a id="dec-13"></a>DEC-13 | `Amount` holds legacy expected revenue; apply each confirmation snapshot once | Current-state polling misses changes; no update leaves manual amounts | Sales Order Process Owner | [INT-17](target-integration-architecture.md#int-17) |
| <a id="dec-14"></a>DEC-14 | Dedicated Odoo users, actor/seller checks, restricted summaries | Per-user credentials cost administration; broad summaries expose order data | Security and Access Owner | [INT-15–20](target-integration-architecture.md#int-15) |
| <a id="dec-15"></a>DEC-15 | Mapped keys, replay, retries and reconciliation | Name matching risks ambiguity; manual-only reconciliation costs time | Integration Owner | FAM-01/02; [INT-02](target-integration-architecture.md#int-02) retries |
| <a id="dec-16"></a>DEC-16 | Retire order-side opportunity creation; keep linking; rebuild project default and reinvoiced-order fill as separate choices | Retire each or rebuild unchanged; weigh manual effort against integration | Sales Order Process Owner | [INT-19/20](target-integration-architecture.md#int-19); [INT-16](target-integration-architecture.md#int-16) project steps |

**Company isolation.** Sharing only adds access; standard-object hierarchy cannot be disabled, and restriction rules do not cover leads/opportunities. The Security and Access Owner needs [preventive proof or written risk acceptance for each path](#company-isolation-review), not a company field or a monitoring report. If neither suffices, DEC-01 falls back to separate orgs.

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
| <a id="gate-02"></a>GATE-02 | CRM core: [DEC-03](#dec-03); assignment [DEC-07](#dec-07), scoring [DEC-08](#dec-08), merge [DEC-09](#dec-09). |
| <a id="gate-03"></a>GATE-03 | INT-15–20: [DEC-04](#dec-04), [DEC-05](#dec-05), [DEC-06](#dec-06), [DEC-14](#dec-14), [DEC-15](#dec-15); [DEC-13](#dec-13) for INT-17; [DEC-16](#dec-16) for INT-19/20 and INT-16 project steps. |
| <a id="gate-04"></a>GATE-04 | Other interfaces individually, including INT-26, INT-32 and INT-33: only relevant decisions and [gap blockers](current-to-future-state-gap-analysis.md). |

## Evidence appendix


### Evidence and figure derivation

**Recorded behavior.** The [catalog](current-state/business-rules-catalog.md) and [rule inventory](current-state/business-rules-catalog.csv) describe Odoo 20.0 at `ee8c13eaa57177845e36b2aee2d8717d013310dd`. All 730 decisions are Pending review. [CRM-BR-108](current-state/business-rules-catalog.md#crm-br-108) remains Unverified, owned by the Security and Access Owner; [GAP-VIS-010](current-to-future-state-gap-analysis.md#gap-vis-010) holds only the affected configured automation. The repository `blitzy/documentation/Project Guide - cb0b789d-33c2-482b-aa88-c6a3760c9c62.md` (§§1.4 and 8) is review context, not approval.

| Claim | Pinned source and interpretation |
| --- | --- |
| Version and model | `odoo/release.py::version_info::L15-L17`; `addons/crm/models/crm_lead.py::CrmLead.type::L126-L128` defines the two types. `addons/crm/models/crm_lead.py::CrmLead.partner_id::L167-L169` and `addons/sale/models/sale_order.py::SaleOrder.partner_id::L76-L79` name `res.partner`; Sales requires it. |
| CRM and Sales share the process and database | `addons/sale_crm/models/crm_lead.py::CrmLead::L8-L13` extends CRM; `addons/sale_crm/models/sale_order.py::SaleOrder.opportunity_id::L10-L12` links orders; `addons/sale_crm/models/sale_order.py::SaleOrder.action_confirm::L14-L18` calls the CRM revenue hook in confirmation. |
| Access differs across CRM and orders | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L2-L5` shows grants and restriction; `addons/sale/security/ir.access.csv::sale_order_comp_rule::L32-L35` is separately scoped. `addons/crm/security/ir.access.csv::res_partner_rule_edit_all::L8-L10` and `addons/sale/security/ir.access.csv::res_partner_rule_edit_all::L19-L21` establish contact permissions with and without the CRM grant. |
| Mail and assignment | `addons/crm/models/crm_team.py::CrmTeam._alias_get_creation_values::L171-L181` sets team/type defaults; `addons/mail/models/mail_thread.py::MailThread._message_route_process::L1412-L1425` distinguishes updates from new threads. `addons/crm/data/ir_cron_data.xml::ir_cron_crm_lead_assign::L3-L12` and `addons/crm/models/res_config_settings.py::ResConfigSettings.set_values::L148-L163` show shipped schedule and settings. |
| CRM-dependent capabilities | The [catalog coverage](current-state/business-rules-catalog.md#coverage), `docs/current-state/business-rules-catalog.md::Coverage::L1131-L1158`, establishes the manifest closure; 28 rows minus five test-only rows gives 23 potentially affected non-test add-ons, not an installation count. `addons/partnership/models/sale_order.py::SaleOrder._add_partnership::L32-L36` writes the grade. [CRM-BR-129](current-state/business-rules-catalog.md#crm-br-129), [CRM-BR-720](current-state/business-rules-catalog.md#crm-br-720), [CRM-BR-218](current-state/business-rules-catalog.md#crm-br-218) and [CRM-BR-220](current-state/business-rules-catalog.md#crm-br-220) cover counts, A/B choice, digests and goals. |
| Order totals versus CRM summaries | `addons/sale_crm/models/crm_lead.py::CrmLead._compute_sale_data::L15-L27` calculates CRM indicators; `addons/sale_crm/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L77-L96` sets defaults; `addons/sale/models/sale_order.py::SaleOrder._compute_amounts::L725-L741` computes independent totals. |
| Project effects | `addons/crm_sale_project/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L103-L109` provides the default; `addons/crm_sale_project/models/sale_order.py::SaleOrder.create::L7-L17` fills eligible projects. `addons/sale_project/models/project_project.py::ProjectProject.reinvoiced_sale_order_id::L47-L49` defines the retained field. |
| Calendar independence | `addons/google_calendar/__manifest__.py::depends::L6-L6` and `addons/microsoft_calendar/__manifest__.py::depends::L6-L6` list Calendar and the respective account connector, not CRM. See [GAP-PLAT-01](current-to-future-state-gap-analysis.md#gap-plat-01) for the separate CRM decision. |
| External boundary | `addons/rpc/controllers/json2.py::WebJson2Controller.web_json_2_rpc::L48-L57` defines the authenticated JSON-2 route. `odoo/http/retrying.py::retrying::L110-L113` shows the request commit. `addons/rpc/controllers/__init__.py::RPC_DEPRECATION_NOTICE::L6-L11` schedules the old RPC endpoints for Odoo 22 removal. `odoo/addons/base/models/ir_actions.py::IrActionsServer._run_action_webhook::L1084-L1100` schedules the optional send after commit. |

**Proposed design.** The context figure groups nodes by the authorities in [ARC-03](#arc-03); its edges use the [interface register](target-integration-architecture.md#interface-register), not an inventory of customer connections. Reports consume CRM data and access-scoped order summaries. [HLD-09](high-level-design.md#hld-09) and [HLD-10](high-level-design.md#hld-10) describe the access and quotation paths. Assessment links include [customer matching](current-to-future-state-gap-analysis.md#gap-quote-02), [quotation creation](current-to-future-state-gap-analysis.md#gap-quote-01), [confirmation amount](current-to-future-state-gap-analysis.md#gap-quote-05), [project default](current-to-future-state-gap-analysis.md#gap-quote-06) and [reinvoiced-order fill](current-to-future-state-gap-analysis.md#gap-quote-07).

**Platform evidence.** Salesforce product baseline: Winter ’27, API 68.0; research verification date 2026-12-25. [Sharing rules](https://help.salesforce.com/s/articleView?id=sf.security_sharing_rule_considerations.htm&language=en_US&type=5), [sharing model](https://help.salesforce.com/s/articleView?id=sf.managing_the_sharing_model.htm&language=en_US&type=0), [restriction rules](https://help.salesforce.com/s/articleView?id=platform.security_restriction_rule.htm&language=en_US&type=5) and [multi-org guidance](https://architect.salesforce.com/docs/architect/well-architected/guide/trust.html) inform isolation. [Conversion](https://help.salesforce.com/s/articleView?id=sf.leads_convert.htm&language=en_US&type=5), [person accounts](https://help.salesforce.com/s/articleView?id=sales.account_person_enable.htm&language=en_US&type=5), [Quotes](https://help.salesforce.com/s/articleView?id=quotes_overview.htm&language=en_US&type=5) and [multiple currencies](https://help.salesforce.com/s/articleView?id=admin_enable_multicurrency_implications.htm&language=en_US&type=5) inform design alternatives. Compare [standard history](https://help.salesforce.com/s/articleView?id=000384812&language=en_US&type=1) and [Field Audit Trail](https://help.salesforce.com/s/articleView?id=platform.field_audit_trail.htm&language=en_US&type=5); confirm the paid field limit and retention before selecting it. Capacity figures are platform baselines, not customer measurements or a throughput guarantee.

### Company isolation review

[DEC-10](#dec-10) requires proof for each access path, or written risk acceptance. [GAP-VIS-002](current-to-future-state-gap-analysis.md#gap-vis-002) and [GAP-PLAT-04](current-to-future-state-gap-analysis.md#gap-plat-04) record the owner decisions; a reporting check alone does not prevent disclosure.

| Path | Proposed treatment and pending evidence |
| --- | --- |
| Company-less records | Require **Selling company** on new records; standard Company remains the prospect’s company. The Security and Access Owner decides how to scope existing blank records that pass the legacy company restriction. |
| Ownership | Validate the owner's selling company against the record; demonstrate the check on ownership transfer, conversion and import. |
| Roles, rules, queues and teams | Private organization-wide defaults; separate role branches, queues and grants per company. Flow checks cross-company team membership. Demonstrate that inherited and explicit grants do not cross branches. |
| Manual sharing | No preventive switch for these objects was identified. Find a preventive control or obtain written risk acceptance. |
| Accounts and contacts | Private by default; share only with companies that sell to the customer. Prove account access does not expose opportunities of other companies. |
| Senior users and administrators | Name and review the exception list; verify access is confined to that list. |
| Partner users | If retained, verify access is limited to records assigned to their partner account, not the buyer account. |
| Order summaries | Map ownership to the seller and separately scope sharing under [DEC-14](#dec-14); prove access does not inherit indiscriminately from the opportunity. |

### Channel decisions

For [DEC-12](#dec-12), see [INT-01](target-integration-architecture.md#int-01), [INT-05](target-integration-architecture.md#int-05), [INT-06](target-integration-architecture.md#int-06), [INT-07](target-integration-architecture.md#int-07), [INT-21](target-integration-architecture.md#int-21), [INT-22](target-integration-architecture.md#int-22) and [INT-28](target-integration-architecture.md#int-28). For mailing counts, the Marketing Operations Manager settles the interface; the Sales Operations Manager owns [GAP-ACT-11](current-to-future-state-gap-analysis.md#gap-act-11).

- [INT-32](target-integration-architecture.md#int-32) would retire the flow of CRM-derived visitor contact values back to Website ([CRM-BR-441](current-state/business-rules-catalog.md#crm-br-441), [GAP-CUST-47](current-to-future-state-gap-analysis.md#gap-cust-47)), independently of visit collection or the visitor composer.
- [INT-33](target-integration-architecture.md#int-33) would retire the automatic CRM creation backlink to Live Chat ([CRM-BR-655](current-state/business-rules-catalog.md#crm-br-655), [GAP-ACT-16](current-to-future-state-gap-analysis.md#gap-act-16)), independently of chat intake. [DEC-10](#dec-10) also applies to chat visibility. Each decision holds only its own interface under [GATE-04](#gate-04).

### Input routing

Every numbered catalog request below maps to exactly one `INP` item. The `L` values refer to `docs/current-state/business-rules-catalog.md::Deployment evidence to request::L1017-L1043`. Rule-level requests are consolidated by topic here; the [gap CSV](current-to-future-state-gap-analysis.csv) preserves their individual evidence and suppliers. The approvers below decide the affected work, not the supplied facts.

| Input | Catalog lines | Affected work and approval routing |
| --- | --- | --- |
| [INP-01](#inp-01) | Target-only | Org/edition ([DEC-01](#dec-01), [DEC-02](#dec-02)); Sales Operations Manager for scoring, partner site and mailbox/capture choices ([DEC-08](#dec-08), [DEC-11](#dec-11), [INT-03](target-integration-architecture.md#int-03), [INT-04](target-integration-architecture.md#int-04)); Security and Access Owner for calendar privacy. |
| [INP-02](#inp-02) | Target-only | Enterprise Architect for edition/capacity; Integration Owner for direct interfaces ([DEC-06](#dec-06)); Marketing Operations Manager for website intake ([INT-01](target-integration-architecture.md#int-01)). |
| [INP-03](#inp-03) | L1017, L1020 | Include installed bridges, custom automation bindings and operators, action targets and import backfills. Sales Operations Manager for [INT-14](target-integration-architecture.md#int-14); Integration Owner for [INT-24](target-integration-architecture.md#int-24) and [INT-31](target-integration-architecture.md#int-31); Enterprise Architect for [product/extension review](current-to-future-state-gap-analysis.md#gap-plat-11). |
| [INP-04](#inp-04) | L1018, L1019, L1021, L1025, L1029, L1033, L1035, L1036, L1041 | Include field defaults, job checkpoint settings and tracking/notice flags. Sales Operations Manager for assignment, scoring, activities, reporting, file sharing and digests ([DEC-07](#dec-07), [DEC-08](#dec-08), [HLD-11](high-level-design.md#hld-11), [HLD-12](high-level-design.md#hld-12), [INT-13](target-integration-architecture.md#int-13), [INT-29](target-integration-architecture.md#int-29)); Marketing Operations Manager for INT-22. |
| [INP-05](#inp-05) | L1022, L1023, L1034, L1039, L1040 | Include loss reasons, team routing, stage history and partner declines. Sales Operations Manager for [DEC-03](#dec-03), [DEC-07](#dec-07), [DEC-08](#dec-08), [DEC-11](#dec-11); Integration Owner for mapped teams/sellers. |
| [INP-06](#inp-06) | L1024, L1043 | Include active-company context and user, attachment and chat grants. Security and Access Owner for [DEC-10](#dec-10)/[DEC-14](#dec-14); Enterprise Architect for org boundary; Marketing Operations Manager for INT-22 and INT-33 disposition. |
| [INP-07](#inp-07) | L1026, L1027 | Customer Data Steward for identity, duplication and matching ([DEC-05](#dec-05), [DEC-09](#dec-09), [INT-15](target-integration-architecture.md#int-15)); Security and Access Owner supplies contact permission evidence under INP-06. |
| [INP-08](#inp-08) | L1028, L1042 | Include live visitor flows, chatbot scripts, event rules, survey flags and actual Lead Recall/SMS use; CRM System Administrator supplies installed website SMS and settings evidence. Marketing Operations Manager for [DEC-12](#dec-12); Sales Operations Manager for [INT-27](target-integration-architecture.md#int-27); Security and Access Owner for chat visibility. |
| [INP-09](#inp-09) | L1030, L1032, L1037, L1038 | Include sender policies, mail delivery, supplier limits and Odoo network reachability. Integration Owner for [DEC-06](#dec-06) and [INT-02](target-integration-architecture.md#int-02); Marketing Operations Manager for [INT-08](target-integration-architecture.md#int-08)/[INT-30](target-integration-architecture.md#int-30); Customer Data Steward for [INT-09](target-integration-architecture.md#int-09); Sales Operations Manager for [INT-11](target-integration-architecture.md#int-11)/[INT-25](target-integration-architecture.md#int-25). |
| [INP-10](#inp-10) | L1031 | Sales Order Process Owner for [DEC-04](#dec-04) and [HLD-10](high-level-design.md#hld-10), including event-product handling. |
| [INP-11](#inp-11) | Target-only | Security and Access Owner for audit/privacy ([ARC-05](#arc-05)); Enterprise Architect for edition/licence implications. |
| [INP-12](#inp-12) | Target-only | Sales Operations Manager for [DEC-08](#dec-08) and [HLD-12](high-level-design.md#hld-12); Sales Order Process Owner for [DEC-13](#dec-13). |

**Unverified expectations and open choices.** One-org isolation, channel use and product entitlement are assumptions to resolve, not observations ([INP-06](#inp-06), [INP-08](#inp-08), [INP-01](#inp-01)). Capacity, scoring history and audit needs have no customer evidence ([INP-02](#inp-02), [INP-05](#inp-05), [INP-11](#inp-11)). No middleware or product is selected. All listed decisions and affected gates remain open. Use the [gap analysis](current-to-future-state-gap-analysis.md), its [companion CSV](current-to-future-state-gap-analysis.csv) and the [catalog CSV](current-state/business-rules-catalog.csv) for the rule-to-design trail.
