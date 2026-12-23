# Legacy CRM Business Rules Catalog

## 1. Reviewed scope and analyzed revision

This catalog describes what the legacy CRM can do today. Business owners can use it to decide what to review before the Salesforce Lightning migration; architects and QA can follow the evidence and use the proposed scenarios to characterize the legacy outcomes. It does not recommend a migration decision or describe a Salesforce design. Use the [CSV rule register](../legacy-crm-business-rules-catalog.csv) to filter the same rules by capability, evidence status, or decision owner.

**Baseline:** Odoo 20.0, branch `20.0`, commit `ee8c13eaa57177845e36b2aee2d8717d013310dd` (`odoo/release.py::version_info::L15-L17`). A lead and an opportunity are two types of the same CRM record. The review starts with CRM and follows connected sales team, contact, email, calendar and extension behavior. It stops at the quotation contract and its CRM side effects, including the optional project link. It does not cover independent pricing, checkout, accounting, invoicing, fulfillment, payment, project management, address-book administration or general mail delivery. Demo content, translations, media, dashboard layout and celebrations are not evidence of live CRM behavior. `addons/crm/README.md` and `addons/crm/doc/index.rst` are vocabulary and historical context, not enforcement.

**How to read the rules.** *Enforced by default* means the rule is available with the owning add-on's shipped setup; the stated conditions still matter. *Optional or inactive branch* requires a gate not enabled or present by default. *Applicability unknown* is reserved for a shipped gate that could not be determined, not a missing customer setting on its own. The configuration tag is separate from the evidence status. *Source-confirmed* identifies a non-test implementation for the stated entry; *Inferred* identifies indirect evidence; *Unverified* identifies an outcome the checkout cannot establish. *Policy intent unresolved* flags code whose business intent is unclear or conflicts with a label, comment or document. No customer installation, setting, activation or use was supplied. Every migration decision is **Pending review**; proposed scenarios were not run.

**Enforcement and precedence.** The model (server-side record logic), database and user interface are separate. A form condition only controls that form; a public model method may have callers outside it. Company consistency checks apply to marked relationships on a model that enables them. A string selection domain narrows the picker, whereas a list domain on a one-to-many field can narrow data read on the server. The unified `ir.access` model combines active group grants by operation with OR, then intersects every applicable group-less restriction. These rules apply to ORM checks, not automatically to all methods, direct SQL or superuser mode. Python constraints run for their participating fields on create, write (also after inverses that translate edited computed values) or stored recomputation. SQL constraints also apply to direct database writes, which skip Python write hooks and constraints.

**Discovery.** The manifest closure was computed from 657 manifests under `addons/` and `odoo/addons/`, yielding 28 CRM dependents, five test-only. The model and external-ID reference pass found 75 add-ons outside the closure and core, 19 with `crm.` hits. A reference is not an override. Eight non-test creation paths outside core use an explicit CRM create call: mining, chatbot, chat command, event, survey, website reveal, mail plug-in and partner portal. The inbound mail gateway and generic website form bring the non-screen, non-import total to ten. Generic automation, server actions, recycling, contact merge and imports have separate coverage entries. Manifest `auto_install` is an installation gate, not evidence of installation. Production effects are tied to imported modules, loaded records and actual entry points rather than demos or tests.

**Extension order.** Add-ons load by phase, dependency depth and order name (`odoo/modules/module_graph.py::ModuleGraph.__iter__::L224-L225`); test add-ons inherit depth and the beginning of the order name from their last dependency (`odoo/modules/module_graph.py::ModuleNode.order_name::L165-L172`, `odoo/modules/module_graph.py::ModuleNode.depth::L173-L179`). Later model definitions are entered first (`odoo/orm/model_classes.py::add_to_registry::L206-L223`). For the sales-order and website-visitor merge hooks, each calls `super()` before adding its own map key, so both links survive when both are installed; neither drops the other simply because it runs later.

## 2. Decisions needing business-owner input

The decision owners below are proposed roles, not named approvers. The deployment evidence suppliers are listed separately; no answer or approved decision was supplied.

### Sales Operations Manager

- Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? [CRM-BR-001](#crm-br-001), [CRM-BR-002](#crm-br-002), [CRM-BR-003](#crm-br-003), [CRM-BR-004](#crm-br-004), [CRM-BR-005](#crm-br-005), [CRM-BR-006](#crm-br-006), [CRM-BR-007](#crm-br-007), [CRM-BR-016](#crm-br-016), [CRM-BR-020](#crm-br-020), [CRM-BR-021](#crm-br-021)
- Which stages can records enter, who can change them, and what should a change to the Won flag do? [CRM-BR-023](#crm-br-023), [CRM-BR-024](#crm-br-024), [CRM-BR-025](#crm-br-025), [CRM-BR-026](#crm-br-026), [CRM-BR-027](#crm-br-027), [CRM-BR-028](#crm-br-028), [CRM-BR-029](#crm-br-029)
- What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? [CRM-BR-030](#crm-br-030), [CRM-BR-031](#crm-br-031), [CRM-BR-032](#crm-br-032), [CRM-BR-033](#crm-br-033), [CRM-BR-034](#crm-br-034), [CRM-BR-035](#crm-br-035), [CRM-BR-036](#crm-br-036), [CRM-BR-037](#crm-br-037), [CRM-BR-038](#crm-br-038), [CRM-BR-039](#crm-br-039), [CRM-BR-040](#crm-br-040), [CRM-BR-041](#crm-br-041)
- How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? [CRM-BR-042](#crm-br-042), [CRM-BR-043](#crm-br-043), [CRM-BR-044](#crm-br-044), [CRM-BR-045](#crm-br-045), [CRM-BR-046](#crm-br-046), [CRM-BR-047](#crm-br-047), [CRM-BR-048](#crm-br-048), [CRM-BR-049](#crm-br-049), [CRM-BR-050](#crm-br-050), [CRM-BR-051](#crm-br-051), [CRM-BR-052](#crm-br-052), [CRM-BR-053](#crm-br-053), [CRM-BR-054](#crm-br-054), [CRM-BR-055](#crm-br-055), [CRM-BR-056](#crm-br-056), [CRM-BR-057](#crm-br-057), [CRM-BR-058](#crm-br-058), [CRM-BR-059](#crm-br-059), [CRM-BR-060](#crm-br-060)
- What should set the displayed probability, and when should a forecast or scoring update override it? [CRM-BR-061](#crm-br-061), [CRM-BR-062](#crm-br-062), [CRM-BR-063](#crm-br-063), [CRM-BR-064](#crm-br-064), [CRM-BR-065](#crm-br-065), [CRM-BR-066](#crm-br-066), [CRM-BR-067](#crm-br-067), [CRM-BR-068](#crm-br-068), [CRM-BR-069](#crm-br-069)
- Which records may be converted, and what should happen to customer links or assignment when type does not change? [CRM-BR-079](#crm-br-079), [CRM-BR-080](#crm-br-080), [CRM-BR-081](#crm-br-081), [CRM-BR-082](#crm-br-082), [CRM-BR-083](#crm-br-083), [CRM-BR-084](#crm-br-084), [CRM-BR-085](#crm-br-085), [CRM-BR-086](#crm-br-086)
- Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? [CRM-BR-119](#crm-br-119), [CRM-BR-120](#crm-br-120), [CRM-BR-121](#crm-br-121), [CRM-BR-122](#crm-br-122), [CRM-BR-123](#crm-br-123), [CRM-BR-124](#crm-br-124), [CRM-BR-125](#crm-br-125), [CRM-BR-126](#crm-br-126), [CRM-BR-127](#crm-br-127), [CRM-BR-128](#crm-br-128), [CRM-BR-129](#crm-br-129), [CRM-BR-130](#crm-br-130)

### Marketing Operations Manager

- Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? [CRM-BR-008](#crm-br-008), [CRM-BR-009](#crm-br-009), [CRM-BR-010](#crm-br-010), [CRM-BR-011](#crm-br-011), [CRM-BR-012](#crm-br-012), [CRM-BR-013](#crm-br-013), [CRM-BR-014](#crm-br-014), [CRM-BR-015](#crm-br-015), [CRM-BR-017](#crm-br-017), [CRM-BR-018](#crm-br-018), [CRM-BR-019](#crm-br-019), [CRM-BR-022](#crm-br-022)

### Customer Data Steward

- What should count as a duplicate, and which record, links and values should survive a merge? [CRM-BR-070](#crm-br-070), [CRM-BR-071](#crm-br-071), [CRM-BR-072](#crm-br-072), [CRM-BR-073](#crm-br-073), [CRM-BR-074](#crm-br-074), [CRM-BR-075](#crm-br-075), [CRM-BR-076](#crm-br-076), [CRM-BR-077](#crm-br-077), [CRM-BR-078](#crm-br-078)
- When should CRM match, create or update a customer, and when should contact data remain separate? [CRM-BR-087](#crm-br-087), [CRM-BR-088](#crm-br-088), [CRM-BR-089](#crm-br-089), [CRM-BR-090](#crm-br-090), [CRM-BR-091](#crm-br-091), [CRM-BR-092](#crm-br-092), [CRM-BR-093](#crm-br-093), [CRM-BR-094](#crm-br-094), [CRM-BR-095](#crm-br-095), [CRM-BR-096](#crm-br-096)

### Security and Access Owner

- Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? [CRM-BR-097](#crm-br-097), [CRM-BR-098](#crm-br-098), [CRM-BR-099](#crm-br-099), [CRM-BR-100](#crm-br-100), [CRM-BR-101](#crm-br-101), [CRM-BR-102](#crm-br-102), [CRM-BR-103](#crm-br-103), [CRM-BR-104](#crm-br-104), [CRM-BR-105](#crm-br-105), [CRM-BR-106](#crm-br-106), [CRM-BR-107](#crm-br-107), [CRM-BR-108](#crm-br-108), [CRM-BR-109](#crm-br-109), [CRM-BR-110](#crm-br-110)

### Sales Order Process Owner

- What information should pass from CRM into a quotation, and which sales-order events should change CRM? [CRM-BR-111](#crm-br-111), [CRM-BR-112](#crm-br-112), [CRM-BR-113](#crm-br-113), [CRM-BR-114](#crm-br-114), [CRM-BR-115](#crm-br-115), [CRM-BR-116](#crm-br-116), [CRM-BR-117](#crm-br-117), [CRM-BR-118](#crm-br-118)

### Deployment evidence to request

| Evidence | Role that can supply it |
| --- | --- |
| Installed add-on list and states, including custom and licensed add-ons | CRM System Administrator |
| Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) | CRM System Administrator |
| Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs | CRM System Administrator |
| CRM automation rules, custom server actions, recycle rules and import practices | CRM System Administrator |
| Configured stages, teams, members, capacities, team pauses and assignment filters | Sales Operations Manager |
| Closed-deal history and the scoring frequency table | Sales Operations Manager |
| Live group memberships and changed or added access records | Security and Access Owner |
| Duplicate-handling and contact-merge practice | Customer Data Steward |
| Website, chat, survey and event channels in use | Marketing Operations Manager |
| Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable | Integration Owner |
| Quotation practice after a deal is Won or Lost | Sales Order Process Owner |

## 3. Coverage table

`auto_install: False` also denotes a manifest that omits the flag. Grouped exclusions name each screened add-on once. Rule links show material evidence and connected workflow dependencies; tests corroborate rather than enforce.

| Item | Kind | Install gate | Coverage status | Rule IDs | Gap or exclusion reason |
| --- | --- | --- | --- | --- | --- |
| Lead and opportunity creation | Workflow | Not applicable | Partially covered | [CRM-BR-001](#crm-br-001), [CRM-BR-002](#crm-br-002), [CRM-BR-003](#crm-br-003), [CRM-BR-004](#crm-br-004), [CRM-BR-005](#crm-br-005), [CRM-BR-006](#crm-br-006), [CRM-BR-007](#crm-br-007), [CRM-BR-008](#crm-br-008), [CRM-BR-009](#crm-br-009), [CRM-BR-010](#crm-br-010), [CRM-BR-011](#crm-br-011), [CRM-BR-012](#crm-br-012), [CRM-BR-013](#crm-br-013), [CRM-BR-014](#crm-br-014), [CRM-BR-015](#crm-br-015), [CRM-BR-016](#crm-br-016), [CRM-BR-017](#crm-br-017), [CRM-BR-018](#crm-br-018), [CRM-BR-019](#crm-br-019), [CRM-BR-020](#crm-br-020), [CRM-BR-021](#crm-br-021), [CRM-BR-022](#crm-br-022) | Live channel usage and external prospect data are not supplied. |
| Stage transitions | Workflow | Not applicable | Covered | [CRM-BR-023](#crm-br-023), [CRM-BR-024](#crm-br-024), [CRM-BR-025](#crm-br-025), [CRM-BR-026](#crm-br-026), [CRM-BR-027](#crm-br-027), [CRM-BR-028](#crm-br-028), [CRM-BR-029](#crm-br-029) | — |
| Won and lost outcomes | Workflow | Not applicable | Covered | [CRM-BR-030](#crm-br-030), [CRM-BR-031](#crm-br-031), [CRM-BR-032](#crm-br-032), [CRM-BR-033](#crm-br-033), [CRM-BR-034](#crm-br-034), [CRM-BR-035](#crm-br-035), [CRM-BR-036](#crm-br-036), [CRM-BR-037](#crm-br-037), [CRM-BR-038](#crm-br-038), [CRM-BR-039](#crm-br-039), [CRM-BR-040](#crm-br-040), [CRM-BR-041](#crm-br-041) | — |
| Assignment and reassignment | Workflow | Not applicable | Partially covered | [CRM-BR-042](#crm-br-042), [CRM-BR-043](#crm-br-043), [CRM-BR-044](#crm-br-044), [CRM-BR-045](#crm-br-045), [CRM-BR-046](#crm-br-046), [CRM-BR-047](#crm-br-047), [CRM-BR-048](#crm-br-048), [CRM-BR-049](#crm-br-049), [CRM-BR-050](#crm-br-050), [CRM-BR-051](#crm-br-051), [CRM-BR-052](#crm-br-052), [CRM-BR-053](#crm-br-053), [CRM-BR-054](#crm-br-054), [CRM-BR-055](#crm-br-055), [CRM-BR-056](#crm-br-056), [CRM-BR-057](#crm-br-057), [CRM-BR-058](#crm-br-058), [CRM-BR-059](#crm-br-059), [CRM-BR-060](#crm-br-060) | Live team settings and job state are not supplied. |
| Scoring and probability | Workflow | Not applicable | Partially covered | [CRM-BR-061](#crm-br-061), [CRM-BR-062](#crm-br-062), [CRM-BR-063](#crm-br-063), [CRM-BR-064](#crm-br-064), [CRM-BR-065](#crm-br-065), [CRM-BR-066](#crm-br-066), [CRM-BR-067](#crm-br-067), [CRM-BR-068](#crm-br-068), [CRM-BR-069](#crm-br-069) | Closed history, live settings and scheduled activation are not supplied. |
| Duplicate detection and merge | Workflow | Not applicable | Covered | [CRM-BR-070](#crm-br-070), [CRM-BR-071](#crm-br-071), [CRM-BR-072](#crm-br-072), [CRM-BR-073](#crm-br-073), [CRM-BR-074](#crm-br-074), [CRM-BR-075](#crm-br-075), [CRM-BR-076](#crm-br-076), [CRM-BR-077](#crm-br-077), [CRM-BR-078](#crm-br-078) | — |
| Conversion | Workflow | Not applicable | Covered | [CRM-BR-079](#crm-br-079), [CRM-BR-080](#crm-br-080), [CRM-BR-081](#crm-br-081), [CRM-BR-082](#crm-br-082), [CRM-BR-083](#crm-br-083), [CRM-BR-084](#crm-br-084), [CRM-BR-085](#crm-br-085), [CRM-BR-086](#crm-br-086) | — |
| Customer linkage | Workflow | Not applicable | Partially covered | [CRM-BR-087](#crm-br-087), [CRM-BR-088](#crm-br-088), [CRM-BR-089](#crm-br-089), [CRM-BR-090](#crm-br-090), [CRM-BR-091](#crm-br-091), [CRM-BR-092](#crm-br-092), [CRM-BR-093](#crm-br-093), [CRM-BR-094](#crm-br-094), [CRM-BR-095](#crm-br-095), [CRM-BR-096](#crm-br-096) | External enrichment results and actual merge practice are not supplied. |
| Record visibility | Workflow | Not applicable | Partially covered | [CRM-BR-097](#crm-br-097), [CRM-BR-098](#crm-br-098), [CRM-BR-099](#crm-br-099), [CRM-BR-100](#crm-br-100), [CRM-BR-101](#crm-br-101), [CRM-BR-102](#crm-br-102), [CRM-BR-103](#crm-br-103), [CRM-BR-104](#crm-br-104), [CRM-BR-105](#crm-br-105), [CRM-BR-106](#crm-br-106), [CRM-BR-107](#crm-br-107), [CRM-BR-108](#crm-br-108), [CRM-BR-109](#crm-br-109), [CRM-BR-110](#crm-br-110) | Live grants, allowed companies and custom automation are not supplied. |
| Quotation handoff | Workflow | Not applicable | Covered | [CRM-BR-111](#crm-br-111), [CRM-BR-112](#crm-br-112), [CRM-BR-113](#crm-br-113), [CRM-BR-114](#crm-br-114), [CRM-BR-115](#crm-br-115), [CRM-BR-116](#crm-br-116), [CRM-BR-117](#crm-br-117), [CRM-BR-118](#crm-br-118) | — |
| Mail, activities and meetings | Workflow | Not applicable | Partially covered | [CRM-BR-119](#crm-br-119), [CRM-BR-120](#crm-br-120), [CRM-BR-121](#crm-br-121), [CRM-BR-122](#crm-br-122), [CRM-BR-123](#crm-br-123), [CRM-BR-124](#crm-br-124), [CRM-BR-125](#crm-br-125), [CRM-BR-126](#crm-br-126), [CRM-BR-127](#crm-br-127), [CRM-BR-128](#crm-br-128), [CRM-BR-129](#crm-br-129), [CRM-BR-130](#crm-br-130) | The checkout does not establish inbound routing, followers or delivery in the deployment. |
| `crm` | Core | `depends`: base_setup, base_install_request, sales_team, mail, calendar, resource, utm, web_tour, contacts, digest, phone_validation; `auto_install`: False | Partially covered | [CRM-BR-002](#crm-br-002), [CRM-BR-003](#crm-br-003), [CRM-BR-004](#crm-br-004), [CRM-BR-005](#crm-br-005), [CRM-BR-006](#crm-br-006), [CRM-BR-007](#crm-br-007), [CRM-BR-021](#crm-br-021), [CRM-BR-023](#crm-br-023), [CRM-BR-024](#crm-br-024), [CRM-BR-025](#crm-br-025), [CRM-BR-026](#crm-br-026), [CRM-BR-027](#crm-br-027), [CRM-BR-028](#crm-br-028), [CRM-BR-029](#crm-br-029), [CRM-BR-030](#crm-br-030), [CRM-BR-031](#crm-br-031), [CRM-BR-032](#crm-br-032), [CRM-BR-033](#crm-br-033), [CRM-BR-034](#crm-br-034), [CRM-BR-035](#crm-br-035), [CRM-BR-036](#crm-br-036), [CRM-BR-037](#crm-br-037), [CRM-BR-038](#crm-br-038), [CRM-BR-039](#crm-br-039), [CRM-BR-040](#crm-br-040), [CRM-BR-041](#crm-br-041), [CRM-BR-042](#crm-br-042), [CRM-BR-043](#crm-br-043), [CRM-BR-044](#crm-br-044), [CRM-BR-045](#crm-br-045), [CRM-BR-046](#crm-br-046), [CRM-BR-048](#crm-br-048), [CRM-BR-049](#crm-br-049), [CRM-BR-050](#crm-br-050), [CRM-BR-051](#crm-br-051), [CRM-BR-052](#crm-br-052), [CRM-BR-053](#crm-br-053), [CRM-BR-054](#crm-br-054), [CRM-BR-055](#crm-br-055), [CRM-BR-056](#crm-br-056), [CRM-BR-057](#crm-br-057), [CRM-BR-060](#crm-br-060), [CRM-BR-061](#crm-br-061), [CRM-BR-062](#crm-br-062), [CRM-BR-063](#crm-br-063), [CRM-BR-064](#crm-br-064), [CRM-BR-065](#crm-br-065), [CRM-BR-066](#crm-br-066), [CRM-BR-067](#crm-br-067), [CRM-BR-068](#crm-br-068), [CRM-BR-069](#crm-br-069), [CRM-BR-070](#crm-br-070), [CRM-BR-071](#crm-br-071), [CRM-BR-072](#crm-br-072), [CRM-BR-073](#crm-br-073), [CRM-BR-074](#crm-br-074), [CRM-BR-075](#crm-br-075), [CRM-BR-076](#crm-br-076), [CRM-BR-077](#crm-br-077), [CRM-BR-078](#crm-br-078), [CRM-BR-079](#crm-br-079), [CRM-BR-080](#crm-br-080), [CRM-BR-081](#crm-br-081), [CRM-BR-082](#crm-br-082), [CRM-BR-083](#crm-br-083), [CRM-BR-084](#crm-br-084), [CRM-BR-085](#crm-br-085), [CRM-BR-086](#crm-br-086), [CRM-BR-087](#crm-br-087), [CRM-BR-088](#crm-br-088), [CRM-BR-089](#crm-br-089), [CRM-BR-090](#crm-br-090), [CRM-BR-092](#crm-br-092), [CRM-BR-093](#crm-br-093), [CRM-BR-095](#crm-br-095), [CRM-BR-097](#crm-br-097), [CRM-BR-098](#crm-br-098), [CRM-BR-099](#crm-br-099), [CRM-BR-102](#crm-br-102), [CRM-BR-104](#crm-br-104), [CRM-BR-105](#crm-br-105), [CRM-BR-106](#crm-br-106), [CRM-BR-107](#crm-br-107), [CRM-BR-109](#crm-br-109), [CRM-BR-120](#crm-br-120), [CRM-BR-121](#crm-br-121), [CRM-BR-122](#crm-br-122), [CRM-BR-123](#crm-br-123), [CRM-BR-124](#crm-br-124), [CRM-BR-125](#crm-br-125), [CRM-BR-130](#crm-br-130) | Presentation-only charts, celebratory effects, interface layout, translations, media and demo flows are not rules. Actual settings, jobs and use are unverified. |
| `crm_iap_enrich` | CRM extension | `depends`: iap_crm, iap_mail; `auto_install`: True | Partially covered | [CRM-BR-019](#crm-br-019), [CRM-BR-078](#crm-br-078), [CRM-BR-096](#crm-br-096) | External response and actual mode/job state are not supplied. |
| `crm_iap_mine` | CRM extension | `depends`: iap_crm, iap_mail; `auto_install`: True | Partially covered | [CRM-BR-017](#crm-br-017), [CRM-BR-019](#crm-br-019), [CRM-BR-078](#crm-br-078) | External response and actual mining usage are not supplied. |
| `crm_livechat` | CRM extension | `depends`: crm, im_livechat; `auto_install`: True | Covered | [CRM-BR-009](#crm-br-009), [CRM-BR-010](#crm-br-010), [CRM-BR-048](#crm-br-048), [CRM-BR-110](#crm-br-110) | — |
| `crm_mail_plugin` | CRM extension | `depends`: crm, mail_plugin; `auto_install`: True | Covered | [CRM-BR-016](#crm-br-016) | — |
| `crm_sale_project` | CRM extension | `depends`: sale_project, crm; `auto_install`: True | Partially covered | [CRM-BR-117](#crm-br-117), [CRM-BR-118](#crm-br-118) | Stops at quotation project defaults and reinvoiced-order link; independent project work excluded. |
| `crm_sms` | CRM extension | `depends`: crm, sms; `auto_install`: True | Covered | [CRM-BR-127](#crm-br-127) | — |
| `event_crm` | CRM extension | `depends`: event, crm; `auto_install`: True | Covered | [CRM-BR-013](#crm-br-013), [CRM-BR-015](#crm-br-015), [CRM-BR-078](#crm-br-078) | — |
| `event_crm_sale` | CRM extension | `depends`: event_crm, event_sale; `auto_install`: True | Covered | [CRM-BR-013](#crm-br-013) | — |
| `gamification_sale_crm` | CRM extension | `depends`: gamification, sale_crm; `auto_install`: True | Excluded | — | Optional goal and challenge definitions are for gamification, not a CRM pipeline indicator or record change; independent order and invoice goals are outside the handoff. |
| `iap_crm` | CRM extension | `depends`: crm, iap_mail; `auto_install`: True | Covered | [CRM-BR-078](#crm-br-078) | — |
| `mass_mailing_crm` | CRM extension | `depends`: crm, mass_mailing; `auto_install`: True | Covered | [CRM-BR-129](#crm-br-129) | — |
| `mass_mailing_crm_sms` | CRM extension | `depends`: mass_mailing_crm, mass_mailing_sms; `auto_install`: True | Excluded | — | Uses CRM campaign relation for SMS attribution; the reference does not add a CRM record write or notification rule on a covered CRM entry point. |
| `partnership` | CRM extension | `depends`: crm, sale; `auto_install`: False | Excluded | — | Maintains grade, subscription/confirmation and price-list relationships outside CRM; independent partnership contract and pricing are beyond the quotation handoff. |
| `sale_crm` | CRM extension | `depends`: sale, crm; `auto_install`: True | Partially covered | [CRM-BR-076](#crm-br-076), [CRM-BR-077](#crm-br-077), [CRM-BR-111](#crm-br-111), [CRM-BR-112](#crm-br-112), [CRM-BR-113](#crm-br-113), [CRM-BR-114](#crm-br-114), [CRM-BR-115](#crm-br-115), [CRM-BR-116](#crm-br-116), [CRM-BR-117](#crm-br-117) | Stops at the downstream quotation contract, linked indicators and expected revenue; no downstream commerce review. |
| `survey_crm` | CRM extension | `depends`: survey, crm; `auto_install`: True | Covered | [CRM-BR-012](#crm-br-012) | — |
| `test_crm_full` | CRM extension | `depends`: crm, crm_iap_enrich, crm_iap_mine, crm_sms, event_crm, sale_crm, website_crm, website_crm_iap_reveal, website_crm_partner_assign, website_crm_livechat; `auto_install`: False | Excluded | — | Test-only add-on; existing assertions can corroborate behavior but do not enforce production rules. |
| `test_discuss_full` | CRM extension | `depends`: calendar, crm, crm_livechat, hr_attendance, hr_fleet, hr_holidays, im_livechat, mail, mail_bot, microsoft_calendar, project_todo, website_livechat, website_sale, website_slides; `auto_install`: False | Excluded | — | Test-only add-on; existing assertions can corroborate behavior but do not enforce production rules. |
| `test_event_full` | CRM extension | `depends`: event, event_booth, event_crm, event_crm_sale, event_sale, event_sms, payment_demo, website_event_booth_sale_exhibitor, website_event_exhibitor, website_event_sale, website_event_track, website_event_track_live, website_event_track_quiz; `auto_install`: False | Excluded | — | Test-only add-on; existing assertions can corroborate behavior but do not enforce production rules. |
| `test_main_flows` | CRM extension | `depends`: web_tour, crm, sale_timesheet, purchase_stock, mrp, account; `auto_install`: False | Excluded | — | Test-only add-on; existing assertions can corroborate behavior but do not enforce production rules. |
| `test_website_modules` | CRM extension | `depends`: theme_default, website, website_blog, website_event_sale, website_slides, website_livechat, website_crm_iap_reveal, website_sale; `auto_install`: False | Excluded | — | Test-only add-on; existing assertions can corroborate behavior but do not enforce production rules. |
| `website_crm` | CRM extension | `depends`: website, crm; `auto_install`: True | Covered | [CRM-BR-008](#crm-br-008), [CRM-BR-077](#crm-br-077), [CRM-BR-093](#crm-br-093) | — |
| `website_crm_iap_reveal` | CRM extension | `depends`: iap_crm, iap_mail, crm_iap_mine, website_crm; `auto_install`: False | Partially covered | [CRM-BR-018](#crm-br-018), [CRM-BR-019](#crm-br-019), [CRM-BR-022](#crm-br-022), [CRM-BR-078](#crm-br-078) | External response, actual reveal rules and job state are not supplied. |
| `website_crm_livechat` | CRM extension | `depends`: website_crm, website_livechat, crm_livechat; `auto_install`: True | Covered | [CRM-BR-011](#crm-br-011) | — |
| `website_crm_partner_assign` | CRM extension | `depends`: base_geolocalize, crm, account, website_partnership, website_partner, website_google_map, portal; `auto_install`: False | Partially covered | [CRM-BR-020](#crm-br-020), [CRM-BR-029](#crm-br-029), [CRM-BR-058](#crm-br-058), [CRM-BR-059](#crm-br-059), [CRM-BR-078](#crm-br-078), [CRM-BR-085](#crm-br-085), [CRM-BR-091](#crm-br-091), [CRM-BR-102](#crm-br-102), [CRM-BR-103](#crm-br-103), [CRM-BR-126](#crm-br-126) | Covers CRM assignment, customer data, conversion and portal access; public partner directories are excluded. |
| `website_crm_sms` | CRM extension | `depends`: website_sms, crm; `auto_install`: True | Covered | [CRM-BR-128](#crm-br-128) | — |
| `website_customer` | CRM extension | `depends`: website_crm_partner_assign, website_partner, website_google_map; `auto_install`: False | Excluded | — | Publishes customer profiles; publication does not change the customer link or CRM record reach. |
| `website_event_crm` | CRM extension | `depends`: event_crm, website_event; `auto_install`: True | Covered | [CRM-BR-014](#crm-br-014) | — |
| `website_partnership` | CRM extension | `depends`: partnership, website_partner; `auto_install`: False | Excluded | — | Publishes partner directory and grades; directory visibility is not CRM record visibility. |
| `sales_team` | Connected module | `depends`: base, mail; `auto_install`: False | Partially covered | [CRM-BR-042](#crm-br-042), [CRM-BR-047](#crm-br-047), [CRM-BR-060](#crm-br-060), [CRM-BR-097](#crm-br-097), [CRM-BR-098](#crm-br-098), [CRM-BR-100](#crm-br-100), [CRM-BR-101](#crm-br-101) | Team defaults, membership and access only; dashboards and invoicing targets excluded. |
| `base` | Connected module | `depends`: none; `auto_install`: True | Partially covered | [CRM-BR-088](#crm-br-088), [CRM-BR-094](#crm-br-094), [CRM-BR-099](#crm-br-099), [CRM-BR-108](#crm-br-108) | Covered contact merge, contact hierarchy and configured server actions only; no deployed custom actions were supplied. |
| `contacts` | Connected module | `depends`: base_address_extended, mail, web_hierarchy; `auto_install`: False | Excluded | — | Standalone address-book views and navigation do not add a CRM constraint; related-contact links and reassignment are covered under crm and base. |
| `mail` | Connected module | `depends`: base, base_setup, bus, web_tour, html_editor; `auto_install`: False | Partially covered | [CRM-BR-006](#crm-br-006), [CRM-BR-087](#crm-br-087), [CRM-BR-092](#crm-br-092), [CRM-BR-119](#crm-br-119), [CRM-BR-120](#crm-br-120), [CRM-BR-121](#crm-br-121), [CRM-BR-122](#crm-br-122), [CRM-BR-123](#crm-br-123) | Covered routing and recipient effects only; general transport and delivery excluded. |
| `calendar` | Connected module | `depends`: base, mail; `auto_install`: False | Partially covered | [CRM-BR-124](#crm-br-124), [CRM-BR-125](#crm-br-125), [CRM-BR-130](#crm-br-130) | Covered CRM-linked calendar behavior only; ordinary invitations and delivery excluded. |
| `phone_validation` | Connected module | `depends`: base, mail; `auto_install`: True | Covered | [CRM-BR-070](#crm-br-070) | — |
| `iap` | Connected module | `depends`: web, base_setup; `auto_install`: True | Covered | [CRM-BR-070](#crm-br-070) | — |
| `digest` | Connected module | `depends`: mail, portal, resource; `auto_install`: False | Partially covered | [CRM-BR-041](#crm-br-041) | Covered CRM KPI context only; unrelated digest metrics and delivery excluded. |
| `utm` | Connected module | `depends`: base, web; `auto_install`: False | Excluded | — | Generic traffic attribution plumbing; the matched references describe reuse from CRM. CRM channel rules cite the callers assigning attribution. |
| `sale` | Connected module | `depends`: sales_team, account_payment, utm; `auto_install`: False | Partially covered | [CRM-BR-111](#crm-br-111), [CRM-BR-112](#crm-br-112), [CRM-BR-113](#crm-br-113), [CRM-BR-115](#crm-br-115), [CRM-BR-116](#crm-br-116) | Base quotation model is used at the handoff; independent sales workflow, dashboards, demo tags and invoicing excluded. |
| `website` | Connected module | `depends`: digest, web, html_editor, http_routing, portal, social_media, auth_signup, mail, google_recaptcha, utm, html_builder; `auto_install`: False | Covered | [CRM-BR-008](#crm-br-008), [CRM-BR-093](#crm-br-093) | — |
| `base_import` | Connected module | `depends`: web; `auto_install`: True | Partially covered | [CRM-BR-005](#crm-br-005) | Generic CRM import behavior is available; the administrator has not supplied customer import practice or mappings. |
| `base_automation` | Connected module | `depends`: base, digest, resource, mail, sms; `auto_install`: False | Partially covered | [CRM-BR-108](#crm-br-108) | No deployed CRM filters, automation definitions or server actions were supplied. |
| `data_recycle` | Connected module | `depends`: mail; `auto_install`: False | Partially covered | [CRM-BR-109](#crm-br-109) | No deployed CRM recycle rules or schedules were supplied. |
| `pos_sale` | Outside closure | `depends`: point_of_sale, sale_management; `auto_install`: True | Partially covered | [CRM-BR-060](#crm-br-060), [CRM-BR-101](#crm-br-101) | Covered sales team grant and seed only; independent POS checkout excluded. |
| `pos_self_order_sale` | Outside closure | `depends`: pos_sale, pos_self_order; `auto_install`: True | Covered | [CRM-BR-060](#crm-br-060) | — |
| `website_sale` | Outside closure | `depends`: website, sale, website_payment, website_mail, portal_rating, digest, delivery, html_builder; `auto_install`: False | Partially covered | [CRM-BR-060](#crm-br-060) | Covered sales team seed only; pricing, payments, cart recovery and website checkout are outside the quotation handoff. |
| `account`, `account_edi_ubl_cii`, `account_peppol`, `event`, `l10n_ch`, `l10n_hu_edi`, `l10n_id_efaktur_coretax`, `l10n_it_edi_doi`, `l10n_it_edi_sale`, `l10n_it_stock_ddt`, `l10n_ro_edi_stock`, `l10n_sa_edi`, `l10n_tw_edi_ecpay`, `l10n_vn_edi_viettel`, `mrp_delivery`, `mrp_subcontracting_dropshipping`, `pos_event_sale`, `pos_restaurant`, `pos_sale_delivery`, `pos_sale_loyalty`, `pos_sale_stock`, `product`, `project_sms`, `sale_gelato`, `sale_margin`, `sale_stock_margin`, `sale_stock_product_expiry`, `stock_dropshipping`, `test_http`, `test_lint`, `test_sale_product_configurators`, `test_sale_purchase_edi_ubl`, `test_utm`, `test_web`, `website_event_booth_sale`, `website_event_sale`, `website_sale_collect`, `website_sale_gelato`, `website_sale_stock` | Outside closure | `account` — `depends`: base_setup, onboarding, product, analytic, portal, digest; `auto_install`: False<br>`account_edi_ubl_cii` — `depends`: account; `auto_install`: True<br>`account_peppol` — `depends`: account_edi_proxy_client, account_edi_ubl_cii; `auto_install`: ['account_edi_ubl_cii']<br>`event` — `depends`: barcodes, base_setup, digest, mail, phone_validation, portal, utm; `auto_install`: False<br>`l10n_ch` — `depends`: account, account_edi_ubl_cii, l10n_din5008; `auto_install`: ['account']<br>`l10n_hu_edi` — `depends`: account_debit_note, l10n_hu; `auto_install`: ['l10n_hu']<br>`l10n_id_efaktur_coretax` — `depends`: l10n_id; `auto_install`: True<br>`l10n_it_edi_doi` — `depends`: l10n_it_edi, sale; `auto_install`: False<br>`l10n_it_edi_sale` — `depends`: l10n_it_edi, sale; `auto_install`: True<br>`l10n_it_stock_ddt` — `depends`: l10n_it_edi, stock_delivery, stock_account; `auto_install`: True<br>`l10n_ro_edi_stock` — `depends`: stock_delivery, l10n_ro_edi; `auto_install`: False<br>`l10n_sa_edi` — `depends`: account_edi_ubl_cii, l10n_sa, certificate; `auto_install`: False<br>`l10n_tw_edi_ecpay` — `depends`: l10n_tw; `auto_install`: False<br>`l10n_vn_edi_viettel` — `depends`: l10n_vn; `auto_install`: False<br>`mrp_delivery` — `depends`: mrp, stock_delivery; `auto_install`: True<br>`mrp_subcontracting_dropshipping` — `depends`: mrp_subcontracting, stock_dropshipping; `auto_install`: True<br>`pos_event_sale` — `depends`: pos_event, pos_sale, event_sale; `auto_install`: True<br>`pos_restaurant` — `depends`: point_of_sale; `auto_install`: False<br>`pos_sale_delivery` — `depends`: pos_sale, stock_delivery; `auto_install`: True<br>`pos_sale_loyalty` — `depends`: pos_sale, pos_loyalty; `auto_install`: True<br>`pos_sale_stock` — `depends`: pos_stock, pos_sale; `auto_install`: True<br>`product` — `depends`: base, mail, uom; `auto_install`: False<br>`project_sms` — `depends`: project, sms; `auto_install`: True<br>`sale_gelato` — `depends`: sale, delivery; `auto_install`: False<br>`sale_margin` — `depends`: sale_management; `auto_install`: True<br>`sale_stock_margin` — `depends`: sale_stock, sale_margin; `auto_install`: True<br>`sale_stock_product_expiry` — `depends`: sale_stock, product_expiry; `auto_install`: True<br>`stock_dropshipping` — `depends`: sale_purchase_stock; `auto_install`: False<br>`test_http` — `depends`: web, web_tour, mail, rpc; `auto_install`: False<br>`test_lint` — `depends`: base; `auto_install`: False<br>`test_sale_product_configurators` — `depends`: event_sale, sale_management, sale_product_matrix; `auto_install`: False<br>`test_sale_purchase_edi_ubl` — `depends`: purchase_edi_ubl_bis3, sale_edi_ubl; `auto_install`: False<br>`test_utm` — `depends`: utm; `auto_install`: False<br>`test_web` — `depends`: web, test_base; `auto_install`: False<br>`website_event_booth_sale` — `depends`: event_booth_sale, website_event_booth, website_sale; `auto_install`: True<br>`website_event_sale` — `depends`: website_event, event_sale, website_sale; `auto_install`: True<br>`website_sale_collect` — `depends`: base_geolocalize, payment_custom, website_sale_stock; `auto_install`: False<br>`website_sale_gelato` — `depends`: sale_gelato, website_sale; `auto_install`: True<br>`website_sale_stock` — `depends`: website_sale, sale_stock, stock_delivery; `auto_install`: True | Excluded | — | Matches are tests or fixtures using sales groups, CRM identifiers or existing team records; they install no CRM enforcement. |
| `delivery`, `sale_mrp`, `sale_purchase`, `sale_purchase_stock`, `sale_stock`, `stock_delivery` | Outside closure | `delivery` — `depends`: sale, payment_custom; `auto_install`: False<br>`sale_mrp` — `depends`: mrp, sale_stock; `auto_install`: True<br>`sale_purchase` — `depends`: sale, purchase; `auto_install`: True<br>`sale_purchase_stock` — `depends`: sale_stock, purchase_stock, sale_purchase; `auto_install`: True<br>`sale_stock` — `depends`: sale, stock_account; `auto_install`: True<br>`stock_delivery` — `depends`: printer, sale_stock, delivery; `auto_install`: ['sale_stock', 'delivery'] | Excluded | — | Sales group, team reference or view belongs to fulfillment, inventory, manufacturing or purchasing beyond the quotation handoff. |
| `event_booth_sale`, `event_sale` | Outside closure | `event_booth_sale` — `depends`: event_booth, event_sale; `auto_install`: True<br>`event_sale` — `depends`: event_product, sale_management; `auto_install`: True | Excluded | — | Standalone event sales records, view grants or sales-team fixtures; CRM event generation is owned by its CRM extensions. |
| `l10n_ph_sale`, `sale_edi_ubl`, `sale_expense`, `sale_loyalty`, `sale_management`, `sale_pdf_quote_builder`, `sale_sms`, `website_sale_loyalty`, `website_sale_slides` | Outside closure | `l10n_ph_sale` — `depends`: l10n_ph_invoice, sale; `auto_install`: False<br>`sale_edi_ubl` — `depends`: sale, account_edi_ubl_cii; `auto_install`: True<br>`sale_expense` — `depends`: sale_management, hr_expense; `auto_install`: True<br>`sale_loyalty` — `depends`: sale, loyalty; `auto_install`: True<br>`sale_management` — `depends`: sale, digest; `auto_install`: False<br>`sale_pdf_quote_builder` — `depends`: sale_management; `auto_install`: True<br>`sale_sms` — `depends`: sale, sms; `auto_install`: True<br>`website_sale_loyalty` — `depends`: website_sale, website_links, sale_loyalty; `auto_install`: ['website_sale', 'sale_loyalty']<br>`website_sale_slides` — `depends`: website_slides, website_sale; `auto_install`: False | Excluded | — | Non-CRM sales or website features reference sales groups or use teams downstream; no additional in-scope CRM record rule or quotation handoff variant was found. |
| `sale_project`, `sale_project_margin`, `sale_timesheet` | Outside closure | `sale_project` — `depends`: sale_management, sale_service, project_account; `auto_install`: ['sale_management', 'project_account']<br>`sale_project_margin` — `depends`: sale_margin, sale_project; `auto_install`: True<br>`sale_timesheet` — `depends`: sale_project, hr_timesheet; `auto_install`: True | Excluded | — | Independent project, timesheet and margin workflows; the CRM flag and project-order link are covered under crm_sale_project. |
| `spreadsheet_dashboard_sale`, `spreadsheet_dashboard_website_sale` | Outside closure | `spreadsheet_dashboard_sale` — `depends`: spreadsheet_dashboard, sale; `auto_install`: ['sale']<br>`spreadsheet_dashboard_website_sale` — `depends`: spreadsheet_dashboard, website_sale; `auto_install`: ['website_sale'] | Excluded | — | Standalone sales or website dashboards; sales groups gate dashboards but do not reach or alter a covered CRM record. |
| `web` | Outside closure | `web` — `depends`: base; `auto_install`: True | Excluded | — | The clickbot references a CRM menu for navigation, not a CRM rule or access grant. |
| CRM automation rules | Runtime mechanism | Not applicable | Unverified | [CRM-BR-108](#crm-br-108) | CRM System Administrator: live CRM triggers, filters and bound action definitions. |
| CRM server actions | Runtime mechanism | Not applicable | Unverified | [CRM-BR-108](#crm-br-108) | CRM System Administrator: custom and active CRM server-action definitions. |
| Record recycle archive or delete | Runtime mechanism | Not applicable | Partially covered | [CRM-BR-109](#crm-br-109) | CRM System Administrator: configured CRM recycle rules and job state. |
| Contact merge foreign-key updates | Runtime mechanism | Not applicable | Covered | [CRM-BR-094](#crm-br-094) | — |
| Spreadsheet import | Runtime mechanism | Not applicable | Partially covered | [CRM-BR-005](#crm-br-005) | CRM System Administrator: customer import mappings, defaults and practices. |
| Custom or licensed add-ons outside the checkout | Runtime mechanism | Not applicable | Unverified | — | CRM System Administrator: installed module names/states and the source or specifications for custom and licensed add-ons. |

## 4. Business rules by capability

### 4.1 Lead and opportunity creation

<a id="crm-br-001"></a>
#### CRM-BR-001 — Default precedence

- **Rule:** **When** a lead or opportunity is created, **if** a field is not explicitly provided, **then** the system uses the action or context default, then the configured default, then the field's own default.
- **Exceptions:** An explicit value, including an explicit empty value, is not replaced by this defaulting step. Later CRM calculations and validity checks still apply.
- **Actor:** Sales user, importer, or integration
- **Entry point:** ORM create, default_get
- **Applicability:** Enforced by default; Configuration-dependent: ir.default and action context; crm.lead fields; CRM and ORM
- **Effects:** A configured default can change records created without a supplied value.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-001)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given a configured salesperson and a different action default, when one record omits the salesperson and one passes an explicit empty value, then the first uses the action default and the second does not. No matching existing test found in the reviewed sources.

<a id="crm-br-002"></a>
#### CRM-BR-002 — Default salesperson

- **Rule:** **When** a lead or opportunity is created, **if** no explicit, action or configured salesperson replaces the field default, **then** the current user becomes the salesperson.
- **Exceptions:** See inbound mail and chatbot for channels that start without a salesperson.
- **Actor:** Sales user
- **Entry point:** crm.lead.create
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.user_id; crm
- **Effects:** A nonempty assignee can drive the team and assignment date.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-002)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given no overriding salesperson default, when a salesperson creates a record, then that user is responsible. No matching existing test found in the reviewed sources.

<a id="crm-br-003"></a>
#### CRM-BR-003 — Default record type

- **Rule:** **When** a lead or opportunity is created outside a type-specific action, **if** no higher-priority default or explicit type applies, **then** a user with the Leads feature gets a lead and another user gets an opportunity.
- **Exceptions:** The Leads feature is not required for explicit or action-provided types; it chooses the field fallback.
- **Actor:** Sales user or integration
- **Entry point:** crm.lead.create
- **Applicability:** Enforced by default; Configuration-dependent: Leads group; crm.lead.type; crm
- **Effects:** Controls which workflow and list surface the record.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-003)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given users with and without the Leads feature, when they create without a type override, then their records get the corresponding type. No matching existing test found in the reviewed sources.

<a id="crm-br-004"></a>
#### CRM-BR-004 — Type defaults from the sales screens

- **Rule:** **When** a record is started from Leads or Pipeline, **if** no explicit type overrides the action default, **then** Leads starts a lead and Pipeline starts an opportunity.
- **Exceptions:** These are action defaults, not a server prohibition on either record type.
- **Actor:** Sales user
- **Entry point:** crm.crm_lead_all_leads; crm.crm_lead_action_pipeline
- **Applicability:** Enforced by default; Configuration-dependent: Leads group and action; crm.lead.type; crm
- **Effects:** Different defaults can coexist with the same underlying model.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-004)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an action default that differs from a user's field fallback, when the user creates from that action, then its type takes precedence unless explicitly supplied. No matching existing test found in the reviewed sources.

<a id="crm-br-005"></a>
#### CRM-BR-005 — Spreadsheet creation or update

- **Rule:** **When** a spreadsheet is imported into CRM, **if** the importer has access and the mapped rows pass CRM checks, **then** the loader creates or updates the selected CRM records from the mapped values.
- **Exceptions:** Dry runs do not persist. On creation, CRM logs selected contact or company details for records without linked customers when there is content to log.
- **Actor:** Sales user or importer
- **Entry point:** base_import.import.execute_import
- **Applicability:** Enforced by default; Configuration-dependent: installed importer and mapping; crm.lead mapped fields and chatter; base_import, crm
- **Effects:** Uses model loading rather than a bypass around CRM validation.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-005)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: CRM automation rules, custom server actions, recycle rules and import practices (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given a permitted import of a new unlinked lead with company details, when the import is committed rather than previewed, then the record and applicable creation note persist. No matching existing test found in the reviewed sources.

<a id="crm-br-006"></a>
#### CRM-BR-006 — Inbound mail creates an unassigned record

- **Rule:** **When** a new message reaches the CRM mail gateway without an existing thread route, **if** the message passes routing checks, **then** CRM uses the subject, sender and matched author to create the record without a default salesperson.
- **Exceptions:** The title becomes “No Subject” if empty; a supported message priority may be set. Alias values override the message-derived values and may supply an assignee. A team leader can be assigned afterward under the separate fallback rule.
- **Actor:** External sender
- **Entry point:** crm.lead.message_new
- **Applicability:** Enforced by default; Configuration-dependent: CRM alias and routing; crm.lead name, email_from, partner_id, priority, user_id; crm, mail
- **Effects:** An inbound message is retained on the new lead thread.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-006)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a valid message to a CRM alias with no assignee override, when a new record is created, then the gateway user is not assigned by default. No matching existing test found in the reviewed sources.

<a id="crm-br-007"></a>
#### CRM-BR-007 — Team inbox determines the type

- **Rule:** **When** a sales team's email alias is configured, **if** the team uses leads or opportunities, **then** new alias-routed records are directed to that team and default to a lead only if the configuring user has the Leads feature and the team uses leads.
- **Exceptions:** An existing team with neither feature has its alias name cleared by this path. A team that fails the lead conditions defaults to opportunity.
- **Actor:** Sales administrator or external sender
- **Entry point:** crm.team._alias_get_creation_values
- **Applicability:** Enforced by default; Configuration-dependent: team alias and Leads group; mail.alias alias_defaults and crm.lead type, team_id; crm
- **Effects:** Inbox submissions enter the configured team's workflow.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-007)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a team using leads but an alias configuration context without the Leads feature, when the defaults are built, then the type is opportunity. Existing test evidence: addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_team_alias_helper::L785-L856.

<a id="crm-br-008"></a>
#### CRM-BR-008 — Website form creation

- **Rule:** **When** a visitor submits a form that targets CRM, **if** the website form is available and the submission is accepted, **then** CRM creates a lead or opportunity using the submitted or website-default team and salesperson.
- **Exceptions:** A selected team's Leads setting decides type; with no team, the user's Leads group decides. The form builder creates with elevated access only after the website form accepts the submission. The form supplies the Website medium as a fallback; company and language derive from website and request context where not supplied. Submitted email and phone are dropped if a customer is already supplied.
- **Actor:** Website visitor
- **Entry point:** website.form /website/form and website_form_input_filter
- **Applicability:** Optional or inactive branch; Configuration-dependent: published CRM form; crm.lead type, team_id, user_id, company_id, lang_id, medium_id; website, website_crm
- **Effects:** The resulting record can be associated with a website visitor.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-008)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a published CRM form with a default team that does not use leads, when a visitor submits without a team, then the record is an opportunity for that default team. No matching existing test found in the reviewed sources.

<a id="crm-br-009"></a>
#### CRM-BR-009 — Chatbot creation

- **Rule:** **When** a conversation reaches a configured Create Lead step, **if** the step runs on the conversation, **then** it creates a CRM record with the chat history, no initial salesperson, and the configured team's lead or opportunity type.
- **Exceptions:** An incompatible team company is dropped; without a team, normal type defaults apply. Public visitors contribute email and phone; signed-in users can supply a linked contact and update that contact from collected values.
- **Actor:** Chatbot and visitor
- **Entry point:** chatbot.script.step._process_step_create_lead
- **Applicability:** Optional or inactive branch; Configuration-dependent: chatbot Create Lead step; crm.lead origin_channel_id, description, team_id, user_id, type, partner_id; crm_livechat
- **Effects:** The chat is linked and team leader fallback can run afterward.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-009)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given an opportunity-only team on a Create Lead step, when the visitor reaches it, then an opportunity carries the conversation and starts without an explicit assignee. Existing test evidence: addons/crm_livechat/tests/test_chatbot_lead.py::CrmChatbotCase.test_chatbot_create_lead_public_user::L9-L23; addons/crm_livechat/tests/test_chatbot_lead.py::CrmChatbotCase.test_chatbot_create_lead_company::L43-L76.

<a id="crm-br-010"></a>
#### CRM-BR-010 — Operator creates a record from live chat

- **Rule:** **When** an operator runs the lead command in a live chat, **if** the command includes a title, **then** the system creates a CRM record connected to the conversation using the command's name and chat context.
- **Exceptions:** The operator path is not the configured chatbot step. The chat history supplies context, and signed-in and anonymous visitors may supply different contact information.
- **Actor:** Live chat operator
- **Entry point:** discuss.channel.execute_command_lead
- **Applicability:** Optional or inactive branch; Configuration-dependent: enabled live chat channel; crm.lead name, origin_channel_id, description, partner_id; crm_livechat
- **Effects:** The chat receives a reference to the created record.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-010)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a live chat and no chatbot Create Lead step, when the operator runs a valid lead command, then a CRM record is still created. Existing test evidence: addons/crm_livechat/tests/test_crm_lead.py::TestLivechatLead.test_crm_lead_creation_guest::L27-L64.

<a id="crm-br-011"></a>
#### CRM-BR-011 — Website chat links visitor attribution

- **Rule:** **When** a chatbot step or operator command creates a CRM record from website chat, **if** the channel has a website visitor, **then** the resulting record is linked to the website visitor.
- **Exceptions:** Chat without a website visitor does not gain that link.
- **Actor:** Website chat operator or chatbot
- **Entry point:** chatbot lead values and discuss.channel visitor conversion
- **Applicability:** Optional or inactive branch; Configuration-dependent: website live chat channel; crm.lead.visitor_ids; website_crm_livechat
- **Effects:** The record can be reached from the visitor's history.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-011)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given chat channels with and without a website visitor, when a record is created from each, then only the website visitor is linked. No matching existing test found in the reviewed sources.

<a id="crm-br-012"></a>
#### CRM-BR-012 — Survey answer creates an opportunity

- **Rule:** **When** a survey response is completed, **if** at least one selected answer is marked to generate a lead, **then** CRM creates an opportunity using the survey defaults and response data.
- **Exceptions:** Several qualifying answers on one response do not create one opportunity per answer. The rule sets opportunity regardless of the Leads feature.
- **Actor:** Survey respondent
- **Entry point:** survey.user_input._mark_done and _create_leads_from_generative_answers
- **Applicability:** Optional or inactive branch; Configuration-dependent: qualifying survey answer option; crm.lead type, survey attribution, team_id, user_id and contact details; survey_crm
- **Effects:** A link to the new record is stored on the response.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-012)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given two otherwise identical responses, when only one selects an answer that generates a lead, then that response creates an opportunity and the other does not. Existing test evidence: addons/survey_crm/tests/test_survey_crm.py::TestSurveyCrm.test_survey_with_lead_generation_logged_in::L127-L134; addons/survey_crm/tests/test_survey_crm.py::TestSurveyCrm.test_survey_with_lead_generation_public::L136-L142.

<a id="crm-br-013"></a>
#### CRM-BR-013 — Event registration lead rules

- **Rule:** **When** an event registration reaches a configured creation or confirmation trigger, **if** an applicable active rule matches the registration, **then** CRM creates or groups records using the rule's lead type, team and salesperson.
- **Exceptions:** Rules can work per attendee or group registrations by order or customer depending on rule and installed extensions; an event can also queue generation for existing registrations.
- **Actor:** Event attendee, organizer or job
- **Entry point:** event.registration and event.lead.rule
- **Applicability:** Optional or inactive branch; Configuration-dependent: active event lead rule; crm.lead and event.registration links; event_crm, event_crm_sale
- **Effects:** Rules affect the records sales teams receive and the registration links on them.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-013)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager); Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given a rule restricted to confirmed registrations, when an otherwise matching registration is created but unconfirmed, then it does not enter that confirmation branch yet. Existing test evidence: addons/event_crm/tests/test_event_crm_flow.py::TestEventCrmFlow.test_event_crm_trigger_done::L204-L222.

<a id="crm-br-014"></a>
#### CRM-BR-014 — Event context from website registration

- **Rule:** **When** an event rule creates a CRM record for a website registration, **if** the website event extension supplies extra registration details, **then** the resulting record carries website registration answers or attribution provided by that extension.
- **Exceptions:** The registration still needs to meet the event lead rule.
- **Actor:** Event attendee
- **Entry point:** event.registration._get_lead_values
- **Applicability:** Optional or inactive branch; Configuration-dependent: active rule and website event registration; crm.lead description and attribution; website_event_crm
- **Effects:** Sales can see information collected at registration.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-014)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a qualifying web registration with question answers, when it generates a CRM record, then those answers can be included in the record description. No matching existing test found in the reviewed sources.

<a id="crm-br-015"></a>
#### CRM-BR-015 — Existing event lead follows changed registration

- **Rule:** **When** an event registration linked to a CRM record changes, **if** tracked registration information affects that record, **then** the event extension refreshes registration-derived data and links.
- **Exceptions:** The update considers the linked registrations and values already on the lead rather than treating a registration edit as a universal overwrite.
- **Actor:** Event organizer or importer
- **Entry point:** event.registration.write
- **Applicability:** Optional or inactive branch; Configuration-dependent: event lead rule and linked registrations; CRM event-linked lead fields and registration links; event_crm
- **Effects:** Lead contact and description can change without a CRM form edit.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-015)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a linked event lead still using the old registration value, when that tracked value changes, then the derived lead data is refreshed. Existing test evidence: addons/event_crm/tests/test_event_crm_flow.py::TestEventCrmFlow.test_event_crm_flow_batch_update::L106-L142.

<a id="crm-br-016"></a>
#### CRM-BR-016 — Mail plug-in creation

- **Rule:** **When** a mail plug-in user selects Create Lead, **if** the user can create CRM records and sends the required values, **then** the plug-in creates a CRM record with the submitted contact and message information.
- **Exceptions:** The plug-in does not grant create rights; submitted attachments may also be stored against the record.
- **Actor:** Mail plug-in user
- **Entry point:** crm_lead_create
- **Applicability:** Optional or inactive branch; Configuration-dependent: installed and configured plug-in; crm.lead name, partner_id, description and attachments; crm_mail_plugin
- **Effects:** Mail content can enter CRM outside the gateway.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-016)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner); Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a plug-in user without CRM create permission, when they try to create a record, then the endpoint does not grant the missing right. No matching existing test found in the reviewed sources.

<a id="crm-br-017"></a>
#### CRM-BR-017 — Lead mining imports returned prospects

- **Rule:** **When** a lead mining request is fulfilled, **if** the external service supplies prospect data, **then** CRM creates records from the returned data using the request's team, salesperson and tags.
- **Exceptions:** The code defines how to map returned results, not which prospects the service will return.
- **Actor:** Lead mining requester and external service
- **Entry point:** crm.iap.lead.mining.request._create_leads_from_response
- **Applicability:** Optional or inactive branch; Configuration-dependent: submitted lead mining request; crm.lead mining request, team, assignee, type and tags; crm_iap_mine
- **Effects:** Generated leads remain linked to the request.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-017)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a mining response without prospect rows, when it is processed, then it cannot create a CRM record from a missing row. No matching existing test found in the reviewed sources.

<a id="crm-br-018"></a>
#### CRM-BR-018 — Website visit generates a prospect

- **Rule:** **When** the visit generation job processes tracked visits, **if** an active reveal rule matches and the service returns a qualifying result, **then** the result becomes a CRM record with the reveal rule's routing and prospect values.
- **Exceptions:** Tracking and a matched visit do not by themselves guarantee a service match. Later visitor form submissions can add a customer or merge according to their own path.
- **Actor:** Scheduled job and external service
- **Entry point:** crm.reveal.rule._process_lead_generation
- **Applicability:** Optional or inactive branch; Configuration-dependent: active website reveal rules and job; crm.lead creation, tracking, team and assignee; website_crm_iap_reveal
- **Effects:** Website activity can become a lead without a submitted form.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-018)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager); Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator); Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given two tracked visits and only one qualifying service result, when the job processes them, then only the qualifying result can create a record. No matching existing test found in the reviewed sources.

<a id="crm-br-019"></a>
#### CRM-BR-019 — External prospect and enrichment results

- **Rule:** **When** a configured enrichment, mining or reveal request is sent, **if** more data or prospects must come from the external service, **then** the actual records or field values returned depend on the service response.
- **Exceptions:** The checkout shows request and response handling, not customer service results, credit balance or response history.
- **Actor:** External service and CRM requester
- **Entry point:** IAP enrich, mining and reveal requests
- **Applicability:** Optional or inactive branch; Configuration-dependent: external service and configured request; crm.lead enrichment and prospect values; crm_iap_enrich, crm_iap_mine, website_crm_iap_reveal
- **Effects:** A failed or empty response can leave the expected data unavailable.
- **Evidence status:** Unverified
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-019)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a request that returns no prospect, when the response is processed, then no prospect row is available to create a record. No matching existing test found in the reviewed sources.

<a id="crm-br-020"></a>
#### CRM-BR-020 — Partner portal creates its own opportunity

- **Rule:** **When** a graded partner submits the new opportunity form, **if** the caller or commercial contact has a grade and title, contact name and description are present, **then** CRM creates a record assigned to the commercial partner and then invokes salesperson assignment and conversion.
- **Exceptions:** Without a grade it denies access; missing required input returns a validation error. If the configured tag exists, it marks the opportunity as the partner's own.
- **Actor:** Graded portal partner
- **Entry point:** crm.lead.create_opp_portal
- **Applicability:** Optional or inactive branch; Configuration-dependent: graded partner with portal access; crm.lead name, description, contact_name, partner_assigned_id, priority, tag_ids; website_crm_partner_assign
- **Effects:** The record is attributed to the partner and may use the partner's salesperson.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-020)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a graded partner and a complete form, when submitted, then a record is linked to the commercial partner; remove the title and no record is created. Existing test evidence: addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_lead_creation::L171-L182.

<a id="crm-br-021"></a>
#### CRM-BR-021 — Copy retains type and team but drops an inactive salesperson

- **Rule:** **When** a CRM record is duplicated, **if** the source has an inactive salesperson or the user lacks the recurring revenue feature, **then** the copy omits the inactive salesperson or clears the recurring revenue data respectively.
- **Exceptions:** By default the source type and team are copied. The assignment date is initialized for an opportunity whose source salesperson is active.
- **Actor:** Sales user
- **Entry point:** crm.lead.copy_data
- **Applicability:** Enforced by default; Configuration-dependent: recurring revenue group; crm.lead type, team_id, user_id, date_open, recurring_revenue and recurring_plan; crm
- **Effects:** The duplicated record can have different ownership or revenue settings than the source.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-021)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which non-marketing inputs should create a CRM record, and how should type, ownership and defaults be selected? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an opportunity assigned to an inactive user, when it is duplicated, then the new record is not assigned to that inactive user. No matching existing test found in the reviewed sources.

<a id="crm-br-022"></a>
#### CRM-BR-022 — Known form or previously revealed visit suppresses repeat reveal

- **Rule:** **When** pending website visits are cleaned before lead generation, **if** a recent CRM record already carries the same tracked address, **then** the pending reveal entries for that address are removed instead of generating another CRM record from them.
- **Exceptions:** The website form supplies the tracked address to the record; absence of an eligible prior record leaves the visit available for the normal reveal process.
- **Actor:** Website visitor or generation job
- **Entry point:** _handle_website_form → crm.reveal.rule._unlink_unrelevant_reveal_view
- **Applicability:** Optional or inactive branch; Configuration-dependent: active reveal rules and website form; crm.lead.reveal_ip and crm.reveal.view; website_crm_iap_reveal
- **Effects:** Existing form submissions can suppress another generation path.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-022)
- **Migration decision:** Pending review
- **Owner role:** Marketing Operations Manager
- **Question to resolve:** Which marketing interactions should create or update a CRM record, and what should happen when the channel lacks a qualifying response? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager); Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given a qualifying prior form lead with the tracked address, when pending reveal entries for that address are cleaned, then those entries are removed. No matching existing test found in the reviewed sources.

### 4.2 Stage transitions

<a id="crm-br-023"></a>
#### CRM-BR-023 — Initial and replacement stage

- **Rule:** **When** a record's team or type triggers a stage recomputation, **if** the record has no stage or its team is excluded from its current team-specific stage, **then** CRM selects the first eligible unfolded stage by sequence and then record ID.
- **Exceptions:** Stages shared by all teams are eligible. Changing the team is not a blanket reset of a compatible stage. Shipped stages are New, Qualified, Proposition and Won.
- **Actor:** Sales user or CRM process
- **Entry point:** crm.lead._compute_stage_id and _stage_find
- **Applicability:** Enforced by default; Configuration-dependent: installed stage and team records; crm.lead.stage_id and crm.stage fold, sequence, team_ids; crm
- **Effects:** The stage can change even without a direct stage edit.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-023)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which stages can records enter, who can change them, and what should a change to the Won flag do? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a lead in a stage specific to Team A, when the record moves to Team B, then a compatible unfolded stage replaces it; a shared stage can remain. No matching existing test found in the reviewed sources.

<a id="crm-br-024"></a>
#### CRM-BR-024 — Lead form hides the stage control

- **Rule:** **When** a user opens the CRM form, **if** the record type is lead, **then** the form hides the stage bar.
- **Exceptions:** The model still has a stage field and can compute or write it.
- **Actor:** Sales user
- **Entry point:** CRM lead and opportunity form header
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead type and stage_id; crm
- **Effects:** The lead form does not provide that manual stage control.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-024)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which stages can records enter, who can change them, and what should a change to the Won flag do?
- **Characterization scenario:** Proposed, unexecuted: Given a lead and an active opportunity, when their forms open, then only the opportunity shows the stage bar. No matching existing test found in the reviewed sources.

<a id="crm-br-025"></a>
#### CRM-BR-025 — Lost or archived opportunities have a read-only stage bar

- **Rule:** **When** a user opens the opportunity form, **if** the record is lost or inactive, **then** the stage bar cannot be changed through that control.
- **Exceptions:** This does not restrict other entry points, including existing server methods.
- **Actor:** Sales user
- **Entry point:** CRM opportunity form status bar
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead stage_id, won_status, active; crm
- **Effects:** The form does not allow a stage change through this control.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-025)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which stages can records enter, who can change them, and what should a change to the Won flag do?
- **Characterization scenario:** Proposed, unexecuted: Given an archived opportunity, when the user opens the form, then its stage bar is read-only. No matching existing test found in the reviewed sources.

<a id="crm-br-026"></a>
#### CRM-BR-026 — Direct stage updates use server rules

- **Rule:** **When** a caller writes the stage field, **if** ordinary model access and applicable validations allow the write, **then** the server processes the stage change even for a lead or an archived opportunity.
- **Exceptions:** The form-only visibility and edit restrictions are not repeated in the generic write. A Won destination has its own outcome and probability checks.
- **Actor:** Authorized user or integration
- **Entry point:** crm.lead.write
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.stage_id; crm
- **Effects:** A real change stamps the last stage update; in a batch that test is evaluated across the set.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-026)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which stages can records enter, who can change them, and what should a change to the Won flag do? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given write access and an archived opportunity, when a valid non-Won stage is written directly, then the form's read-only bar does not prevent the server update. No matching existing test found in the reviewed sources.

<a id="crm-br-027"></a>
#### CRM-BR-027 — Marking a stage as Won fixes its records at 100 percent

- **Rule:** **When** a stage is edited, **if** the Won flag is written true, **then** CRM sets both probabilities to 100 on the records found in the stage.
- **Exceptions:** The search obeys its environment's record access and active filter; this is not the same as moving a record to Won and does not explicitly reactivate archived records.
- **Actor:** Stage administrator
- **Entry point:** crm.stage.write
- **Applicability:** Enforced by default; Configuration-dependent: stage Won configuration; crm.stage.is_won and crm.lead probability, automated_probability; crm
- **Effects:** Matching records can become Won without a stage move.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-027)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which stages can records enter, who can change them, and what should a change to the Won flag do? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a stage with active records and the normal active filter, when the administrator marks it Won, then the records found in it receive 100 percent in both probability fields. No matching existing test found in the reviewed sources.

<a id="crm-br-028"></a>
#### CRM-BR-028 — Unmarking a Won stage recomputes scores

- **Rule:** **When** a stage is edited, **if** its Won flag is written false, **then** CRM asks scoring to recompute probabilities for the records found in that stage.
- **Exceptions:** The displayed value changes only on active automatic followers when an estimate is returned. A record at 100 without a Won stage is not Won.
- **Actor:** Stage administrator
- **Entry point:** crm.stage.write and crm.lead._compute_probabilities
- **Applicability:** Enforced by default; Configuration-dependent: stage Won configuration and scoring history; crm.stage.is_won and crm.lead probability, automated_probability; crm
- **Effects:** Status and live expectations can change without moving the records.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-028)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which stages can records enter, who can change them, and what should a change to the Won flag do? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager); Closed-deal history and the scoring frequency table (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given records following the score and records with a manual override, when their stage is unmarked and scoring returns a value, then only the active followers adopt it as displayed probability. No matching existing test found in the reviewed sources.

<a id="crm-br-029"></a>
#### CRM-BR-029 — Partner changes a stage from the portal

- **Rule:** **When** a partner submits a stage change, **if** the portal write authorization check succeeds, **then** the server writes the requested stage with elevated rights and applies ordinary CRM stage effects.
- **Exceptions:** The method itself does not repeat the back-office form's stage bar restrictions. Unauthorized callers do not get the elevated write.
- **Actor:** Authorized partner portal user
- **Entry point:** crm.lead.update_stage_from_portal
- **Applicability:** Optional or inactive branch; Configuration-dependent: assigned portal partner; crm.lead.stage_id; website_crm_partner_assign, crm
- **Effects:** Won effects can run through the common write path.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-029)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which stages can records enter, who can change them, and what should a change to the Won flag do? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given an authorized assigned partner and an unrelated partner, when each submits the same valid stage change, then only the authorized call reaches the write. No matching existing test found in the reviewed sources.

### 4.3 Won and lost outcomes

<a id="crm-br-030"></a>
#### CRM-BR-030 — Won button availability

- **Rule:** **When** the opportunity form is displayed, **if** the opportunity is active and not already Won, **then** the Won button is available.
- **Exceptions:** The form hides it for a lead, an inactive opportunity or a Won opportunity. The public server action has no equivalent form gate.
- **Actor:** Sales user
- **Entry point:** Won button and action_set_won_rainbowman
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead type, active, won_status; crm
- **Effects:** UI eligibility is narrower than the server action.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-030)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes?
- **Characterization scenario:** Proposed, unexecuted: Given a lead and an active pending opportunity, when both forms are opened, then only the opportunity shows the Won button. No matching existing test found in the reviewed sources.

<a id="crm-br-031"></a>
#### CRM-BR-031 — Won action chooses a stage

- **Rule:** **When** the Won action is called, **if** no further condition applies, **then** CRM reactivates the record and writes 100 percent with the first eligible Won stage after its current stage or the last eligible Won stage at or before it.
- **Exceptions:** Eligible stages are shared stages and stages for any team on the selected records. If no Won stage is eligible, the stage is cleared and 100 percent still leaves the record pending.
- **Actor:** Sales user or CRM caller
- **Entry point:** action_set_won_rainbowman → action_set_won → _stage_find
- **Applicability:** Enforced by default; Configuration-dependent: stage and team setup; crm.lead active, probability, stage_id, team_id; crm; Policy intent unresolved
- **Effects:** Real movement into Won invokes the Won-stage write; clearing the stage does not.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-031); conflicting wording and the evidence needed to resolve intent are noted in the appendix.
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given eligible Won stages on both sides of the current sequence, when Won is called, then the next higher is preferred; if no Won stage is eligible, the record is pending at 100 percent. Existing test evidence: addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_stages::L577-L579.

<a id="crm-br-032"></a>
#### CRM-BR-032 — Moving into Won activates and closes

- **Rule:** **When** the stage is changed by a CRM write, **if** the destination stage is Won, **then** the record becomes active with both probabilities at 100 percent and a close date.
- **Exceptions:** A move between Won stages keeps the previous close date. The assignment is a server effect and can override values in the same write.
- **Actor:** Sales user or CRM process
- **Entry point:** crm.lead.write
- **Applicability:** Enforced by default; Configuration-dependent: Won stage setup; crm.lead stage_id, active, probability, automated_probability, date_closed; crm
- **Effects:** Entry into Won may update scoring history and notify subscribers.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-032)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given an archived record in a non-Won stage, when it is moved into a Won stage, then it activates with both probabilities at 100 and a close date; moving to another Won stage preserves that date. Existing test evidence: addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_date_closed::L261-L306.

<a id="crm-br-033"></a>
#### CRM-BR-033 — Creation directly in Won sets a close date

- **Rule:** **When** a record is created, **if** its initial stage is Won and it has no close date, **then** CRM sets the close date to the current time.
- **Exceptions:** A supplied close date is not replaced by that post-create step. The Won probability check remains applicable.
- **Actor:** Sales user or integration
- **Entry point:** crm.lead.create
- **Applicability:** Enforced by default; Configuration-dependent: Won stage setup; crm.lead stage_id and date_closed; crm
- **Effects:** Scoring history observes the resulting status.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-033)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a valid record created directly in a Won stage without a close date, when creation finishes, then the record has a close date. Existing test evidence: addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_date_closed::L261-L283.

<a id="crm-br-034"></a>
#### CRM-BR-034 — Won stages require 100 percent

- **Rule:** **When** the CRM model validates a participating stage or probability change, **if** the stage is Won and the displayed probability differs from 100, **then** CRM rejects the write and instructs the user to move the record to another stage before marking it Lost.
- **Exceptions:** This is a model constraint on stage and probability, not a blanket check on unrelated writes. ORM create, write and stored recomputations validate participating fields; direct SQL does not execute the Python guard.
- **Actor:** Sales user or integration
- **Entry point:** crm.lead._check_won_validity
- **Applicability:** Enforced by default; Configuration-dependent: Won stage setup; crm.lead.stage_id and probability; crm and ORM
- **Effects:** It also prevents setting a Won-stage record to zero using the Lost action.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-034)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a Won-stage record, when a caller writes probability zero, then validation rejects it; move to a non-Won stage first and the Won-specific rule no longer applies. Existing test evidence: addons/crm/tests/test_crm_pls.py::TestCrmPlsSides.test_won_lost_validity::L740-L798.

<a id="crm-br-035"></a>
#### CRM-BR-035 — Computed Won, Lost or pending status

- **Rule:** **When** CRM recalculates status, **if** no further condition applies, **then** a record is Won at 100 percent in a Won stage, Lost if otherwise inactive at zero, and pending in other cases.
- **Exceptions:** Archiving alone is not always a loss. An active record at zero is pending; an active record at 100 outside a Won stage is also pending.
- **Actor:** Sales user or CRM process
- **Entry point:** crm.lead._compute_won_status
- **Applicability:** Enforced by default; Configuration-dependent: stage Won configuration; crm.lead won_status, stage_id, active, probability and crm.stage.is_won; crm; Policy intent unresolved
- **Effects:** The displayed outcome drives action visibility, scoring and notices.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-035); conflicting wording and the evidence needed to resolve intent are noted in the appendix.
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a non-Won stage and an active record at 100, when status is computed, then it stays pending; an inactive non-Won record at zero is Lost. Existing test evidence: addons/crm/tests/test_crm_pls.py::TestCrmPlsSides.test_won_lost_validity::L740-L798.

<a id="crm-br-036"></a>
#### CRM-BR-036 — Lost form gate

- **Rule:** **When** the opportunity form is displayed, **if** the opportunity is active and pending, **then** the Lost button is available.
- **Exceptions:** The opportunity list's Lost action does not repeat this record-level condition.
- **Actor:** Sales user
- **Entry point:** CRM opportunity form and list Lost actions
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead active and won_status; crm
- **Effects:** The form avoids offering a Won record to the Lost wizard.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-036)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes?
- **Characterization scenario:** Proposed, unexecuted: Given a Won opportunity, when comparing its form and the opportunity list, then the form hides Lost while the list action has no matching predicate. No matching existing test found in the reviewed sources.

<a id="crm-br-037"></a>
#### CRM-BR-037 — Marking Lost archives at zero

- **Rule:** **When** the Lost wizard is confirmed or the server Lost action is called, **if** the record is not in a Won stage, **then** CRM archives the record and sets both probabilities to zero.
- **Exceptions:** Reason is optional; a supplied reason is written, and nonempty wizard feedback is logged. A Won-stage record is rejected by the separate probability constraint.
- **Actor:** Sales user
- **Entry point:** crm.lead.lost.action_lost_reason_apply → action_set_lost
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead active, probability, automated_probability, lost_reason_id; crm
- **Effects:** An explicit loss can update scoring history and notify subscribers.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-037)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes?
- **Characterization scenario:** Proposed, unexecuted: Given an active pending opportunity with no reason selected, when Lost is confirmed, then it archives at zero; the same server action on a Won-stage opportunity is rejected. Existing test evidence: addons/crm/tests/test_crm_pls.py::TestLeadLost.test_lead_lost::L874-L943; addons/crm/tests/test_crm_pls.py::TestCrmPlsSides.test_won_lost_validity::L740-L798.

<a id="crm-br-038"></a>
#### CRM-BR-038 — Unarchive and Restore diverge

- **Rule:** **When** an archived record is reactivated, **if** it is processed through the CRM unarchive or Restore action, **then** unarchive clears the lost reason and asks scoring to recalculate, while Restore also copies the automatic estimate into the displayed probability.
- **Exceptions:** An ordinary unarchive need not reset a manual override. Restore performs the copy even if the record was already active.
- **Actor:** Sales user or CRM action
- **Entry point:** crm.lead.action_unarchive and action_restore
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead active, lost_reason_id, probability and automated_probability; crm
- **Effects:** Restored records can reenter the pipeline and use the automated estimate.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-038)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Closed-deal history and the scoring frequency table (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a Lost record with a retained automatic estimate, when Restore is used rather than a plain unarchive, then the displayed probability is explicitly aligned with the estimate. Existing test evidence: addons/crm/tests/test_crm_pls.py::TestLeadLost.test_lead_lost::L874-L943.

<a id="crm-br-039"></a>
#### CRM-BR-039 — Mail-linked route marks Won

- **Rule:** **When** a signed-in caller uses the mark-Won route, **if** the CRM record and link check succeed, **then** CRM delegates to the Won action and redirects.
- **Exceptions:** This route is separate from the form gate. Failed checks or action errors take the redirect/fallback path. No use of these routes is established by the checkout.
- **Actor:** Signed-in recipient
- **Entry point:** /lead/case_mark_won
- **Applicability:** Optional or inactive branch; Configuration-dependent: usable CRM mail link; crm.lead Won outcome; crm and mail
- **Effects:** Uses the same stage choice as the public Won action.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-039)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a checked link for an existing record, when the Won route succeeds, then the Won action runs; a failed check does not enter the action branch. No matching existing test found in the reviewed sources.

<a id="crm-br-040"></a>
#### CRM-BR-040 — Mail-linked route marks Lost directly

- **Rule:** **When** a signed-in caller uses the mark-Lost route, **if** the CRM record and link check succeed, **then** CRM calls the Lost action without a Lost wizard.
- **Exceptions:** It does not collect a reason or feedback. Failed checks or action errors take the redirect/fallback path. Customer use was not supplied.
- **Actor:** Signed-in recipient
- **Entry point:** /lead/case_mark_lost
- **Applicability:** Optional or inactive branch; Configuration-dependent: usable CRM mail link; crm.lead Lost outcome; crm and mail
- **Effects:** The same Won-stage guard can refuse the loss.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-040)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a checked link for an eligible CRM record, when the Lost route succeeds, then the loss occurs without asking for a reason. No matching existing test found in the reviewed sources.

<a id="crm-br-041"></a>
#### CRM-BR-041 — Digest Won indicator uses 100 percent and close date

- **Rule:** **When** a sales digest calculates Opportunities Won, **if** the digest KPI is enabled for an eligible sales recipient, **then** it counts opportunities at 100 percent with a close date in the reporting period.
- **Exceptions:** The KPI domain does not repeat the CRM status rule's Won-stage test. An opportunity at 100 percent in a non-Won stage can contribute to the digest while its pipeline status is pending.
- **Actor:** Sales digest recipient
- **Entry point:** digest.digest._compute_kpi_crm_opportunities_won_value
- **Applicability:** Enforced by default; Configuration-dependent: CRM digest KPI and salesperson group; crm.lead type, probability, date_closed and digest KPI; crm and digest; Policy intent unresolved
- **Effects:** The digest may disagree with a count of records actually in Won stages.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-041)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should qualify as Won or Lost, and which actions should set, restore or report those outcomes? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a pending opportunity at 100 percent with a qualifying close date, when the digest counts the KPI, then the KPI domain includes it despite the pending pipeline status. No matching existing test found in the reviewed sources.

### 4.4 Assignment and reassignment

<a id="crm-br-042"></a>
#### CRM-BR-042 — Salesperson and record type drive team selection

- **Rule:** **When** the salesperson or record type changes, **if** a salesperson is set but is not a member or leader of the current team, **then** CRM looks for a replacement team using membership, leadership, the record type and compatible companies.
- **Exceptions:** The preference is a matching membership or leadership team, then any such team, then the context team, then company-compatible teams with a matching CRM type preferred. Clearing the salesperson does not recalculate the team in this method.
- **Actor:** Sales user or CRM process
- **Entry point:** crm.lead._compute_team_id → crm.team._get_default_team_id
- **Applicability:** Enforced by default; Configuration-dependent: team membership and context; crm.lead user_id, team_id and type; sales_team, crm
- **Effects:** A change of team can in turn change the stage or company.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-042)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a salesperson already on the lead's team, when their assignment is set, then the team can remain; moving to a nonmember can select a different team. No matching existing test found in the reviewed sources.

<a id="crm-br-043"></a>
#### CRM-BR-043 — Company follows compatible team, salesperson or customer

- **Rule:** **When** CRM recomputes the record's company, **if** its company is missing or the current company is inconsistent with the record relationships, **then** CRM proposes the team's company first, then an available salesperson company, then the customer's company.
- **Exceptions:** A team without a company and no assignee can invalidate the prior company. A record with no qualifying relationships can remain company-less.
- **Actor:** Sales user or CRM process
- **Entry point:** crm.lead._compute_company_id
- **Applicability:** Enforced by default; Configuration-dependent: company and team membership; crm.lead company_id, team_id, user_id, partner_id; crm
- **Effects:** Company also scopes record access and affects displayed currency.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-043)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a team in an allowed company and no retained company on the record, when the team is set, then the team company is proposed. No matching existing test found in the reviewed sources.

<a id="crm-br-044"></a>
#### CRM-BR-044 — Company consistency is enforced on assignment

- **Rule:** **When** a CRM record is saved, **if** a company-checked relationship is incompatible with the record's company, **then** the ORM refuses the incompatible relationship.
- **Exceptions:** This is separate from both access domains and the form's internal-user selector. Fields marked for company checking include the salesperson and customer; computed company may be corrected before a guard rejects a mismatch.
- **Actor:** Sales user or integration
- **Entry point:** ORM create/write on crm.lead
- **Applicability:** Enforced by default; Configuration-dependent: allowed companies; crm.lead company_id and company-checked relationships; crm and ORM
- **Effects:** An incompatible assignment cannot be persisted by an ordinary checked save.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-044)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a CRM record whose company remains incompatible with the new salesperson's companies, when the checked change is saved, then the ORM rejects it. No matching existing test found in the reviewed sources.

<a id="crm-br-045"></a>
#### CRM-BR-045 — Salesperson selector lists internal users

- **Rule:** **When** a sales user selects the salesperson in the CRM form, **if** the salesperson field domain is applied, **then** the selector offers internal users.
- **Exceptions:** The string domain is a screen selection filter, not the server's company check or an automatic assignment quota.
- **Actor:** Sales user
- **Entry point:** crm.lead.user_id field domain
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.user_id; crm and ORM
- **Effects:** The ordinary picker excludes shared or portal users.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-045)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a shared user and an internal user, when the salesperson picker is opened, then only the internal user is eligible by this filter. No matching existing test found in the reviewed sources.

<a id="crm-br-046"></a>
#### CRM-BR-046 — Manual assignment stamps the assignment date

- **Rule:** **When** a caller sets or clears the salesperson, **if** the salesperson is cleared or at least one record in the written batch changes assignee, **then** CRM clears the assignment date on removal or stamps it on assignment.
- **Exceptions:** No rotation capacity or team pause is consulted here. The form's user filter and the server's access and company checks still apply.
- **Actor:** Sales user or authorized integration
- **Entry point:** crm.lead.write
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead user_id and date_open; crm
- **Effects:** Assignment date affects the pool of records eligible for automatic rotation.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-046)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a salesperson who is out of rotation, when an authorized user manually assigns that salesperson, then the capacity is ignored and the assignment date is set. No matching existing test found in the reviewed sources.

<a id="crm-br-047"></a>
#### CRM-BR-047 — Sales team membership restrictions

- **Rule:** **When** a team membership is created or reactivated, **if** the team and user meet the company and uniqueness checks, **then** CRM accepts the membership and, in single-team mode, archives the user’s active memberships in other teams.
- **Exceptions:** A duplicate active membership in the same team is checked even in multi-team mode. Company incompatibility blocks the membership. Direct edits to user or team are not the same as creating or reactivating a membership.
- **Actor:** Sales administrator
- **Entry point:** crm.team.member constraints
- **Applicability:** Enforced by default; Configuration-dependent: Sales Teams multi-membership setting; crm.team.member user_id, crm_team_id, active; sales_team
- **Effects:** The eligible rotation pool follows retained memberships.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-047)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given multi-team membership off, when a user active on one team is added to another, then the first team membership is archived. No matching existing test found in the reviewed sources.

<a id="crm-br-048"></a>
#### CRM-BR-048 — Team leader fallback for mail and chatbot

- **Rule:** **When** an email or chatbot record is created, **if** rule-based assignment is off, the record has no salesperson, and its team has a leader, **then** the team leader becomes the salesperson.
- **Exceptions:** Rule-based assignment on, no team, or no leader leaves this fallback inactive. It does not replace a supplied salesperson.
- **Actor:** CRM gateway or chatbot
- **Entry point:** _assign_userless_lead_in_team
- **Applicability:** Enforced by default; Configuration-dependent: disabled rule-based assignment and configured leader; crm.lead user_id and team_id; crm, crm_livechat
- **Effects:** The assignment is noted in the record's chatter.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-048)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager); Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given an unassigned alias record on a team with a leader, when assignment rules are off, then the leader is assigned; turn rules on and this fallback does not assign. No matching existing test found in the reviewed sources.

<a id="crm-br-049"></a>
#### CRM-BR-049 — Scheduled assignment skips paused teams

- **Rule:** **When** the automatic assignment job runs, **if** it is enabled and a team is not paused and uses leads or opportunities, **then** the team enters the allocation and rotation run.
- **Exceptions:** The job ships inactive and runs as the system user when enabled. The scheduled team allocation uses the default seven-day limit. A direct team action is different.
- **Actor:** Scheduled job
- **Entry point:** crm.ir_cron_crm_lead_assign → _cron_assign_leads
- **Applicability:** Optional or inactive branch; Configuration-dependent: lead assignment scheduled job; crm.team assignment_optout, use_leads, use_opportunities; crm
- **Effects:** Eligible teams supply the rules and members for allocation.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-049)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a paused and an unpaused CRM team, when the scheduled job runs, then only the unpaused team participates. No matching existing test found in the reviewed sources.

<a id="crm-br-050"></a>
#### CRM-BR-050 — Settings assignment skips paused teams

- **Rule:** **When** a CRM administrator clicks the Settings assignment action, **if** a team is not paused, **then** CRM sends the included teams to the manual run with full quota and no seven-day window.
- **Exceptions:** Unlike the scheduled selector, this search only explicitly filters the pause.
- **Actor:** CRM administrator
- **Entry point:** res.config.settings.action_crm_assign_leads
- **Applicability:** Optional or inactive branch; Configuration-dependent: rule-based assignment settings action; crm.team.assignment_optout; crm
- **Effects:** Records older than seven days can qualify for manual team allocation.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-050)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a paused team and another eligible team, when Settings starts the manual run, then the paused team is excluded and the other uses full quota. No matching existing test found in the reviewed sources.

<a id="crm-br-051"></a>
#### CRM-BR-051 — Direct team assignment does not filter paused teams

- **Rule:** **When** the team form's assignment action or its server method is called, **if** the method is called for a selected team, **then** CRM runs allocation and rotation for that team at full quota without filtering the pause.
- **Exceptions:** The form hides the action when assignment is not enabled or the team uses neither leads nor opportunities. The server method does not apply those form predicates or the scheduled age cutoff.
- **Actor:** Sales administrator
- **Entry point:** sales team Assign Leads → action_assign_leads
- **Applicability:** Optional or inactive branch; Configuration-dependent: rule-based assignment on the team form; crm.team and member assignment rules; crm
- **Effects:** The manual action can log and show assignment results.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-051)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a paused team for which the team action is invoked, when the run starts, then the pause by itself does not exclude it. No matching existing test found in the reviewed sources.

<a id="crm-br-052"></a>
#### CRM-BR-052 — Allocate unowned records to teams

- **Rule:** **When** an assignment run allocates teams, **if** an active record has neither team nor salesperson, is not Won, satisfies the configured delay and an eligible team's filter, **then** the run allocates it to a matching team weighted by that team's assignment capacity.
- **Exceptions:** A zero-capacity team is skipped. Only scheduled allocation defaults to a strict newer-than-seven-days cutoff; the manual actions set that cutoff to zero. Duplicate handling may change which record survives the allocation.
- **Actor:** Assignment job or manual run
- **Entry point:** crm.team._allocate_leads
- **Applicability:** Optional or inactive branch; Configuration-dependent: assignment job or manual action and team filters; crm.lead team_id, user_id, create_date and crm.team assignment_domain, assignment_max; crm
- **Effects:** Eligible teamless records can become team-owned before member assignment.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-052)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given identical unowned records aged six and eight days, when the default scheduled run allocates teams, then only the younger record is eligible by age. No matching existing test found in the reviewed sources.

<a id="crm-br-053"></a>
#### CRM-BR-053 — Team allocation can merge duplicates

- **Rule:** **When** the allocator encounters a candidate record, **if** its email duplicate search finds eligible duplicates, **then** CRM can merge the duplicates before completing the team allocation.
- **Exceptions:** An existing team's surviving record can keep that team. This internal merge explicitly has no five-record limit and leaves duplicate deletion to the enclosing assignment run.
- **Actor:** Assignment job or manual run
- **Entry point:** crm.team._allocate_leads_deduplicate
- **Applicability:** Optional or inactive branch; Configuration-dependent: assignment run; crm.lead team_id and duplicate records; crm
- **Effects:** Duplicate records can be removed during assignment rather than by a user starting a merge.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-053)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager); Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given an unowned record with eligible same-email copies, when team allocation processes the group, then a merge can keep only the survivor; the standard five-record limit is not applied here. Existing test evidence: addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_assign_duplicates::L209-L266; addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_merge_assign_keep_master_team::L724-L764.

<a id="crm-br-054"></a>
#### CRM-BR-054 — Distribute existing team records to members

- **Rule:** **When** the member phase of an assignment run starts, **if** an active record in the team has no salesperson and no assignment date and a team member has quota and a matching filter, **then** CRM picks an eligible member through rotation, preferring a matching preference filter, and calls conversion with that salesperson.
- **Exceptions:** There is no team-allocation age cutoff in this pool. No matching member means no assignment; automatic conversion suppresses the new follower notification in this path.
- **Actor:** Assignment job or manual run
- **Entry point:** crm.team._assign_and_convert_leads
- **Applicability:** Optional or inactive branch; Configuration-dependent: assignment run and member filters; crm.lead team_id, user_id, date_open and type; crm
- **Effects:** Assigns a salesperson and can turn a lead into an opportunity.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-054)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a team record older than seven days with no assignee or assignment date, when member rotation finds a matching member with quota, then it can still be assigned. Existing test evidence: addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_assign_preferred_domain::L523-L581.

<a id="crm-br-055"></a>
#### CRM-BR-055 — Out-of-rotation members receive no automatic allocation

- **Rule:** **When** a member is set Out of rotation or a run selects eligible members, **if** the member's capacity is zero, **then** scheduled, Settings and direct-team runs all exclude that member from rotation.
- **Exceptions:** The form's Out of rotation option sets capacity to zero. Team pause is separate, and a manual salesperson write can still assign the person.
- **Actor:** Sales administrator or assignment run
- **Entry point:** crm.team.member assignment_rules and crm.team._assign_and_convert_leads
- **Applicability:** Optional or inactive branch; Configuration-dependent: member Out of rotation option; crm.team.member assignment_rules and assignment_max; crm
- **Effects:** Zero capacity means zero automated member assignments regardless of team selection.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-055)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager); Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given an out-of-rotation member whose filter matches, when any of the three assignment runs selects members, then that member gets no records. Existing test evidence: addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_assign_count::L114-L207.

<a id="crm-br-056"></a>
#### CRM-BR-056 — Manual and scheduled member quotas differ

- **Rule:** **When** a run computes a member's quota, **if** member capacity is configured, **then** manual runs use the full rounded daily quota and scheduled runs subtract records counted in the prior 24 hours.
- **Exceptions:** Daily quota is capacity divided by 30, rounded half-up; capacities 1 to 14 therefore give zero. Rotation requires a positive remaining quota.
- **Actor:** Assignment job or manual run
- **Entry point:** crm.team.member._get_assignment_quota
- **Applicability:** Optional or inactive branch; Configuration-dependent: assignment run and member capacity; crm.team.member assignment_max and lead_day_count; crm
- **Effects:** A scheduled run can assign fewer records than a manual run for the same member.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-056)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given capacity 30 and one counted assignment in the last 24 hours, when the quota is computed, then a default scheduled run gives zero and a manual run gives one. Existing test evidence: addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_assign_quota::L635-L668.

<a id="crm-br-057"></a>
#### CRM-BR-057 — Allocate a batch to specified salespeople

- **Rule:** **When** conversion or another caller requests explicit assignment, **if** one or more salespeople are supplied, **then** CRM distributes the ordered batch across those salespeople in rotation.
- **Exceptions:** A team alone updates only the team. This explicit assignment does not evaluate automatic quotas or pause flags.
- **Actor:** Sales user or CRM process
- **Entry point:** crm.lead._handle_salesmen_assignment
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead user_id, team_id and date_open; crm
- **Effects:** Batch assignment can update records skipped by the conversion write.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-057)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given five records and two salespeople, when the ordered batch is allocated, then the first salesperson gets records one, three and five, and the second gets two and four. Existing test evidence: addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_base_w_salesmen::L152-L160.

<a id="crm-br-058"></a>
#### CRM-BR-058 — Partner assignment hands off an opportunity

- **Rule:** **When** the salesperson forwards or assigns a CRM record to a partner, **if** an eligible partner is assigned, **then** CRM records the external partner assignment and can apply that partner's salesperson.
- **Exceptions:** The assignment and unassignment paths can update the assignment date; the forwarding wizard can notify the selected partner. The selected graded partner and the CRM customer are distinct links.
- **Actor:** Sales user
- **Entry point:** crm.lead.assign_partner and forward-to-partner wizard
- **Applicability:** Optional or inactive branch; Configuration-dependent: graded partner assignment; crm.lead partner_assigned_id, date_partner_assign, user_id; website_crm_partner_assign
- **Effects:** The relationship determines which partner can find the record in the portal.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-058)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a CRM record with a customer and a different eligible assigned partner, when it is handed off, then the partner assignment is recorded without using it as the customer link. Existing test evidence: addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerAssign.test_partner_assign::L50-L96.

<a id="crm-br-059"></a>
#### CRM-BR-059 — Partner declines an assignment

- **Rule:** **When** an authorized portal partner declines a record, **if** the portal write authorization passes, **then** CRM clears the partner assignment, records the decline and unsubscribes the relevant partner contacts.
- **Exceptions:** The comment and contacted choice are noted, and the spam flag can apply the shipped spam tag.
- **Actor:** Authorized partner portal user
- **Entry point:** crm.lead.partner_desinterested
- **Applicability:** Optional or inactive branch; Configuration-dependent: partner portal assignment; crm.lead partner_assigned_id, partner_declined_ids, tag_ids and followers; website_crm_partner_assign
- **Effects:** The record is no longer allocated to that partner, and the decline can affect future matching.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-059)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given an assigned record with portal followers, when the assigned partner declines and selects spam, then the assignment clears and the spam tag is added if available. Existing test evidence: addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_partner_lead_decline::L136-L147; addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_partner_lead_decline_spam::L149-L156.

<a id="crm-br-060"></a>
#### CRM-BR-060 — Installed website or POS teams can change the default candidate pool

- **Rule:** **When** CRM searches active sales teams for a fallback, **if** an installed module activates a website or Point of Sale sales team or adds the kiosk team, **then** the additional team can participate in the default team search when its company, sequence and other filters permit it.
- **Exceptions:** Website Sale and POS Sale activate their existing teams; POS Self-Order Sale supplies a separate kiosk team. CRM ships the website and POS teams with the Opportunities option off, but fallback selection can consider teams without a matching record type. The presence of another candidate does not make it the winner.
- **Actor:** CRM process selecting a team
- **Entry point:** crm.team._get_default_team_id
- **Applicability:** Enforced by default; Not configuration-dependent; crm.team active, name, company_id and sequence; sales_team, website_sale, pos_sale, pos_self_order_sale
- **Effects:** The fallback team can differ across installed module combinations.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-060)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** How should records and partners be assigned, and when should opt-outs, company boundaries and capacity govern the result? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given no membership-based default, when a new active team is added, then it can be considered by the fallback without overriding its filters. No matching existing test found in the reviewed sources.

### 4.5 Scoring and probability

<a id="crm-br-061"></a>
#### CRM-BR-061 — Displayed probability follows only while aligned

- **Rule:** **When** scoring recalculates an estimate, **if** a record is active and its previous displayed and automated values compare equal at two decimal places, **then** the displayed probability follows the new estimate.
- **Exceptions:** A different manual value stops synchronization but not estimation. The test is equality, not a separate stored manual-override switch; an inactive record does not follow this compute.
- **Actor:** Sales user or CRM compute
- **Entry point:** crm.lead._compute_probabilities
- **Applicability:** Enforced by default; Configuration-dependent: scoring fields and available history; crm.lead probability, automated_probability and is_automated_probability; crm
- **Effects:** Reports using displayed probability can differ from the model estimate.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-061)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Closed-deal history and the scoring frequency table (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given active records where one differs from its estimate and another matches it, when both receive a new estimate, then only the aligned record's displayed value follows. No matching existing test found in the reviewed sources.

<a id="crm-br-062"></a>
#### CRM-BR-062 — Manual reset restores score tracking

- **Rule:** **When** a user invokes automatic probability, **if** a single CRM record is selected, **then** CRM recalculates and explicitly sets the displayed probability to the automated estimate.
- **Exceptions:** If there is no newly computed estimate the copy uses the existing automated value. Won-stage validity still applies to the write.
- **Actor:** Sales user
- **Entry point:** crm.lead.action_set_automated_probability
- **Applicability:** Enforced by default; Configuration-dependent: scoring fields and available history; crm.lead probability and automated_probability; crm
- **Effects:** The record can follow later automatic updates again.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-062)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Closed-deal history and the scoring frequency table (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a manual probability different from the estimate, when the reset action runs, then the displayed value becomes the automated value. No matching existing test found in the reviewed sources.

<a id="crm-br-063"></a>
#### CRM-BR-063 — Predictive estimate uses closed-deal frequencies

- **Rule:** **When** scoring evaluates a pending CRM record, **if** it has a stage and the scoring history supplies usable won and lost counts, **then** CRM estimates the chance of winning from its stage and selected criteria and bounds the ordinary prediction between 0.01 and 99.99 percent.
- **Exceptions:** A matching team history is preferred; a team without frequencies falls back to the aggregate. Sparse tag frequencies are ignored. No stage yields zero and a Won stage yields 100; no usable estimate leaves the stored values as they were.
- **Actor:** CRM scoring process
- **Entry point:** crm.lead._pls_get_naive_bayes_probabilities
- **Applicability:** Enforced by default; Configuration-dependent: scoring fields, start date and history; crm.lead automated_probability and crm.lead.scoring.frequency; crm
- **Effects:** This is a forecast, not a change of outcome by itself.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-063)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Closed-deal history and the scoring frequency table (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a record without a stage and a record with a Won stage, when scoring evaluates them, then the first scores zero and the second 100 rather than an ordinary prediction. No matching existing test found in the reviewed sources.

<a id="crm-br-064"></a>
#### CRM-BR-064 — Outcomes contribute to scoring history

- **Rule:** **When** a qualifying CRM record enters or leaves a Won or Lost outcome, **if** its dates and changed status meet the scoring history criteria, **then** CRM adjusts the frequency data used for future predictions.
- **Exceptions:** The bulk scoring write does not use the same record-write hook. Rebuild uses the eligible historical data rather than just the latest edit.
- **Actor:** CRM scoring process
- **Entry point:** crm.lead._handle_won_lost and _pls_increment_frequencies
- **Applicability:** Enforced by default; Configuration-dependent: scoring start date and configured history; crm.lead.scoring.frequency and won_status; crm
- **Effects:** Later probabilities can change based on these counts.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-064)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Closed-deal history and the scoring frequency table (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a qualifying pending record, when it becomes Won through the CRM write path, then the recorded outcome can feed future estimates. No matching existing test found in the reviewed sources.

<a id="crm-br-065"></a>
#### CRM-BR-065 — Scoring settings define the training inputs

- **Rule:** **When** scoring uses installed or revised settings, **if** a valid start date and allowed feature list are available, **then** CRM uses stage plus the configured scoring fields and limits history by the configured date.
- **Exceptions:** Shipped fields are phone state, email state, state, country, source, language and tags; the seed date is eight days before installation-time evaluation. The update wizard writes changed values and can trigger recomputation.
- **Actor:** CRM administrator or scoring process
- **Entry point:** crm.lead.pls.update and predictive scoring parameters
- **Applicability:** Enforced by default; Configuration-dependent: scoring fields and start date; ir.config_parameter crm.pls_fields and crm.pls_start_date; crm
- **Effects:** The same CRM record can score differently after configuration changes.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-065)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Closed-deal history and the scoring frequency table (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given identical closed records on opposite sides of the configured start date, when history is rebuilt, then the date filter limits which records can contribute. No matching existing test found in the reviewed sources.

<a id="crm-br-066"></a>
#### CRM-BR-066 — Scheduled scoring uses a bulk database update

- **Rule:** **When** the scoring job executes, **if** it is enabled and a pending active record with a stage meets the scoring date and returns an estimate, **then** CRM updates the automatic probability and updates the displayed value only if it matched exactly in the database or was null.
- **Exceptions:** The daily job ships inactive. The update uses SQL, not the ordinary model write; it does not run that write's stage, close-date or Python constraint logic.
- **Actor:** Scheduled scoring job
- **Entry point:** crm.website_crm_score_cron → _cron_update_automated_probabilities
- **Applicability:** Optional or inactive branch; Configuration-dependent: daily scoring scheduled job; crm.lead probability and automated_probability; crm
- **Effects:** Manual overrides can remain while the estimate changes.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-066)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it? Missing evidence: Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator); Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Closed-deal history and the scoring frequency table (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given an eligible record with a materially different displayed probability, when the bulk job calculates a new estimate, then it changes only the automated value. No matching existing test found in the reviewed sources.

<a id="crm-br-067"></a>
#### CRM-BR-067 — Weighted opportunity revenues

- **Rule:** **When** expected or recurring revenue indicators are calculated, **if** the applicable amount and probability are available, **then** CRM scales them by the displayed probability and normalizes monthly recurring revenue by the plan duration.
- **Exceptions:** Changing the manual probability can change these indicators without changing the underlying expected amount; missing plan duration yields no monthly recurring amount.
- **Actor:** Sales user or forecast viewer
- **Entry point:** CRM revenue computed fields and Forecast
- **Applicability:** Enforced by default; Configuration-dependent: recurring revenue plan if used; crm.lead expected_revenue, recurring_revenue, recurring_plan, probability and weighted values; crm
- **Effects:** Forecast and analysis can show different outcomes for equal raw amounts with different probabilities.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-067)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it? Missing evidence: Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given equal expected revenues at 25 and 75 percent, when the weighted amounts compute, then the former contributes one third of the latter. No matching existing test found in the reviewed sources.

<a id="crm-br-068"></a>
#### CRM-BR-068 — Database enforces the probability range

- **Rule:** **When** a database write stores a nonempty CRM probability, **if** the value is outside zero to 100 percent, **then** the database rejects the value.
- **Exceptions:** This constraint applies independently of the Won-stage validation and does not depend on whether the change passed through the CRM write method.
- **Actor:** Sales user or integration
- **Entry point:** crm.lead database constraint
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.probability; crm
- **Effects:** Values outside the defined range cannot be persisted by a write that reaches the database constraint.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-068)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it?
- **Characterization scenario:** Proposed, unexecuted: Given stored values at zero and 100, when testing an otherwise valid write at 101, then the database rejects the new value while the endpoints are permitted by this range rule. No matching existing test found in the reviewed sources.

<a id="crm-br-069"></a>
#### CRM-BR-069 — Close date tracks qualifying writes outside stage ranking

- **Rule:** **When** a caller archives the record or updates its stage or displayed probability, **if** the write matches a close-date update branch, **then** CRM stamps a close date for archiving or probability at least 100 and otherwise clears it for a positive lower probability or a qualifying move out of Won.
- **Exceptions:** A same-stage edit is not a stage move. A move between Won stages keeps the date, and an active write of zero alone does not explicitly clear it.
- **Actor:** Sales user or CRM process
- **Entry point:** crm.lead.write close-date handling
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead date_closed, active, probability and stage_id; crm
- **Effects:** Close dates used by reporting need not imply a Won outcome.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-069)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** What should set the displayed probability, and when should a forecast or scoring update override it?
- **Characterization scenario:** Proposed, unexecuted: Given a pending opportunity outside a Won stage, when its probability is set to 100, then it can get a close date while staying pending. Existing test evidence: addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_date_closed::L261-L306.

### 4.6 Duplicate detection and merge

<a id="crm-br-070"></a>
#### CRM-BR-070 — Similar-lead counter uses contact clues

- **Rule:** **When** a CRM record displays similar leads, **if** another record matches the email criterion, sanitized phone or commercial contact hierarchy, **then** that record is included in the similar-lead count.
- **Exceptions:** Corporate emails match by domain; free providers use whole email addresses. Archived records count. A phone or email criterion with 21 or more other matches is ignored as too broad; the commercial contact hierarchy is separate. The count does not imply access to the matches.
- **Actor:** Sales user
- **Entry point:** CRM Similar Leads and _compute_potential_lead_duplicates
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead duplicate_lead_ids, duplicate_lead_count, email_domain_criterion, phone_sanitized, partner_id; crm, iap, phone_validation
- **Effects:** The indicator invites duplicate review without merging anything.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-070)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given two different addresses at a corporate domain and two different addresses at the same free provider, when each is checked, then only the corporate-domain pair matches this email criterion. Existing test evidence: addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_duplicates_computation::L23-L90.

<a id="crm-br-071"></a>
#### CRM-BR-071 — Operational duplicate lookup uses exact identity

- **Rule:** **When** mass conversion or another caller requests duplicate matches, **if** a supplied normalized email or customer matches a CRM record, **then** the search returns eligible matches by exact email or customer rather than matching a whole corporate domain.
- **Exceptions:** By default only active pending matches qualify. With include_lost, non-Won opportunities can include archived records, while leads still must be active. No usable email or customer returns an empty set. Team allocation supplies email; mass conversion can supply both.
- **Actor:** Sales user or assignment process
- **Entry point:** crm.lead._get_lead_duplicates
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead email_normalized, partner_id, won_status, active, type; crm
- **Effects:** Matches can be used for merge or conversion rather than just displayed as a count.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-071)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given two active records at one company with different normalized email addresses and no shared customer, when searched by email only, then the other address is not an operational duplicate. No matching existing test found in the reviewed sources.

<a id="crm-br-072"></a>
#### CRM-BR-072 — Merge wizard starts without Won records

- **Rule:** **When** the merge wizard is opened from a selected set, **if** a selected record has Won status, **then** the wizard leaves that record out of its default merge selection.
- **Exceptions:** The server merge method does not independently drop Won records. The wizard's apply method delegates the records currently selected in the wizard.
- **Actor:** Sales user
- **Entry point:** crm.merge.opportunity.default_get and action_merge
- **Applicability:** Enforced by default; Not configuration-dependent; crm.merge.opportunity.opportunity_ids and crm.lead.won_status; crm
- **Effects:** Excluding a selection can leave fewer than two records to merge.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-072)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given two pending records and a Won record selected together, when the wizard opens, then just the two pending records are preselected. Existing test evidence: addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_lead_merge_internals::L155-L191.

<a id="crm-br-073"></a>
#### CRM-BR-073 — Merge requires two and ordinarily at most five

- **Rule:** **When** a caller submits a merge, **if** fewer than two records are supplied, or more than five are supplied for the normal nonsuperuser path, **then** CRM refuses the merge.
- **Exceptions:** Superuser mode can exceed five and automatic team allocation explicitly disables the upper limit. The generic method does not filter by Won status.
- **Actor:** Sales user or assignment process
- **Entry point:** crm.lead.merge_opportunity and _merge_opportunity
- **Applicability:** Enforced by default; Not configuration-dependent; set of crm.lead records; crm
- **Effects:** With a valid set, the survivor and dependency transfer rules apply.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-073)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner); Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given six records and a normal sales user, when they merge, then the upper limit blocks the request; the assignment caller can pass an unlimited batch. No matching existing test found in the reviewed sources.

<a id="crm-br-074"></a>
#### CRM-BR-074 — Merge survivor follows confidence order

- **Rule:** **When** eligible records are merged, **if** at least two remain, **then** CRM keeps the record ranked first by opportunity or active-lead status, then opportunity type, higher stage sequence, higher probability and lower record ID.
- **Exceptions:** An inactive opportunity is still ranked as an opportunity; an inactive lead falls to the bottom. Older ID wins a full tie, not the newer ID described in the comment.
- **Actor:** Sales user or assignment process
- **Entry point:** crm.lead._sort_by_confidence_level
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead type, active, stage_id, probability and id; crm; Policy intent unresolved
- **Effects:** The survivor retains the primary record identity.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-074); conflicting wording and the evidence needed to resolve intent are noted in the appendix.
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given two otherwise equal opportunities, when merged, then the one with the lower ID survives. Existing test evidence: addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_merge_method::L289-L320; addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_lead_merge_internals::L155-L191.

<a id="crm-br-075"></a>
#### CRM-BR-075 — Merge combines fields and transfers history

- **Rule:** **When** a valid merge is executed, **if** the survivor and remaining records have been ranked, **then** CRM combines selected values, transfers linked history and removes the remaining records by default.
- **Exceptions:** Scalar data generally comes from the first nonempty value in ranking order. Specific handlers combine descriptions and tags and handle the address as a set. A forced team can trigger a replacement stage; explicit non-deleting callers leave the other records in place.
- **Actor:** Sales user or assignment process
- **Entry point:** crm.lead._merge_opportunity and dependency helpers
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead fields, followers, activity/history, attachments and meetings; crm
- **Effects:** The survivor has the merged values and dependencies, with a merge note. Default deletion of the other records uses elevated rights.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-075)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given two mergeable records with different tagged details and one meeting on the lower-ranked record, when merged normally, then the survivor receives merged data and the meeting, and the other record is deleted. Existing test evidence: addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_lead_merge_internals::L155-L191; addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_merge_method_dependencies::L426-L479.

<a id="crm-br-076"></a>
#### CRM-BR-076 — Merging opportunities retains linked orders

- **Rule:** **When** a merge takes effect with the sales handoff installed, **if** any source record has a linked quotation or sale order, **then** the survivor receives those links.
- **Exceptions:** The extension adds its order handler after calling super; it does not replace the CRM or website handlers. Other order fields and commercial workflow are not merged.
- **Actor:** Sales user or CRM process
- **Entry point:** sale_crm override of crm.lead._merge_get_fields_specific
- **Applicability:** Enforced by default; Not configuration-dependent; sale.order.opportunity_id and crm.lead.order_ids; sale_crm
- **Effects:** Quotation and order indicators subsequently use the retained links.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-076)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Duplicate-handling and contact-merge practice (Customer Data Steward); Quotation practice after a deal is Won or Lost (Sales Order Process Owner).
- **Characterization scenario:** Proposed, unexecuted: Given orders on separate mergeable opportunities, when CRM merges them, then both orders are linked to the survivor. Existing test evidence: addons/sale_crm/tests/test_crm_lead_merge.py::TestLeadSaleMerge.test_merge_method_dependencies::L12-L41.

<a id="crm-br-077"></a>
#### CRM-BR-077 — Merging website records retains visitor associations

- **Rule:** **When** a merge takes effect with Website CRM installed, **if** source CRM records have website visitors, **then** the survivor receives the combined visitor links.
- **Exceptions:** The website override calls super before adding visitors; the sales order hook also calls super and adds a distinct key. Both additions survive when both modules are installed.
- **Actor:** Sales user or CRM process
- **Entry point:** website_crm override of crm.lead._merge_get_fields_specific
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.visitor_ids; website_crm
- **Effects:** Website activity remains connected after duplicate cleanup.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-077)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Duplicate-handling and contact-merge practice (Customer Data Steward); Website, chat, survey and event channels in use (Marketing Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given two records with separate known visitors, when CRM merges them, then both visitors are linked to the survivor. Existing test evidence: addons/website_crm/tests/test_crm_lead_merge.py::TestLeadVisitorMerge.test_merge_method_dependencies::L11-L42.

<a id="crm-br-078"></a>
#### CRM-BR-078 — Merge retains extension-specific references

- **Rule:** **When** a merge runs while event, partner or lead-generation extensions are installed, **if** those modules contribute data for one or more selected records, **then** CRM carries their supplied references into the survivor using the merge field or dependency handler.
- **Exceptions:** Installed modules can add mining and reveal references, assigned partner and event links, or the enrichment-completed flag. These are separate extension inputs; unrelated website and order collections have their own handlers.
- **Actor:** Sales user or CRM process
- **Entry point:** extension _merge_get_fields, _merge_get_fields_specific and _merge_dependences
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead extension fields and event registration links; iap_crm, crm_iap_mine, crm_iap_enrich, website_crm_iap_reveal, website_crm_partner_assign, event_crm
- **Effects:** References and qualifying historical data can persist after the duplicate is deleted.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-078)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** What should count as a duplicate, and which record, links and values should survive a merge? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given merged records with event registrations and a lead mining request, when the corresponding extensions are installed, then the survivor retains eligible event and mining references. No matching existing test found in the reviewed sources.

### 4.7 Conversion

<a id="crm-br-079"></a>
#### CRM-BR-079 — Convert action is offered only for active leads

- **Rule:** **When** a user opens the CRM form, **if** the record is an active lead, **then** the form offers Convert to Opportunity.
- **Exceptions:** There is no single-record conversion wizard at this revision. The form's predicate is not an access rule and public methods can be called without that button.
- **Actor:** Sales user
- **Entry point:** CRM form action_convert_to_opportunity
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead type and active; crm
- **Effects:** The button starts the direct conversion action instead of opening the mass wizard.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-079)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which records may be converted, and what should happen to customer links or assignment when type does not change?
- **Characterization scenario:** Proposed, unexecuted: Given an archived lead and an active lead, when their forms open, then only the active lead offers the Convert action. No matching existing test found in the reviewed sources.

<a id="crm-br-080"></a>
#### CRM-BR-080 — Conversion updates the same active non-Won record

- **Rule:** **When** a caller invokes shared conversion, **if** the CRM record is active and not Won, **then** CRM sets the type to opportunity, records the conversion date, and uses the passed customer where it differs.
- **Exceptions:** If the stage is missing, the method supplies an eligible stage. Archived and Won records skip this write without error. Optional salesperson/team assignment can still affect the whole input set.
- **Actor:** Sales user, assignment process or integration
- **Entry point:** crm.lead.convert_opportunity
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead type, date_conversion, partner_id, stage_id, team_id, user_id; crm
- **Effects:** Conversion does not create a second CRM record.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-080)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which records may be converted, and what should happen to customer links or assignment when type does not change? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given an active lead and an archived lead, when conversion is called with a salesperson, then only the active non-Won record changes type but both can go through assignment. Existing test evidence: addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_base_corner_cases::L126-L151.

<a id="crm-br-081"></a>
#### CRM-BR-081 — Single conversion handles the customer even if the type write is skipped

- **Rule:** **When** a caller uses the direct form conversion action, **if** the record needs customer resolution, **then** CRM calls shared conversion and then links a matching customer or creates one.
- **Exceptions:** The customer handling can run even if the preceding conversion write skips the record. No separate customer choice wizard is opened by this action.
- **Actor:** Sales user or integration
- **Entry point:** crm.lead.action_convert_to_opportunity
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead partner_id and res.partner; crm
- **Effects:** A skipped type conversion does not prove that there were no contact changes.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-081)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which records may be converted, and what should happen to customer links or assignment when type does not change? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given an archived record reachable through the server action without a customer, when single conversion is called, then customer handling can occur even though its type does not change. No matching existing test found in the reviewed sources.

<a id="crm-br-082"></a>
#### CRM-BR-082 — Mass conversion can merge selected duplicates

- **Rule:** **When** the mass conversion wizard is applied with Convert and Merge, **if** the recomputed matches are still in the wizard's kept duplicate list, **then** CRM merges qualifying groups larger than one before converting remaining leads.
- **Exceptions:** Initially selected records that still exist can continue to conversion even when removed from the duplicate list. A group survivor that is already an opportunity is not converted by this branch.
- **Actor:** Sales user
- **Entry point:** crm.lead2opportunity.partner.mass._action_convert_and_merge
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead type, duplicate sets and surviving records; crm
- **Effects:** The merge can remove other records; the wizard shows a result notice.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-082)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which records may be converted, and what should happen to customer links or assignment when type does not change? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given three related records with one duplicate suggestion removed, when Convert and Merge runs, then only still-selected qualifying duplicates are merged; an initial record can still be converted on its own. Existing test evidence: addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_and_merge::L386-L420.

<a id="crm-br-083"></a>
#### CRM-BR-083 — Mass late assignment is independent of conversion

- **Rule:** **When** the mass conversion wizard applies salesperson allocation, **if** salespeople are selected, **then** CRM allocates all records passed to allocation when forced, or only those without an assignee otherwise.
- **Exceptions:** The loop only attempts conversion for active records, and the shared guard can still skip Won. These records may nevertheless be in the assignment set.
- **Actor:** Sales user
- **Entry point:** crm.lead2opportunity.partner.mass._convert_and_allocate
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead user_id, team_id, date_open; crm
- **Effects:** A record that does not change type can still change owner.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-083)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which records may be converted, and what should happen to customer links or assignment when type does not change? Missing evidence: Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given an archived selected record with an existing assignee, when force assignment is off, then the assignee is retained; with force assignment on, it can be reassigned without being converted. No matching existing test found in the reviewed sources.

<a id="crm-br-084"></a>
#### CRM-BR-084 — Mass conversion only creates missing customers on request

- **Rule:** **When** mass conversion reaches customer handling, **if** the record is active and the link-to-matching-customer option is enabled, **then** CRM looks for a matching contact and creates a missing customer if no match is available.
- **Exceptions:** With the option off, the existing link is used and the wizard does not create a missing customer. Active Won records can reach customer handling before the shared conversion guard skips the type write.
- **Actor:** Sales user
- **Entry point:** crm.lead2opportunity.partner.mass._convert_handle_partner
- **Applicability:** Optional or inactive branch; Configuration-dependent: link-to-matching-customer option; crm.lead partner_id and res.partner; crm
- **Effects:** The option controls creation of new contact data during the batch.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-084)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which records may be converted, and what should happen to customer links or assignment when type does not change? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given a lead with no matching contact, when it is mass converted without linking, then no contact is created; the link option permits creation. Existing test evidence: addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_link_to_matching_customer::L248-L260.

<a id="crm-br-085"></a>
#### CRM-BR-085 — Partner acceptance attempts conversion

- **Rule:** **When** an assigned partner accepts a record in the portal, **if** the portal write authorization passes, **then** CRM posts an interest note and calls shared conversion on the record with elevated rights.
- **Exceptions:** A partner comment can be included. An inactive or Won record still skips the shared type write even if interest was recorded.
- **Actor:** Authorized partner portal user
- **Entry point:** crm.lead.partner_interested
- **Applicability:** Optional or inactive branch; Configuration-dependent: assigned partner portal; crm.lead type, partner_id, date_conversion and chatter; website_crm_partner_assign
- **Effects:** Partner interest is added to the record history.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-085)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which records may be converted, and what should happen to customer links or assignment when type does not change? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an archived record and its authorized partner, when the partner accepts it, then the note is posted but the shared conversion does not change its type. Existing test evidence: addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_partner_lead_accept::L131-L134.

<a id="crm-br-086"></a>
#### CRM-BR-086 — Mail-linked conversion uses the current customer

- **Rule:** **When** a signed-in caller uses the conversion route, **if** the CRM record and link check succeed, **then** CRM calls shared conversion with the record's current customer instead of running the form's matching and creation step.
- **Exceptions:** A failure takes the redirect/fallback path. The route is present but deployment use is not established.
- **Actor:** Signed-in recipient
- **Entry point:** /lead/convert
- **Applicability:** Optional or inactive branch; Configuration-dependent: usable CRM mail link; crm.lead type, date_conversion and partner_id; crm and mail
- **Effects:** It can convert an eligible lead without creating a missing customer.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-086)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which records may be converted, and what should happen to customer links or assignment when type does not change? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a verified route link to an eligible unlinked lead, when conversion succeeds, then the type changes without a new customer being created by this route. No matching existing test found in the reviewed sources.

### 4.8 Customer linkage

<a id="crm-br-087"></a>
#### CRM-BR-087 — Existing customer takes precedence over email matching

- **Rule:** **When** conversion asks CRM to find a customer, **if** the record already has a customer or a usable email, **then** CRM returns the linked customer first or searches for an existing contact by normalized email.
- **Exceptions:** The matching step itself does not create a contact. A separate caller chooses whether to create a missing customer.
- **Actor:** Sales user or conversion process
- **Entry point:** crm.lead._find_matching_partner
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead partner_id, email_normalized and email_from; crm and mail
- **Effects:** Matching can avoid duplicate contact creation.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-087)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given an existing link and an email that matches another contact, when the matching method runs, then the existing link takes precedence. Existing test evidence: addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_corner_cases_matching::L174-L192.

<a id="crm-br-088"></a>
#### CRM-BR-088 — Create a customer from CRM details

- **Rule:** **When** CRM requests a new customer from the record, **if** no further condition applies, **then** CRM creates a named contact using the entered contact name or the name parsed from the email, or uses an existing company or the record title as the fallback.
- **Exceptions:** A named contact can be created under the existing company. If there is no contact name and a company is already linked, the method returns that company. Unrelated lead context defaults are not passed into contact creation.
- **Actor:** Sales user or conversion process
- **Entry point:** crm.lead._create_customer and _prepare_customer_values
- **Applicability:** Enforced by default; Not configuration-dependent; res.partner name, parent_id and CRM contact fields; crm and base
- **Effects:** The caller can link the returned contact to the CRM record.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-088)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given an existing company and a named contact on the lead, when creation is requested, then the named contact is created under the company; without a contact name or email name the company can be reused. No matching existing test found in the reviewed sources.

<a id="crm-br-089"></a>
#### CRM-BR-089 — Selecting a customer fills CRM contact details

- **Rule:** **When** a customer is linked to a CRM record, **if** corresponding contact information is available, **then** CRM derives applicable contact and company names, job position, website, language, address, email and phone from the contact.
- **Exceptions:** Individual fields have their own overwrite logic; the title only defaults if empty, and an empty new contact email or phone need not erase the lead's value.
- **Actor:** Sales user or CRM process
- **Entry point:** CRM computed contact fields on partner_id
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead contact fields and res.partner; crm
- **Effects:** Later changes to the contact email or phone can flow back through their dependent computes.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-089)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given a new linked contact with available email and phone, when those CRM fields recompute, then the contact values are used. Existing test evidence: addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_partner_sync::L361-L391.

<a id="crm-br-090"></a>
#### CRM-BR-090 — Nonempty email and phone changes can update the linked contact

- **Rule:** **When** CRM writes email or phone on a record, **if** a customer is linked and the nonempty value differs after normalization or formatting, **then** CRM writes the new email or phone to the customer.
- **Exceptions:** Clearing the CRM field does not erase the customer's saved value. Equivalent normalized values are not written back. Portal contact detail editing has a separate exception.
- **Actor:** Sales user or integration
- **Entry point:** crm.lead email and phone inverse methods
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.email_from, phone and res.partner.email, phone; crm, phone_validation
- **Effects:** An ordinary lead edit can modify shared contact data.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-090)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given a linked contact with an email and phone, when a different nonempty email is entered and the CRM phone is cleared, then the email can update the contact while its phone is retained. Existing test evidence: addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_partner_sync_email_phone::L393-L479; addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_partner_sync_email_phone_corner_cases::L481-L556.

<a id="crm-br-091"></a>
#### CRM-BR-091 — Portal contact edits stay on the CRM record

- **Rule:** **When** an authorized partner updates contact details in the portal, **if** all submitted fields are in the allowed contact-detail list, **then** the portal method changes only CRM contact fields, suppressing email and phone write-back to the customer.
- **Exceptions:** Other field names are rejected. Unauthorized partners fail before the elevated write.
- **Actor:** Authorized partner portal user
- **Entry point:** crm.lead.update_contact_details_from_portal
- **Applicability:** Optional or inactive branch; Configuration-dependent: assigned partner portal; crm.lead partner name, email, phone, address and linked res.partner; website_crm_partner_assign
- **Effects:** The CRM and customer contact details can diverge.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-091)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner); Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given a linked contact and an authorized partner, when phone is changed in the portal, then only the CRM phone changes; an unlisted field is rejected. No matching existing test found in the reviewed sources.

<a id="crm-br-092"></a>
#### CRM-BR-092 — Posting to a matching recipient links otherwise unlinked records

- **Rule:** **When** a message is posted on a CRM record with email and no customer, **if** one of the message's explicit recipients matches that email, **then** CRM links the first matching contact to records with the matching address, no customer and an unfolded stage.
- **Exceptions:** Following the lead is not enough; the contact must be among the message's explicit recipients. The originating record is linked only if returned by the matching search, which uses normal active and access limits.
- **Actor:** Sales user or message sender
- **Entry point:** crm.lead._message_post_after_hook
- **Applicability:** Enforced by default; Not configuration-dependent; mail.message.partner_ids and crm.lead email, stage_id and partner_id; crm and mail
- **Effects:** One posted message can link other active eligible records with the same email.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-092)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given multiple unlinked records with the same address, including one in a folded stage, when an explicit matching recipient is messaged, then only qualifying unfolded records are linked. No matching existing test found in the reviewed sources.

<a id="crm-br-093"></a>
#### CRM-BR-093 — Website form reuses a matching visitor contact

- **Rule:** **When** a website CRM form is submitted by a known visitor, **if** its normalized email matches the visitor's contact and the submitted phone is missing or compatible with the saved phone, **then** CRM links the visitor's contact to the new record.
- **Exceptions:** A missing phone on the contact also permits the link; two conflicting populated phone values prevent the inferred match. The visitor can still be linked to the lead without linking a customer.
- **Actor:** Website visitor
- **Entry point:** website_form.insert_record
- **Applicability:** Optional or inactive branch; Configuration-dependent: website CRM form and known visitor; crm.lead partner_id and visitor_ids; website_crm
- **Effects:** The phone guard helps avoid changing another phone through the ordinary contact inverse.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-093)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager); Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given an email match and different nonempty phones, when the form is submitted, then the inferred customer link is not made; a matching phone allows the link. No matching existing test found in the reviewed sources.

<a id="crm-br-094"></a>
#### CRM-BR-094 — Merging contact records repoints CRM references

- **Rule:** **When** the base contact merge is applied, **if** a source contact is replaced by a surviving contact, **then** the merge reassigns foreign keys such as the lead's customer link to the survivor.
- **Exceptions:** This merges contacts, not CRM records. Link reassignment performed directly in the database follows database constraints without running ordinary CRM model write logic.
- **Actor:** Customer data steward
- **Entry point:** base.partner.merge.automatic.wizard._merge
- **Applicability:** Enforced by default; Not configuration-dependent; res.partner and crm.lead.partner_id; base
- **Effects:** Multiple leads can become linked to the same surviving customer.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-094)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given CRM records linked separately to two contacts, when those contacts merge, then their customer links can point to one contact without deleting the CRM records. No matching existing test found in the reviewed sources.

<a id="crm-br-095"></a>
#### CRM-BR-095 — Company and child contacts contribute to customer opportunity views

- **Rule:** **When** a salesperson opens the opportunity indicator from a contact or company, **if** linked CRM records are reachable through ordinary access, **then** CRM searches the selected contact and descendants and can include archived records.
- **Exceptions:** The direct One2many relationship filters for opportunities; the customer count's search uses the hierarchy domain and record access. The action sets Won, ongoing and Lost search defaults.
- **Actor:** Sales user
- **Entry point:** res.partner.opportunity_count and action_view_opportunity
- **Applicability:** Enforced by default; Configuration-dependent: salesperson group; res.partner hierarchy and crm.lead.partner_id, type, active; crm and base
- **Effects:** A parent company's indicator can reflect records linked to child contacts.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-095)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a company and its child contact with a visible archived opportunity, when the parent view is opened, then the hierarchy can include the child opportunity rather than only records directly on the company. No matching existing test found in the reviewed sources.

<a id="crm-br-096"></a>
#### CRM-BR-096 — Enrichment applies returned company information

- **Rule:** **When** an eligible CRM enrichment run receives data for a record, **if** the chosen enrichment mode and available result allow enrichment, **then** CRM applies mapped business data and records the enrichment outcome.
- **Exceptions:** Manual and automatic enrichment have different entry criteria. Availability of credits and actual returned values are not established by the code.
- **Actor:** Sales user or enrichment job
- **Entry point:** crm.lead.iap_enrich and _iap_enrich_from_response
- **Applicability:** Optional or inactive branch; Configuration-dependent: manual enrichment request or automatic mode/job; crm.lead enrichment status and contact/company details; crm_iap_enrich
- **Effects:** Enrichment can fill the record and add a notification to the thread.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-096)
- **Migration decision:** Pending review
- **Owner role:** Customer Data Steward
- **Question to resolve:** When should CRM match, create or update a customer, and when should contact data remain separate? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live CRM settings and configured field defaults (rule-based assignment, scoring fields and start date, enrichment mode, multi-team membership, assignment delay and ir.default) (CRM System Administrator); Active flag, interval and next run of scheduled assignment, scoring, enrichment and generation jobs (CRM System Administrator); Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a response with usable company information for an eligible record, when enrichment runs, then CRM applies the mapped values; no usable response cannot supply those details. No matching existing test found in the reviewed sources.

### 4.9 Record visibility

<a id="crm-br-097"></a>
#### CRM-BR-097 — Own Documents access includes unassigned leads

- **Rule:** **When** a user relying on the Own Documents sales grant operates on CRM, **if** the record belongs to that user or has no salesperson, **then** the grant allows create, read and update within the company restriction.
- **Exceptions:** This grant does not allow deletion or give access to someone else's assigned lead. Additional group grants can broaden access.
- **Actor:** Sales user with Own Documents
- **Entry point:** active ir.access record crm.crm_rule_personal_lead
- **Applicability:** Enforced by default; Configuration-dependent: Own Documents sales group and company scope; crm.lead user_id, company_id and operation; crm and sales_team
- **Effects:** The same rule governs direct reads and server operations that use ordinary ORM access.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-097)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given one unassigned record and another salesperson's assigned record in the same company, when an Own Documents-only salesperson reads both, then the unassigned record is reachable but the other assigned record is not. Existing test evidence: addons/crm/tests/test_crm_pls.py::TestLeadLost.test_lead_lost_crm_rights::L984-L1009.

<a id="crm-br-098"></a>
#### CRM-BR-098 — All Documents and Administrator broaden operation grants

- **Rule:** **When** a user has the All Documents or Sales Administrator grant, **if** the record is within the overarching company restriction, **then** All Documents allows create, read and update on any lead, and Sales Administrator also allows deletion.
- **Exceptions:** Administrators inherit the sales group hierarchy. Group grants are combined by union for each operation; company and other group-less restrictions are then intersected.
- **Actor:** Sales user with All Documents or Sales Administrator
- **Entry point:** active crm_rule_all_lead_1 and crm_rule_all_lead
- **Applicability:** Enforced by default; Configuration-dependent: All Documents or Sales Administrator sales group; crm.lead operations and company_id; crm and sales_team
- **Effects:** Ownership alone no longer limits leads under those grants.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-098)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a record assigned to another user, when an All Documents salesperson reads it in an active company, then the ownership grant permits it but that grant does not permit deletion. No matching existing test found in the reviewed sources.

<a id="crm-br-099"></a>
#### CRM-BR-099 — Company restriction applies across lead grants

- **Rule:** **When** the ORM checks access to a CRM record, **if** the caller is not in superuser mode, **then** the lead must be in an active company of the user or have no company even if a group grant permits the operation.
- **Exceptions:** Only active access rows apply. Direct SQL and authorized superuser paths do not apply these ORM access domains; the company consistency check on a write is a separate mechanism.
- **Actor:** Sales user or integration
- **Entry point:** crm.crm_lead_company_rule
- **Applicability:** Enforced by default; Configuration-dependent: active companies and access records; crm.lead.company_id; crm and ORM
- **Effects:** Changing active companies can change which leads are reachable without changing ownership.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-099)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an All Documents user active only in company A, when they read a company B lead and a company-less lead, then the company filter blocks the former but not the latter. Existing test evidence: addons/crm/tests/test_crm_lead_multicompany.py::TestCRMLeadMultiCompany.test_lead_mc_company_form::L215-L251.

<a id="crm-br-100"></a>
#### CRM-BR-100 — Sales team visibility and maintenance depend on company

- **Rule:** **When** an internal user performs an operation on a sales team, **if** the team is in an active company or has no company, **then** internal users can read and Sales Administrators can create, read, update or delete under their team grant.
- **Exceptions:** The team permission is separate from lead access. Other modules may add a group grant but do not remove the company restriction.
- **Actor:** Internal user or Sales Administrator
- **Entry point:** Sales Teams ir.access records
- **Applicability:** Enforced by default; Configuration-dependent: Sales Administrator group and active companies; crm.team company_id and operations; sales_team
- **Effects:** Which teams can be selected or administered changes with access.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-100)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a Sales Administrator and a team in an inactive company, when the administrator accesses it through the normal ORM, then the group grant does not override the company boundary. No matching existing test found in the reviewed sources.

<a id="crm-br-101"></a>
#### CRM-BR-101 — Point of Sale managers gain team operations

- **Rule:** **When** a Point of Sale manager accesses sales teams, **if** the `pos_sale` grant is active, **then** the manager receives create, read, update and delete rights on sales teams within the same company restriction.
- **Exceptions:** This does not by itself grant CRM lead access.
- **Actor:** Point of Sale manager
- **Entry point:** pos_sale_rule_pos_channel_pos_manager
- **Applicability:** Enforced by default; Configuration-dependent: Point of Sale manager group; crm.team operations and company_id; pos_sale, sales_team
- **Effects:** A manager can change team data that CRM uses.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-101)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a Point of Sale manager without the Sales Administrator role, when editing a team in an active company, then the POS grant supplies the team operation but not access to its leads. No matching existing test found in the reviewed sources.

<a id="crm-br-102"></a>
#### CRM-BR-102 — Portal read is limited to assigned partner hierarchy

- **Rule:** **When** a portal user reads a CRM record, **if** the assigned partner is the user's commercial partner or its descendant and the company restriction also allows access, **then** the portal grant allows reading the record.
- **Exceptions:** Despite its name, the row grants only read, not generic write. Dedicated portal actions have their own authorization checks and elevated writes.
- **Actor:** Portal user
- **Entry point:** assigned_lead_portal_rule_1
- **Applicability:** Optional or inactive branch; Configuration-dependent: installed portal extension and assigned partner; crm.lead partner_assigned_id and company_id; website_crm_partner_assign and crm; Policy intent unresolved
- **Effects:** The portal user cannot infer that a readable record can be edited by an ordinary model write.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-102); conflicting wording and the evidence needed to resolve intent are noted in the appendix.
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given two CRM records assigned to unrelated commercial partners, when one of those partners uses the portal, then the grant reaches only the record in that partner's hierarchy. Existing test evidence: addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_lead_access_right::L158-L169.

<a id="crm-br-103"></a>
#### CRM-BR-103 — Authorized portal updates are limited to dedicated methods

- **Rule:** **When** an assigned partner uses a dedicated portal edit method, **if** the commercial-partner hierarchy passes the portal check, **then** the method uses elevated rights to update the fields supported by its entry point.
- **Exceptions:** The general details method updates expected revenue, probability, priority and deadline; contact and stage changes have separate methods. This does not grant ordinary ORM write permission.
- **Actor:** Assigned portal partner
- **Entry point:** update_lead_portal, update_contact_details_from_portal, update_stage_from_portal
- **Applicability:** Optional or inactive branch; Configuration-dependent: assigned partner portal; crm.lead portal-controlled fields; website_crm_partner_assign
- **Effects:** The authorization check precedes the elevated write, and CRM model effects and constraints still run.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-103)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an unrelated portal user, when the user calls a dedicated edit path for another partner's CRM record, then authorization rejects it before the elevated write. Existing test evidence: addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_lead_update::L184-L248.

<a id="crm-br-104"></a>
#### CRM-BR-104 — Pipeline opens filtered to the current salesperson

- **Rule:** **When** a user opens Pipeline, **if** the action's default search filters are retained, **then** the pipeline initially shows opportunities assigned to the current user.
- **Exceptions:** The search filter can be removed; only the access rows determine which other opportunities can then be reached. The Leads screen follows its own search and type action.
- **Actor:** Sales user
- **Entry point:** crm.crm_lead_action_pipeline
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead type, user_id and action context; crm
- **Effects:** The initial list can show fewer records than the user's grant permits.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-104)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an All Documents user with teammates' accessible opportunities, when they clear the default Pipeline filter, then those opportunities can appear without a permissions change. No matching existing test found in the reviewed sources.

<a id="crm-br-105"></a>
#### CRM-BR-105 — Similar-lead count may exceed openable matches

- **Rule:** **When** a CRM form shows the similar-lead count, **if** potentially similar records exist outside the user's ordinary access, **then** the elevated count can include records that the user cannot open.
- **Exceptions:** The count and the action opening the matches are different: normal read access still determines which duplicate records can be opened.
- **Actor:** Sales user
- **Entry point:** duplicate_lead_count and action_show_potential_duplicates
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead duplicate_lead_count, duplicate_lead_ids and ORM read access; crm
- **Effects:** The indicator may signal that an owner or administrator should review inaccessible matches without exposing the records themselves.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-105)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner); Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given a duplicate hidden by the lead company restriction, when a user sees the count and opens Similar Leads, then the count may include the inaccessible record but the user cannot open it. No matching existing test found in the reviewed sources.

<a id="crm-br-106"></a>
#### CRM-BR-106 — Sales groups grant CRM contact operations

- **Rule:** **When** a sales user reads, creates or updates a contact used by CRM, **if** the user's sales group grant and applicable contact restrictions allow the operation, **then** the CRM access rows grant read, create and update without granting delete through those rows.
- **Exceptions:** Other installed groups may contribute grants, and group-less records still restrict reach.
- **Actor:** Sales user
- **Entry point:** CRM contact ir.access records
- **Applicability:** Enforced by default; Configuration-dependent: salesperson group; res.partner operations used by crm.lead; crm and base
- **Effects:** An authorized user can link or update contact information from CRM.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-106)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a user relying only on the CRM contact grants, when updating a linked customer, then the CRM grant provides update but does not itself grant delete. No matching existing test found in the reviewed sources.

<a id="crm-br-107"></a>
#### CRM-BR-107 — CRM activity reporting follows its own access rows

- **Rule:** **When** an activity report is queried, **if** the user has a CRM reporting grant, **then** Own Documents users see report rows for their own or unassigned records and All Documents users see all report rows within the active-company restriction.
- **Exceptions:** These are report-model access rows; they do not replace the lead's model access. The report joins lead messages and only includes mail-message rows with an activity type.
- **Actor:** Sales reporting user
- **Entry point:** crm.activity.report and CRM access rows
- **Applicability:** Enforced by default; Configuration-dependent: sales groups and active companies; crm.activity.report user_id and company_id; crm
- **Effects:** Report access does not increase direct lead access.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-107)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an Own Documents user and a report row for another user's company-compatible lead, when the report is opened, then that row is not granted by Own Documents. No matching existing test found in the reviewed sources.

<a id="crm-br-108"></a>
#### CRM-BR-108 — Configurable CRM automation and server actions

- **Rule:** **When** a configured automation matches a CRM event or a server action is invoked, **if** deployed action definitions target the CRM model, **then** the record changes or notices depend on the action configured in that environment.
- **Exceptions:** The repository provides trigger and action execution; it does not establish customer actions, filters or live effects.
- **Actor:** CRM administrator or automation
- **Entry point:** base.automation._process and ir.actions.server.run
- **Applicability:** Optional or inactive branch; Configuration-dependent: active configured action; crm.lead and configured action targets; base_automation, base
- **Effects:** A live configured action can supplement the behavior cataloged here.
- **Evidence status:** Unverified
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-108)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: CRM automation rules, custom server actions, recycle rules and import practices (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given no deployed CRM automation definition, when a lead changes, then this generic mechanism alone specifies no extra CRM result. No matching existing test found in the reviewed sources.

<a id="crm-br-109"></a>
#### CRM-BR-109 — Recycle actions can archive or delete CRM records

- **Rule:** **When** a recycle entry is validated, **if** a configured recycle rule targets an existing CRM record, **then** the recycle path archives or deletes it according to the rule using elevated access.
- **Exceptions:** Archiving alone need not mark a lead Lost; the configured recycle rules and intended scope are not supplied.
- **Actor:** Data cleanup operator or job
- **Entry point:** data.recycle.record.action_validate
- **Applicability:** Optional or inactive branch; Configuration-dependent: configured CRM recycle rule; crm.lead active or record removal; data_recycle, crm
- **Effects:** Recycling can change what remains in the pipeline or delete a record without the ordinary user grant.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-109)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); CRM automation rules, custom server actions, recycle rules and import practices (CRM System Administrator).
- **Characterization scenario:** Proposed, unexecuted: Given an active record at nonzero probability targeted by an archive rule, when it is recycled, then it can be archived without the explicit Lost action setting its probability to zero. No matching existing test found in the reviewed sources.

<a id="crm-br-110"></a>
#### CRM-BR-110 — CRM links require access to the source chat

- **Rule:** **When** a record is created or updated with a live chat origin, **if** the caller lacks read access to the specified conversation, **then** CRM refuses to link the record to the conversation.
- **Exceptions:** This is a server guard in the live chat extension, not merely a restriction on the chat command. Writes without an origin link do not enter this check.
- **Actor:** Sales or chat user
- **Entry point:** crm.lead.create or write with origin_channel_id
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.origin_channel_id and discuss.channel read access; crm_livechat
- **Effects:** Callers cannot attach a CRM record to an unreadable chat through an ordinary create or update.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-110)
- **Migration decision:** Pending review
- **Owner role:** Security and Access Owner
- **Question to resolve:** Who should be allowed to see, change or act on CRM records and sales teams, and what should the related views expose? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an unreadable conversation, when a caller creates a record with that origin, then the create is rejected. Existing test evidence: addons/crm_livechat/tests/test_discuss_channel_access.py::TestDiscussChannelAccess.test_cannot_link_lead_to_restricted_channel::L39-L65.

### 4.10 Quotation handoff

<a id="crm-br-111"></a>
#### CRM-BR-111 — New Quotation opens a prefilled quotation without closing the opportunity

- **Rule:** **When** a user starts New Quotation, **if** a customer is already linked or the customer step has been completed, **then** CRM opens a quotation form prefilled from the selected opportunity without marking the opportunity Won or Lost.
- **Exceptions:** Defaults include opportunity, customer, source, medium, campaign, tracking reference, origin, company and tags; team and salesperson are passed when set. The form action alone does not save or confirm an order.
- **Actor:** Sales user
- **Entry point:** crm.lead.action_sale_quotations_new and action_new_quotation
- **Applicability:** Enforced by default; Not configuration-dependent; sale.order opportunity_id and quotation context defaults; sale_crm; Policy intent unresolved
- **Effects:** The downstream form receives CRM values but the pipeline outcome is unchanged.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-111); conflicting wording and the evidence needed to resolve intent are noted in the appendix.
- **Migration decision:** Pending review
- **Owner role:** Sales Order Process Owner
- **Question to resolve:** What information should pass from CRM into a quotation, and which sales-order events should change CRM? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Quotation practice after a deal is Won or Lost (Sales Order Process Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a pending opportunity with a customer, when a user opens New Quotation without saving, then the opportunity remains pending and a prefilled quotation form is returned. No matching existing test found in the reviewed sources.

<a id="crm-br-112"></a>
#### CRM-BR-112 — Quotation customer wizard offers match, create or no link

- **Rule:** **When** a salesperson starts a quotation from a record without a customer, **if** the request is made from CRM, **then** the wizard opens with an existing match suggested when found or creation suggested otherwise.
- **Exceptions:** The salesperson can choose a new customer, link an existing customer, or leave the source record unlinked; completion opens the quotation form. The wizard rejects a non-CRM active model.
- **Actor:** Sales user
- **Entry point:** sale_crm.crm_quotation_partner_action, crm.quotation.partner.action_apply
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.partner_id and res.partner; sale_crm
- **Effects:** The wizard can change CRM contact data before an order is saved.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-112)
- **Migration decision:** Pending review
- **Owner role:** Sales Order Process Owner
- **Question to resolve:** What information should pass from CRM into a quotation, and which sales-order events should change CRM? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Quotation practice after a deal is Won or Lost (Sales Order Process Owner); Duplicate-handling and contact-merge practice (Customer Data Steward).
- **Characterization scenario:** Proposed, unexecuted: Given a lead without a linked customer but with a matching email, when the wizard opens, then it suggests the existing contact; choosing no link does not create one. Existing test evidence: addons/sale_crm/tests/test_crm_lead_convert_quotation.py::TestLeadConvertToTicket.test_lead_convert_to_quotation_exist::L48-L77; addons/sale_crm/tests/test_crm_lead_convert_quotation.py::TestLeadConvertToTicket.test_lead_convert_to_quotation_nothing::L99-L120.

<a id="crm-br-113"></a>
#### CRM-BR-113 — Manual order picker narrows opportunity choices

- **Rule:** **When** a user selects an opportunity from a sales order, **if** the form field domain is applied, **then** the picker offers opportunities with the order company or no company.
- **Exceptions:** The string domain is a selection filter. Company consistency on the checked link is a separate server constraint; the domain does not by itself make this a server type constraint.
- **Actor:** Sales order user
- **Entry point:** sale.order.opportunity_id field
- **Applicability:** Enforced by default; Configuration-dependent: order company; sale.order opportunity_id and company_id, crm.lead type and company_id; sale_crm
- **Effects:** An order can carry a link back to the selected opportunity for CRM indicators.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-113)
- **Migration decision:** Pending review
- **Owner role:** Sales Order Process Owner
- **Question to resolve:** What information should pass from CRM into a quotation, and which sales-order events should change CRM? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a lead, an opportunity in another company and a company-less opportunity, when selecting from the form, then only the company-less opportunity of those three passes this domain. No matching existing test found in the reviewed sources.

<a id="crm-br-114"></a>
#### CRM-BR-114 — Quotation count excludes cancelled quotations but the action can include them

- **Rule:** **When** the CRM quotation indicator or list is used, **if** quotations are linked to the opportunity, **then** the count includes draft and sent quotations, while the quotation action's domain also allows cancelled quotations.
- **Exceptions:** The action initially selects a draft search filter; the action's broader domain and the counter are not the same. One matching record can open directly in a form.
- **Actor:** Sales user
- **Entry point:** crm.lead._compute_sale_data and action_view_sale_quotation
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.quotation_count and sale.order state; sale_crm
- **Effects:** The list can include records not counted by the indicator.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-114)
- **Migration decision:** Pending review
- **Owner role:** Sales Order Process Owner
- **Question to resolve:** What information should pass from CRM into a quotation, and which sales-order events should change CRM? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Quotation practice after a deal is Won or Lost (Sales Order Process Owner).
- **Characterization scenario:** Proposed, unexecuted: Given draft, sent and cancelled linked orders, when computing the indicator and reviewing the action domain, then the count is two and the domain can include all three. No matching existing test found in the reviewed sources.

<a id="crm-br-115"></a>
#### CRM-BR-115 — Order totals and counts use nonquotation states

- **Rule:** **When** a CRM order indicator is calculated or the order list opens, **if** linked orders are not draft, sent or cancelled, **then** those orders contribute to the count and total and are within the order action's domain.
- **Exceptions:** The total uses each order's total converted into the opportunity's company currency at the order date. This is not the untaxed confirmation adjustment.
- **Actor:** Sales user
- **Entry point:** crm.lead._compute_sale_data and action_view_sale_order
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead sale_order_count and sale_amount_total; sale_crm
- **Effects:** The order indicator can differ from the quotation count and expected revenue.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-115)
- **Migration decision:** Pending review
- **Owner role:** Sales Order Process Owner
- **Question to resolve:** What information should pass from CRM into a quotation, and which sales-order events should change CRM? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Quotation practice after a deal is Won or Lost (Sales Order Process Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a confirmed order and a cancelled one, when CRM computes the totals, then only the confirmed order contributes. No matching existing test found in the reviewed sources.

<a id="crm-br-116"></a>
#### CRM-BR-116 — Confirmation can raise opportunity expected revenue

- **Rule:** **When** a linked sales order is confirmed, **if** the untaxed order amount exceeds expected revenue and the order currency matches the opportunity company's currency, **then** CRM raises expected revenue to that order's untaxed amount.
- **Exceptions:** Confirmation does not lower the number, sum amounts for this update, or convert a different currency for this comparison. It is not a Won action.
- **Actor:** Sales order user
- **Entry point:** sale.order.action_confirm → crm.lead._update_revenues_from_so
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead.expected_revenue and sale.order amount_untaxed, currency_id, opportunity_id; sale_crm
- **Effects:** CRM adds a tracking message for the change.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-116)
- **Migration decision:** Pending review
- **Owner role:** Sales Order Process Owner
- **Question to resolve:** What information should pass from CRM into a quotation, and which sales-order events should change CRM? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Quotation practice after a deal is Won or Lost (Sales Order Process Owner).
- **Characterization scenario:** Proposed, unexecuted: Given expected revenue of 100 and an untaxed same-currency order of 150, when it is confirmed, then expected revenue becomes 150; a later smaller or other-currency order does not raise it. Existing test evidence: addons/sale_crm/tests/test_sale_crm.py::TestSaleCrm.test_sale_crm_revenue::L10-L63.

<a id="crm-br-117"></a>
#### CRM-BR-117 — Project integration supplies quotation context

- **Rule:** **When** a quotation is prepared from CRM, **if** the CRM/Sales/Project integration is installed, **then** CRM sets a sale-order creation flag and supplies a default project from the opportunity's projects.
- **Exceptions:** The default project can be empty. The flag is not by itself a project creation request.
- **Actor:** Sales user
- **Entry point:** crm.lead._prepare_opportunity_quotation_context
- **Applicability:** Enforced by default; Not configuration-dependent; sale.order context is_sale_order and default_project_id; crm_sale_project
- **Effects:** The downstream order-create path can use this context.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-117)
- **Migration decision:** Pending review
- **Owner role:** Sales Order Process Owner
- **Question to resolve:** What information should pass from CRM into a quotation, and which sales-order events should change CRM? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Quotation practice after a deal is Won or Lost (Sales Order Process Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an opportunity with no projects, when its quotation context is built, then the sale-order flag is set and the project default can be empty. No matching existing test found in the reviewed sources.

<a id="crm-br-118"></a>
#### CRM-BR-118 — First order in the batch can link opportunity projects

- **Rule:** **When** sales orders are created, **if** the CRM sale-order context flag is set and the creating user belongs to the Project user group, **then** the first order is set on its opportunity's projects that have no reinvoiced sale order.
- **Exceptions:** Projects that already have such a link are not overwritten. Later orders in the same create do not drive this side effect.
- **Actor:** Sales user in Project group
- **Entry point:** sale.order.create
- **Applicability:** Enforced by default; Configuration-dependent: Project user group and sale-order context; project.project.reinvoiced_sale_order_id and sale.order.opportunity_id; crm_sale_project
- **Effects:** The new order can be associated with multiple qualifying projects of the first order's opportunity.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-118)
- **Migration decision:** Pending review
- **Owner role:** Sales Order Process Owner
- **Question to resolve:** What information should pass from CRM into a quotation, and which sales-order events should change CRM? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner); Quotation practice after a deal is Won or Lost (Sales Order Process Owner).
- **Characterization scenario:** Proposed, unexecuted: Given two orders created in one batch and eligible projects on both opportunities, when the flagged path runs, then only unlinked projects on the first order's opportunity are updated. No matching existing test found in the reviewed sources.

### 4.11 Mail, activities and meetings

<a id="crm-br-119"></a>
#### CRM-BR-119 — Duplicate and looping inbound messages are dropped

- **Rule:** **When** the mail gateway processes a CRM-bound message, **if** the Message-ID is already processed or being handled, or the message is recognized as a loop, **then** the inbound processing stops before creating or updating the CRM thread.
- **Exceptions:** Loop detection considers bounce headers and sender checks; an ordinary new message can proceed to routing.
- **Actor:** Inbound mail gateway
- **Entry point:** mail.thread.message_process
- **Applicability:** Enforced by default; Configuration-dependent: inbound mail gateway; mail.message.message_id and CRM routing; mail
- **Effects:** Dropping the message prevents a duplicate CRM side effect.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-119)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given an inbound Message-ID already recorded, when that message is received again, then it is ignored rather than creating a second lead. No matching existing test found in the reviewed sources.

<a id="crm-br-120"></a>
#### CRM-BR-120 — Mail routed to an existing lead updates its thread

- **Rule:** **When** an accepted inbound message has a CRM route, **if** the route points to an existing thread that supports message updates, **then** the gateway uses that thread instead of creating another CRM record.
- **Exceptions:** A route without an existing thread can call message_new. Gateway context avoids subscribing the gateway user during this processing.
- **Actor:** Inbound mail gateway
- **Entry point:** mail.thread._message_route_process
- **Applicability:** Enforced by default; Configuration-dependent: inbound routing and aliases; crm.lead thread and mail.message; mail and crm
- **Effects:** The message is associated with the existing lead or opportunity.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-120)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a reply correctly routed to an existing opportunity, when the gateway processes it, then an additional CRM record is not created. No matching existing test found in the reviewed sources.

<a id="crm-br-121"></a>
#### CRM-BR-121 — Lead creation notices use a team-linked event type

- **Rule:** **When** CRM posts the creation event, **if** recipients follow applicable creation event subscriptions, **then** the lead creation event is related back to the sales team and can notify eligible team followers.
- **Exceptions:** The CRM record's own creation subtype is hidden and not default-subscribed; the team creation subtype is default-subscribed. Actual message delivery remains outside this catalog.
- **Actor:** CRM notification process
- **Entry point:** crm.lead._creation_subtype and team creation subtype
- **Applicability:** Enforced by default; Configuration-dependent: follower subscriptions and team; mail.message.subtype and mail.followers; crm and mail
- **Effects:** Team subscription preferences can produce different recipients than the lead's own preferences.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-121)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).

<a id="crm-br-122"></a>
#### CRM-BR-122 — Stage and outcome notices follow tracked-event priority

- **Rule:** **When** CRM selects a notification subtype for a tracked change, **if** the change qualifies as a Won-stage move, lost reason, other stage change, restoration or loss, **then** CRM selects the first applicable event and uses the configured lead or related-team follower subscriptions.
- **Exceptions:** The precedence is Won-stage change, populated lost reason, other stage change, restored status, then Lost status. Lead subtypes default off; team stage and Won use the subtype default, while team Lost and Restored default off explicitly.
- **Actor:** CRM notification process
- **Entry point:** crm.lead._track_log_get_default_subtype
- **Applicability:** Enforced by default; Configuration-dependent: follower subscriptions and team; crm.lead stage_id, won_status, lost_reason_id and mail.message.subtype; crm and mail
- **Effects:** Different event types can notify different followers.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-122)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).
- **Characterization scenario:** Proposed, unexecuted: Given a tracked move into Won, when the subtype is selected, then it is Won rather than ordinary Stage Changed. No matching existing test found in the reviewed sources.

<a id="crm-br-123"></a>
#### CRM-BR-123 — Replies from CRM use the sales team address

- **Rule:** **When** CRM builds a reply address for an outgoing message, **if** the CRM record has a sales team, **then** CRM asks the team for its reply address.
- **Exceptions:** For a record with no team, CRM uses the ordinary mail-thread reply address logic. The actual alias must be confirmed from deployment.
- **Actor:** CRM notification process or message recipient
- **Entry point:** crm.lead._notify_get_reply_to
- **Applicability:** Enforced by default; Configuration-dependent: team alias and inbound routing; crm.lead.team_id and team alias; crm and mail
- **Effects:** Replies can route to the team rather than a generic CRM address.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-123)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Live email aliases, inbound mail setup and external enrichment or generation responses, as applicable (Integration Owner); Configured stages, teams, members, capacities, team pauses and assignment filters (Sales Operations Manager).

<a id="crm-br-124"></a>
#### CRM-BR-124 — Meetings opened from CRM activities retain the opportunity

- **Rule:** **When** a user opens a calendar meeting from an activity, **if** the activity belongs to a CRM opportunity, **then** the calendar action is prefilled with the CRM meeting context and linked opportunity.
- **Exceptions:** An activity on another model follows the ordinary activity meeting behavior. Scheduling can preselect the opportunity's customer and the organizer through the CRM context.
- **Actor:** Activity owner or scheduler
- **Entry point:** mail.activity.action_create_calendar_event
- **Applicability:** Enforced by default; Not configuration-dependent; mail.activity res_model and res_id; calendar.event opportunity_id; crm and calendar
- **Effects:** The meeting remains associated with the CRM record.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-124)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone?
- **Characterization scenario:** Proposed, unexecuted: Given a CRM activity and an otherwise similar non-CRM activity, when a meeting is opened from each, then only the CRM activity receives the opportunity context. No matching existing test found in the reviewed sources.

<a id="crm-br-125"></a>
#### CRM-BR-125 — Standalone CRM meeting creation is logged

- **Rule:** **When** a calendar event is created, **if** the event links to a CRM record and has no meeting activity, **then** the event creation logs the meeting on the CRM record.
- **Exceptions:** With an existing meeting activity, this specific log is not added by the calendar create hook.
- **Actor:** Meeting organizer
- **Entry point:** calendar.event.create → crm.lead.log_meeting
- **Applicability:** Enforced by default; Not configuration-dependent; calendar.event opportunity_id and meeting_activity_ids and CRM chatter; crm and calendar
- **Effects:** The CRM history includes the meeting without requiring a separate manual note.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-125)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone?
- **Characterization scenario:** Proposed, unexecuted: Given a linked standalone meeting and a linked activity-generated meeting, when they are created, then only the standalone meeting triggers this specific CRM log. No matching existing test found in the reviewed sources.

<a id="crm-br-126"></a>
#### CRM-BR-126 — Partner's portal edit only manages their own activity

- **Rule:** **When** an authorized partner saves portal details with an activity deadline, **if** an activity exists for the current portal user or a new one is needed, **then** CRM changes the first activity belonging to the user or creates a new activity assigned to that user.
- **Exceptions:** The edit does not change another user's activity. If no deadline is provided, this path neither creates nor updates an activity.
- **Actor:** Assigned portal partner
- **Entry point:** crm.lead.update_lead_portal
- **Applicability:** Optional or inactive branch; Configuration-dependent: assigned partner portal; mail.activity user_id, activity_type_id, summary and date_deadline; website_crm_partner_assign
- **Effects:** A portal change can schedule work without reassigning work belonging to another user.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-126)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given only an activity belonging to a different user, when the authorized portal partner adds a deadline, then a new activity is created for the portal user. No matching existing test found in the reviewed sources.

<a id="crm-br-127"></a>
#### CRM-BR-127 — CRM SMS is offered from eligible opportunity lists

- **Rule:** **When** an opportunity list is used with CRM SMS installed, **if** the view's SMS action is available for the record, **then** CRM opens an SMS composer for the selected CRM recipient records.
- **Exceptions:** The opportunity-row multi composer action is hidden for Lost records and removed in the reporting list. This is a view condition, not a universal prohibition on SMS.
- **Actor:** Sales user
- **Entry point:** CRM SMS opportunity list and sms.composer actions
- **Applicability:** Enforced by default; Not configuration-dependent; crm.lead and sms.composer recipients; crm_sms
- **Effects:** The composer lets a user initiate a message without changing the pipeline outcome.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-127)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).

<a id="crm-br-128"></a>
#### CRM-BR-128 — Website visitor SMS can use a CRM lead's number

- **Rule:** **When** a website visitor is contacted by SMS, **if** the visitor has no linked contact and a linked lead has a usable number, **then** the composer uses a qualifying CRM lead as the recipient source.
- **Exceptions:** If the ordinary visitor check already supplies a recipient or no lead has a number, the extension falls back to normal website SMS behavior.
- **Actor:** Website or marketing user
- **Entry point:** website.visitor._prepare_sms_composer_context
- **Applicability:** Enforced by default; Not configuration-dependent; website.visitor lead_ids, partner_id and crm.lead phone; website_crm_sms
- **Effects:** The recipient may come from the CRM data rather than a visitor contact.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-128)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Website, chat, survey and event channels in use (Marketing Operations Manager).

<a id="crm-br-129"></a>
#### CRM-BR-129 — Campaign reporting can include lead counts

- **Rule:** **When** campaign statistics are prepared, **if** the mailing has a responsible user with CRM read access and eligible attributed records, **then** the statistics can include the related CRM lead or opportunity count.
- **Exceptions:** The stat is omitted if the responsible user, read permission, or applicable count is absent; this does not create a CRM record.
- **Actor:** Mailing owner or recipient of statistics
- **Entry point:** mailing.mailing._prepare_statistics_email_values
- **Applicability:** Optional or inactive branch; Configuration-dependent: campaign mailing with CRM attribution; mailing.mailing.crm_lead_count and CRM campaign attribution; mass_mailing_crm
- **Effects:** The person reviewing the mailing can see the CRM result of the campaign.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-129)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Installed add-on list and states, including custom and licensed add-ons (CRM System Administrator); Live group memberships and changed or added access records (Security and Access Owner).

<a id="crm-br-130"></a>
#### CRM-BR-130 — Removing CRM records clears matching meeting links

- **Rule:** **When** a lead or opportunity is deleted, **if** calendar meetings refer to the deleted record using the CRM resource link, **then** CRM clears the affected resource references before deleting the lead or opportunity.
- **Exceptions:** This is distinct from the merge path, which transfers meeting dependencies to the survivor before removing duplicates.
- **Actor:** Sales Administrator or authorized cleanup process
- **Entry point:** crm.lead.unlink
- **Applicability:** Enforced by default; Not configuration-dependent; calendar.event res_id and res_model_id; crm and calendar
- **Effects:** Meetings can remain in the calendar without a stale record reference.
- **Evidence status:** Source-confirmed
- **Evidence:** [Evidence appendix entry](#evidence-crm-br-130)
- **Migration decision:** Pending review
- **Owner role:** Sales Operations Manager
- **Question to resolve:** Which incoming messages, subscriptions and activities should affect the CRM record or notify someone? Missing evidence: Live group memberships and changed or added access records (Security and Access Owner).
- **Characterization scenario:** Proposed, unexecuted: Given a deletable opportunity with a calendar meeting pointing to it, when the opportunity is removed, then the meeting remains without its old CRM resource link. No matching existing test found in the reviewed sources.

## 5. Evidence appendix

Locators are repository-relative and pinned to the analyzed revision. In an evidence label, a record ID names installed data or a view; a symbol names code. Tests and descriptive text are never enforcement.

<a id="evidence-crm-br-001"></a>
### Evidence for CRM-BR-001
[CRM-BR-001 rule record](#crm-br-001)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `odoo/orm/models.py::BaseModel._add_missing_default_values::L1625-L1657` | — |
| Enforces | symbol/record | `odoo/orm/models.py::BaseModel.default_get::L1317-L1355` | — |

<a id="evidence-crm-br-002"></a>
### Evidence for CRM-BR-002
[CRM-BR-002 rule record](#crm-br-002)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Shipped default | symbol/record | `addons/crm/models/crm_lead.py::CrmLead::L99-L113` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_date_open::L345-L350` | — |

<a id="evidence-crm-br-003"></a>
### Evidence for CRM-BR-003
[CRM-BR-003 rule record](#crm-br-003)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Shipped default | symbol/record | `addons/crm/models/crm_lead.py::CrmLead::L123-L130` | — |

<a id="evidence-crm-br-004"></a>
### Evidence for CRM-BR-004
[CRM-BR-004 rule record](#crm-br-004)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Shipped default | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_lead_all_leads::L1018-L1031` | — |
| Shipped default | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_lead_action_pipeline::L1149-L1163` | — |

<a id="evidence-crm-br-005"></a>
### Evidence for CRM-BR-005
[CRM-BR-005 rule record](#crm-br-005)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/base_import/models/base_import.py::Base_ImportImport.execute_import::L1534-L1591` | — |
| Extension | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.create::L728-L758` | — |

<a id="evidence-crm-br-006"></a>
### Evidence for CRM-BR-006
[CRM-BR-006 rule record](#crm-br-006)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.message_new::L2104-L2126` | — |
| Enforces | symbol/record | `addons/mail/models/mail_thread.py::MailThread._message_route_process::L1394-L1458` | — |

<a id="evidence-crm-br-007"></a>
### Evidence for CRM-BR-007
[CRM-BR-007 rule record](#crm-br-007)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._alias_get_creation_values::L171-L181` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.message_new::L2104-L2126` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_team_alias_helper::L785-L856` | — |

<a id="evidence-crm-br-008"></a>
### Evidence for CRM-BR-008
[CRM-BR-008 rule record](#crm-br-008)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Shipped default | symbol/record | `addons/website_crm/data/ir_model_data.xml::crm.model_crm_lead::L5-L9` | — |
| Enforces | symbol/record | `addons/website/controllers/form.py::WebsiteForm.insert_record::L255-L265` | — |
| Extension | symbol/record | `addons/website_crm/models/crm_lead.py::CrmLead.website_form_input_filter::L47-L64` | — |
| Extension | symbol/record | `addons/website_crm/controllers/website_form.py::WebsiteForm.insert_record::L58-L91` | — |

<a id="evidence-crm-br-009"></a>
### Evidence for CRM-BR-009
[CRM-BR-009 rule record](#crm-br-009)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_livechat/models/chatbot_script_step.py::ChatbotScriptStep._chatbot_crm_prepare_lead_values::L19-L38` | — |
| Extension | symbol/record | `addons/crm_livechat/models/chatbot_script_step.py::ChatbotScriptStep._process_step_create_lead::L48-L71` | — |
| Corroborating test | symbol/record | `addons/crm_livechat/tests/test_chatbot_lead.py::CrmChatbotCase.test_chatbot_create_lead_public_user::L9-L23` | — |
| Corroborating test | symbol/record | `addons/crm_livechat/tests/test_chatbot_lead.py::CrmChatbotCase.test_chatbot_create_lead_company::L43-L76` | — |

<a id="evidence-crm-br-010"></a>
### Evidence for CRM-BR-010
[CRM-BR-010 rule record](#crm-br-010)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_livechat/models/discuss_channel.py::DiscussChannel.execute_command_lead::L27-L47` | — |
| Extension | symbol/record | `addons/crm_livechat/models/discuss_channel.py::DiscussChannel._prepare_lead_create_values::L55-L67` | — |
| Corroborating test | symbol/record | `addons/crm_livechat/tests/test_crm_lead.py::TestLivechatLead.test_crm_lead_creation_guest::L27-L64` | — |

<a id="evidence-crm-br-011"></a>
### Evidence for CRM-BR-011
[CRM-BR-011 rule record](#crm-br-011)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_livechat/models/chatbot_script_step.py::ChatbotScriptStep._chatbot_crm_prepare_lead_values::L11-L17` | — |
| Extension | symbol/record | `addons/website_crm_livechat/models/discuss_channel.py::DiscussChannel._convert_visitor_to_lead::L10-L19` | — |

<a id="evidence-crm-br-012"></a>
### Evidence for CRM-BR-012
[CRM-BR-012 rule record](#crm-br-012)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/survey_crm/models/survey_user_input.py::SurveyUser_Input._mark_done::L11-L29` | — |
| Extension | symbol/record | `addons/survey_crm/models/survey_user_input.py::SurveyUser_Input._create_leads_from_generative_answers::L30-L46` | — |
| Extension | symbol/record | `addons/survey_crm/models/survey_user_input.py::SurveyUser_Input._prepare_common_survey_lead_values::L48-L66` | — |
| Corroborating test | symbol/record | `addons/survey_crm/tests/test_survey_crm.py::TestSurveyCrm.test_survey_with_lead_generation_logged_in::L127-L134` | — |
| Corroborating test | symbol/record | `addons/survey_crm/tests/test_survey_crm.py::TestSurveyCrm.test_survey_with_lead_generation_public::L136-L142` | — |

<a id="evidence-crm-br-013"></a>
### Evidence for CRM-BR-013
[CRM-BR-013 rule record](#crm-br-013)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/event_crm/models/event_registration.py::EventRegistration._apply_lead_generation_rules::L96-L117` | — |
| Extension | symbol/record | `addons/event_crm/models/event_lead_rule.py::EventLeadRule._run_on_registrations::L118-L196` | — |
| Extension | symbol/record | `addons/event_crm_sale/models/event_registration.py::EventRegistration._get_lead_grouping::L12-L49` | — |
| Extension | symbol/record | `addons/event_crm/models/event_event.py::EventEvent.action_generate_leads::L43-L82` | — |
| Extension | symbol/record | `addons/event_crm/models/event_lead_request.py::EventLeadRequest._cron_generate_leads::L34-L79` | — |
| Shipped default | symbol/record | `addons/event_crm/data/ir_cron_data.xml::ir_cron_generate_leads::L5-L13` | — |
| Corroborating test | symbol/record | `addons/event_crm/tests/test_event_crm_flow.py::TestEventCrmFlow.test_event_crm_trigger_done::L204-L222` | — |

<a id="evidence-crm-br-014"></a>
### Evidence for CRM-BR-014
[CRM-BR-014 rule record](#crm-br-014)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_event_crm/models/event_registration.py::EventRegistration._get_lead_values::L29-L36` | — |
| Extension | symbol/record | `addons/website_event_crm/models/event_registration.py::EventRegistration._get_lead_description_registration::L11-L22` | — |
| Extension | symbol/record | `addons/website_event_crm/models/event_registration.py::EventRegistration._get_lead_description_fields::L24-L27` | — |

<a id="evidence-crm-br-015"></a>
### Evidence for CRM-BR-015
[CRM-BR-015 rule record](#crm-br-015)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/event_crm/models/event_registration.py::EventRegistration.write::L52-L84` | — |
| Extension | symbol/record | `addons/event_crm/models/event_registration.py::EventRegistration._update_leads::L119-L183` | — |
| Corroborating test | symbol/record | `addons/event_crm/tests/test_event_crm_flow.py::TestEventCrmFlow.test_event_crm_flow_batch_update::L106-L142` | — |

<a id="evidence-crm-br-016"></a>
### Evidence for CRM-BR-016
[CRM-BR-016 rule record](#crm-br-016)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_mail_plugin/controllers/mail_plugin.py::MailPluginController.crm_lead_create::L88-L119` | — |

<a id="evidence-crm-br-017"></a>
### Evidence for CRM-BR-017
[CRM-BR-017 rule record](#crm-br-017)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_iap_mine/models/crm_iap_lead_mining_request.py::CrmIapLeadMiningRequest._perform_request::L191-L225` | — |
| Extension | symbol/record | `addons/crm_iap_mine/models/crm_iap_lead_mining_request.py::CrmIapLeadMiningRequest._create_leads_from_response::L230-L265` | — |

<a id="evidence-crm-br-018"></a>
### Evidence for CRM-BR-018
[CRM-BR-018 rule record](#crm-br-018)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_iap_reveal/models/crm_reveal_rule.py::CrmRevealRule._process_lead_generation::L191-L211` | — |
| Extension | symbol/record | `addons/website_crm_iap_reveal/models/crm_reveal_rule.py::CrmRevealRule._perform_reveal_service::L293-L326` | — |
| Extension | symbol/record | `addons/website_crm_iap_reveal/models/crm_reveal_rule.py::CrmRevealRule._create_lead_from_response::L331-L365` | — |
| Shipped default | symbol/record | `addons/website_crm_iap_reveal/data/ir_cron_data.xml::ir_cron_crm_reveal_lead::L5-L13` | — |

<a id="evidence-crm-br-019"></a>
### Evidence for CRM-BR-019
[CRM-BR-019 rule record](#crm-br-019)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Supporting context | symbol/record | `addons/crm_iap_enrich/models/crm_lead.py::CrmLead.iap_enrich::L106-L156` | — |
| Supporting context | symbol/record | `addons/crm_iap_mine/models/crm_iap_lead_mining_request.py::CrmIapLeadMiningRequest._iap_contact_mining::L226-L228` | — |
| Supporting context | symbol/record | `addons/website_crm_iap_reveal/models/crm_reveal_rule.py::CrmRevealRule._iap_contact_reveal::L327-L329` | — |

<a id="evidence-crm-br-020"></a>
### Evidence for CRM-BR-020
[CRM-BR-020 rule record](#crm-br-020)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.create_opp_portal::L300-L325` | — |
| Corroborating test | symbol/record | `addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_lead_creation::L171-L182` | — |

<a id="evidence-crm-br-021"></a>
### Evidence for CRM-BR-021
[CRM-BR-021 rule record](#crm-br-021)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.copy_data::L954-L969` | — |

<a id="evidence-crm-br-022"></a>
### Evidence for CRM-BR-022
[CRM-BR-022 rule record](#crm-br-022)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_iap_reveal/models/crm_reveal_rule.py::CrmRevealRule._unlink_unrelevant_reveal_view::L212-L224` | — |
| Extension | symbol/record | `addons/website_crm_iap_reveal/controllers/website_form.py::ContactController._handle_website_form::L11-L18` | — |

<a id="evidence-crm-br-023"></a>
### Evidence for CRM-BR-023
[CRM-BR-023 rule record](#crm-br-023)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_stage_id::L339-L343` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._stage_find::L1001-L1025` | — |
| Shipped default | symbol/record | `addons/crm/data/crm_stage_data.xml::stage_lead1::L3-L6` | — |
| Shipped default | symbol/record | `addons/crm/data/crm_stage_data.xml::stage_lead2::L7-L10` | — |
| Shipped default | symbol/record | `addons/crm/data/crm_stage_data.xml::stage_lead3::L11-L14` | — |
| Shipped default | symbol/record | `addons/crm/data/crm_stage_data.xml::stage_lead4::L15-L20` | — |

<a id="evidence-crm-br-024"></a>
### Evidence for CRM-BR-024
[CRM-BR-024 rule record](#crm-br-024)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_lead_view_form::L3-L22` | — |

<a id="evidence-crm-br-025"></a>
### Evidence for CRM-BR-025
[CRM-BR-025 rule record](#crm-br-025)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_lead_view_form::L3-L22` | — |

<a id="evidence-crm-br-026"></a>
### Evidence for CRM-BR-026
[CRM-BR-026 rule record](#crm-br-026)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.write::L760-L822` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._check_won_validity::L256-L261` | — |

<a id="evidence-crm-br-027"></a>
### Evidence for CRM-BR-027
[CRM-BR-027 rule record](#crm-br-027)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_stage.py::CrmStage.write::L70-L85` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_won_status::L562-L570` | — |

<a id="evidence-crm-br-028"></a>
### Evidence for CRM-BR-028
[CRM-BR-028 rule record](#crm-br-028)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_stage.py::CrmStage.write::L70-L85` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_probabilities::L508-L516` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_won_status::L562-L570` | — |

<a id="evidence-crm-br-029"></a>
### Evidence for CRM-BR-029
[CRM-BR-029 rule record](#crm-br-029)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.update_stage_from_portal::L294-L298` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead._assert_portal_write_access::L37-L42` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.write::L760-L822` | — |

<a id="evidence-crm-br-030"></a>
### Evidence for CRM-BR-030
[CRM-BR-030 rule record](#crm-br-030)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_lead_view_form::L3-L17` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_set_won_rainbowman::L1089-L1091` | — |

<a id="evidence-crm-br-031"></a>
### Evidence for CRM-BR-031
[CRM-BR-031 rule record](#crm-br-031)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_set_won::L1057-L1081` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._stage_find::L1001-L1025` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_stages::L577-L579` | — |
| Conflicting source | symbol/record | `addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_base_corner_cases::L141-L145` | The comment says “set won does not take into account sales team when fetching a won stage”; the Sales Operations Manager should confirm whether a team-only stage is intended. |

<a id="evidence-crm-br-032"></a>
### Evidence for CRM-BR-032
[CRM-BR-032 rule record](#crm-br-032)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.write::L760-L822` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_date_closed::L261-L306` | — |

<a id="evidence-crm-br-033"></a>
### Evidence for CRM-BR-033
[CRM-BR-033 rule record](#crm-br-033)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.create::L728-L744` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._check_won_validity::L256-L261` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_date_closed::L261-L283` | — |

<a id="evidence-crm-br-034"></a>
### Evidence for CRM-BR-034
[CRM-BR-034 rule record](#crm-br-034)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._check_won_validity::L256-L261` | — |
| Supporting context | symbol/record | `odoo/orm/models.py::BaseModel._validate_fields::L1299-L1314` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_set_lost::L1051-L1055` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_pls.py::TestCrmPlsSides.test_won_lost_validity::L740-L798` | — |

<a id="evidence-crm-br-035"></a>
### Evidence for CRM-BR-035
[CRM-BR-035 rule record](#crm-br-035)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_won_status::L562-L570` | — |
| Enforces | symbol/record | `addons/crm/models/crm_stage.py::CrmStage::L27-L37` | — |
| Conflicting source | heading/key | `addons/crm/doc/stage_status.rst::Stage and Status::L3-L22` | The old note defines Won as “stage_id.probability = 100 and stage_id.on_change = True”; neither is a current stage field. Sales Operations Manager should confirm whether the old convention still expresses any required policy. |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_pls.py::TestCrmPlsSides.test_won_lost_validity::L740-L798` | — |

<a id="evidence-crm-br-036"></a>
### Evidence for CRM-BR-036
[CRM-BR-036 rule record](#crm-br-036)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_lead_view_form::L3-L18` | — |
| Supporting context | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_case_tree_view_oppor::L702-L713` | — |

<a id="evidence-crm-br-037"></a>
### Evidence for CRM-BR-037
[CRM-BR-037 rule record](#crm-br-037)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_lost.py::CrmLeadLost.action_lost_reason_apply::L19-L30` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_set_lost::L1051-L1055` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._check_won_validity::L256-L261` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_pls.py::TestLeadLost.test_lead_lost::L874-L943` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_pls.py::TestCrmPlsSides.test_won_lost_validity::L740-L798` | — |

<a id="evidence-crm-br-038"></a>
### Evidence for CRM-BR-038
[CRM-BR-038 rule record](#crm-br-038)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_unarchive::L1031-L1040` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_restore::L1042-L1049` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_pls.py::TestLeadLost.test_lead_lost::L874-L943` | — |

<a id="evidence-crm-br-039"></a>
### Evidence for CRM-BR-039
[CRM-BR-039 rule record](#crm-br-039)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/controllers/main.py::CrmController.crm_lead_case_mark_won::L13-L22` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_set_won::L1057-L1081` | — |

<a id="evidence-crm-br-040"></a>
### Evidence for CRM-BR-040
[CRM-BR-040 rule record](#crm-br-040)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/controllers/main.py::CrmController.crm_lead_case_mark_lost::L24-L33` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_set_lost::L1051-L1055` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._check_won_validity::L256-L261` | — |

<a id="evidence-crm-br-041"></a>
### Evidence for CRM-BR-041
[CRM-BR-041 rule record](#crm-br-041)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/digest.py::DigestDigest._compute_kpi_crm_opportunities_won_value::L20-L27` | — |
| Supporting context | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_won_status::L562-L570` | The digest indicator uses a different definition from pipeline status. Sales Operations Manager should confirm which definition is intended for reporting. |

<a id="evidence-crm-br-042"></a>
### Evidence for CRM-BR-042
[CRM-BR-042 rule record](#crm-br-042)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_team_id::L286-L300` | — |
| Enforces | symbol/record | `addons/sales_team/models/crm_team.py::CrmTeam._get_default_team_id::L19-L81` | — |

<a id="evidence-crm-br-043"></a>
### Evidence for CRM-BR-043
[CRM-BR-043 rule record](#crm-br-043)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_company_id::L302-L337` | — |

<a id="evidence-crm-br-044"></a>
### Evidence for CRM-BR-044
[CRM-BR-044 rule record](#crm-br-044)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead::L99-L113` | — |
| Supporting context | symbol/record | `odoo/orm/models.py::BaseModel.write::L3985-L3990` | — |
| Enforces | symbol/record | `odoo/orm/models.py::BaseModel._check_company::L3351-L3439` | — |

<a id="evidence-crm-br-045"></a>
### Evidence for CRM-BR-045
[CRM-BR-045 rule record](#crm-br-045)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/models/crm_lead.py::CrmLead::L103-L113` | — |
| Supporting context | symbol/record | `odoo/orm/fields_relational.py::_Relational.get_comodel_domain::L91-L101` | — |

<a id="evidence-crm-br-046"></a>
### Evidence for CRM-BR-046
[CRM-BR-046 rule record](#crm-br-046)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.write::L760-L784` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_date_open::L345-L350` | — |
| Supporting context | symbol/record | `addons/crm/models/crm_lead.py::CrmLead::L99-L113` | — |

<a id="evidence-crm-br-047"></a>
### Evidence for CRM-BR-047
[CRM-BR-047 rule record](#crm-br-047)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/sales_team/models/crm_team_member.py::CrmTeamMember.create::L153-L171` | — |
| Enforces | symbol/record | `addons/sales_team/models/crm_team_member.py::CrmTeamMember.write::L173-L189` | — |
| Enforces | symbol/record | `addons/sales_team/models/crm_team_member.py::CrmTeamMember._synchronize_memberships::L191-L213` | — |
| Enforces | symbol/record | `addons/sales_team/models/crm_team_member.py::CrmTeamMember._constrains_membership::L42-L76` | — |
| Enforces | symbol/record | `addons/sales_team/models/crm_team_member.py::CrmTeamMember._constrains_company_membership::L78-L86` | — |

<a id="evidence-crm-br-048"></a>
### Evidence for CRM-BR-048
[CRM-BR-048 rule record](#crm-br-048)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._assign_userless_lead_in_team::L1423-L1433` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.message_new::L2104-L2126` | — |
| Extension | symbol/record | `addons/crm_livechat/models/chatbot_script_step.py::ChatbotScriptStep._process_step_create_lead::L48-L71` | — |

<a id="evidence-crm-br-049"></a>
### Evidence for CRM-BR-049
[CRM-BR-049 rule record](#crm-br-049)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Shipped default | symbol/record | `addons/crm/data/ir_cron_data.xml::ir_cron_crm_lead_assign::L3-L12` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._cron_assign_leads::L187-L209` | — |

<a id="evidence-crm-br-050"></a>
### Evidence for CRM-BR-050
[CRM-BR-050 rule record](#crm-br-050)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/res_config_settings.py::ResConfigSettings.action_crm_assign_leads::L173-L175` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam.action_assign_leads::L211-L222` | — |

<a id="evidence-crm-br-051"></a>
### Evidence for CRM-BR-051
[CRM-BR-051 rule record](#crm-br-051)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/views/crm_team_views.xml::sales_team_form_view_in_crm::L134-L150` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam.action_assign_leads::L211-L222` | — |

<a id="evidence-crm-br-052"></a>
### Evidence for CRM-BR-052
[CRM-BR-052 rule record](#crm-br-052)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._allocate_leads::L429-L482` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._cron_assign_leads::L187-L209` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam.action_assign_leads::L211-L222` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._allocate_leads_deduplicate::L558-L604` | — |

<a id="evidence-crm-br-053"></a>
### Evidence for CRM-BR-053
[CRM-BR-053 rule record](#crm-br-053)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._allocate_leads::L458-L472` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._allocate_leads_deduplicate::L558-L604` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._allocate_leads::L523-L548` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._get_lead_duplicates::L1891-L1921` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_assign_duplicates::L209-L266` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_merge_assign_keep_master_team::L724-L764` | — |

<a id="evidence-crm-br-054"></a>
### Evidence for CRM-BR-054
[CRM-BR-054 rule record](#crm-br-054)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._get_lead_to_assign_domain::L606-L611` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._assign_and_convert_leads::L613-L756` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_assign_preferred_domain::L523-L581` | — |

<a id="evidence-crm-br-055"></a>
### Evidence for CRM-BR-055
[CRM-BR-055 rule record](#crm-br-055)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/views/crm_team_member_views.xml::crm_team_member_view_form::L35-L56` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team_member.py::CrmTeamMember._onchange_assignment_rules::L48-L56` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._assign_and_convert_leads::L667-L693` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_assign_count::L114-L207` | — |

<a id="evidence-crm-br-056"></a>
### Evidence for CRM-BR-056
[CRM-BR-056 rule record](#crm-br-056)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_team_member.py::CrmTeamMember._get_assignment_quota::L117-L126` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team_member.py::CrmTeamMember._compute_lead_day_count::L58-L64` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam.action_assign_leads::L211-L222` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._cron_assign_leads::L187-L209` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_assignment.py::TestLeadAssign.test_assign_quota::L635-L668` | — |

<a id="evidence-crm-br-057"></a>
### Evidence for CRM-BR-057
[CRM-BR-057 rule record](#crm-br-057)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._handle_salesmen_assignment::L1860-L1882` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842` | — |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_to_opportunity_mass.py::CrmLead2opportunityPartnerMass._convert_and_allocate::L134-L142` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_base_w_salesmen::L152-L160` | — |

<a id="evidence-crm-br-058"></a>
### Evidence for CRM-BR-058
[CRM-BR-058 rule record](#crm-br-058)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.assign_partner::L95-L113` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.assign_salesman_of_assigned_partner::L69-L78` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead._compute_date_partner_assign::L30-L35` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/wizard/crm_forward_to_partner.py::CrmLeadForwardToPartner.action_forward::L59-L113` | — |
| Corroborating test | symbol/record | `addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerAssign.test_partner_assign::L50-L96` | — |

<a id="evidence-crm-br-059"></a>
### Evidence for CRM-BR-059
[CRM-BR-059 rule record](#crm-br-059)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.partner_desinterested::L228-L250` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.search_geo_partner::L146-L217` | — |
| Corroborating test | symbol/record | `addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_partner_lead_decline::L136-L147` | — |
| Corroborating test | symbol/record | `addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_partner_lead_decline_spam::L149-L156` | — |

<a id="evidence-crm-br-060"></a>
### Evidence for CRM-BR-060
[CRM-BR-060 rule record](#crm-br-060)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Shipped default | symbol/record | `addons/website_sale/data/data.xml::sales_team.salesteam_website_sales::L21-L23` | — |
| Shipped default | symbol/record | `addons/pos_self_order_sale/data/kiosk_sale_team.xml::pos_sales_team::L4-L6` | — |
| Shipped default | symbol/record | `addons/pos_sale/data/pos_sale_data.xml::sales_team.pos_sales_team::L4-L6` | — |
| Shipped default | symbol/record | `addons/crm/data/crm_team_data.xml::sales_team.pos_sales_team::L11-L13` | — |
| Shipped default | symbol/record | `addons/crm/data/crm_team_data.xml::sales_team.salesteam_website_sales::L7-L9` | — |
| Enforces | symbol/record | `addons/sales_team/models/crm_team.py::CrmTeam._get_default_team_id::L19-L81` | — |

<a id="evidence-crm-br-061"></a>
### Evidence for CRM-BR-061
[CRM-BR-061 rule record](#crm-br-061)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_is_automated_probability::L501-L506` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_probabilities::L508-L516` | — |

<a id="evidence-crm-br-062"></a>
### Evidence for CRM-BR-062
[CRM-BR-062 rule record](#crm-br-062)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_set_automated_probability::L1083-L1087` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_probabilities::L508-L516` | — |

<a id="evidence-crm-br-063"></a>
### Evidence for CRM-BR-063
[CRM-BR-063 rule record](#crm-br-063)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._pls_get_naive_bayes_probabilities::L2174-L2348` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_probabilities::L508-L516` | — |

<a id="evidence-crm-br-064"></a>
### Evidence for CRM-BR-064
[CRM-BR-064 rule record](#crm-br-064)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._handle_won_lost::L905-L951` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._pls_increment_frequencies::L2353-L2376` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._pls_prepare_update_frequency_table::L2478-L2565` | — |

<a id="evidence-crm-br-065"></a>
### Evidence for CRM-BR-065
[CRM-BR-065 rule record](#crm-br-065)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Shipped default | symbol/record | `addons/crm/data/crm_lead_prediction_data.xml::crm_pls_fields_param::L26-L29` | — |
| Shipped default | symbol/record | `addons/crm/data/crm_lead_prediction_data.xml::crm_pls_start_date_param::L30-L33` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._pls_get_safe_start_date::L2615-L2624` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._pls_get_safe_fields::L2626-L2634` | — |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_pls_update.py::CrmLeadPlsUpdate.action_update_crm_lead_probabilities::L27-L36` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._pls_prepare_update_frequency_table::L2478-L2565` | — |

<a id="evidence-crm-br-066"></a>
### Evidence for CRM-BR-066
[CRM-BR-066 rule record](#crm-br-066)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Shipped default | symbol/record | `addons/crm/data/crm_lead_prediction_data.xml::website_crm_score_cron::L36-L44` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._cron_update_automated_probabilities::L2377-L2386` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._update_automated_probabilities::L2402-L2473` | — |

<a id="evidence-crm-br-067"></a>
### Evidence for CRM-BR-067
[CRM-BR-067 rule record](#crm-br-067)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_prorated_revenue::L518-L521` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_recurring_revenue_monthly::L523-L527` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_recurring_revenue_monthly_prorated::L528-L532` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_recurring_revenue_prorated::L533-L536` | — |

<a id="evidence-crm-br-068"></a>
### Evidence for CRM-BR-068
[CRM-BR-068 rule record](#crm-br-068)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead::L249-L252` | — |

<a id="evidence-crm-br-069"></a>
### Evidence for CRM-BR-069
[CRM-BR-069 rule record](#crm-br-069)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.write::L760-L822` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_date_closed::L261-L306` | — |

<a id="evidence-crm-br-070"></a>
### Evidence for CRM-BR-070
[CRM-BR-070 rule record](#crm-br-070)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_potential_lead_duplicates::L572-L627` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_email_domain_criterion::L461-L467` | — |
| Enforces | symbol/record | `addons/iap/tools/iap_tools.py::mail_prepare_for_domain_search::L62-L87` | — |
| Enforces | symbol/record | `addons/phone_validation/models/mail_thread_phone.py::MailThreadPhone._compute_phone_sanitized::L147-L156` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_duplicates_computation::L23-L90` | — |

<a id="evidence-crm-br-071"></a>
### Evidence for CRM-BR-071
[CRM-BR-071 rule record](#crm-br-071)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._get_lead_duplicates::L1891-L1921` | — |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_to_opportunity_mass.py::CrmLead2opportunityPartnerMass._action_convert_and_merge::L95-L131` | — |
| Enforces | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._allocate_leads::L458-L472` | — |
| Supporting context | symbol/record | `odoo/tools/mail.py::email_normalize_all::L923-L933` | — |

<a id="evidence-crm-br-072"></a>
### Evidence for CRM-BR-072
[CRM-BR-072 rule record](#crm-br-072)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/wizard/crm_merge_opportunities.py::CrmMergeOpportunity.default_get::L20-L33` | — |
| Enforces | symbol/record | `addons/crm/wizard/crm_merge_opportunities.py::CrmMergeOpportunity._action_merge_to_opportunity::L88-L90` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_lead_merge_internals::L155-L191` | — |

<a id="evidence-crm-br-073"></a>
### Evidence for CRM-BR-073
[CRM-BR-073 rule record](#crm-br-073)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.merge_opportunity::L1505-L1519` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_opportunity::L1521-L1575` | — |
| Extension | symbol/record | `addons/crm/models/crm_team.py::CrmTeam._allocate_leads_deduplicate::L558-L604` | — |

<a id="evidence-crm-br-074"></a>
### Evidence for CRM-BR-074
[CRM-BR-074 rule record](#crm-br-074)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._sort_by_confidence_level::L1923-L1945` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_opportunity::L1521-L1575` | — |
| Conflicting source | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._sort_by_confidence_level::L1934-L1945` | The comment says “ID: the higher the better”; the descending sort uses a negative ID. The Customer Data Steward should confirm which identity should survive a tie. |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_merge_method::L289-L320` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_lead_merge_internals::L155-L191` | — |

<a id="evidence-crm-br-075"></a>
### Evidence for CRM-BR-075
[CRM-BR-075 rule record](#crm-br-075)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_data::L1460-L1503` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_opportunity::L1521-L1575` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_get_fields_specific::L1590-L1607` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_dependences::L1608-L1621` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_followers::L1688-L1730` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_lead_merge_internals::L155-L191` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_merge.py::TestLeadMerge.test_merge_method_dependencies::L426-L479` | — |

<a id="evidence-crm-br-076"></a>
### Evidence for CRM-BR-076
[CRM-BR-076 rule record](#crm-br-076)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._merge_get_fields_specific::L98-L102` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_get_fields::L1601-L1607` | — |
| Supporting context | symbol/record | `odoo/modules/module_graph.py::ModuleGraph.__iter__::L224-L225` | — |
| Supporting context | symbol/record | `odoo/orm/model_classes.py::add_to_registry::L206-L223` | — |
| Corroborating test | symbol/record | `addons/sale_crm/tests/test_crm_lead_merge.py::TestLeadSaleMerge.test_merge_method_dependencies::L12-L41` | — |

<a id="evidence-crm-br-077"></a>
### Evidence for CRM-BR-077
[CRM-BR-077 rule record](#crm-br-077)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm/models/crm_lead.py::CrmLead._merge_get_fields_specific::L41-L45` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_get_fields::L1601-L1607` | — |
| Supporting context | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._merge_get_fields_specific::L98-L102` | — |
| Supporting context | symbol/record | `odoo/modules/module_graph.py::ModuleGraph.__iter__::L224-L225` | — |
| Supporting context | symbol/record | `odoo/orm/model_classes.py::add_to_registry::L206-L223` | — |
| Corroborating test | symbol/record | `addons/website_crm/tests/test_crm_lead_merge.py::TestLeadVisitorMerge.test_merge_method_dependencies::L11-L42` | — |

<a id="evidence-crm-br-078"></a>
### Evidence for CRM-BR-078
[CRM-BR-078 rule record](#crm-br-078)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/iap_crm/models/crm_lead.py::CrmLead._merge_get_fields::L12-L13` | — |
| Extension | symbol/record | `addons/crm_iap_mine/models/crm_lead.py::CrmLead._merge_get_fields::L12-L13` | — |
| Extension | symbol/record | `addons/crm_iap_enrich/models/crm_lead.py::CrmLead._merge_get_fields_specific::L209-L213` | — |
| Extension | symbol/record | `addons/website_crm_iap_reveal/models/crm_lead.py::CrmLead._merge_get_fields::L14-L15` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead._merge_get_fields::L64-L67` | — |
| Extension | symbol/record | `addons/event_crm/models/crm_lead.py::CrmLead._merge_get_fields::L34-L35` | — |
| Extension | symbol/record | `addons/event_crm/models/crm_lead.py::CrmLead._merge_dependences::L26-L32` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_data::L1460-L1503` | — |

<a id="evidence-crm-br-079"></a>
### Evidence for CRM-BR-079
[CRM-BR-079 rule record](#crm-br-079)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_lead_view_form::L3-L17` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_convert_to_opportunity::L1320-L1326` | — |

<a id="evidence-crm-br-080"></a>
### Evidence for CRM-BR-080
[CRM-BR-080 rule record](#crm-br-080)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._convert_opportunity_data::L1814-L1829` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_base_corner_cases::L126-L151` | — |

<a id="evidence-crm-br-081"></a>
### Evidence for CRM-BR-081
[CRM-BR-081 rule record](#crm-br-081)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_convert_to_opportunity::L1320-L1326` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._handle_partner_assignment::L1844-L1858` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842` | — |

<a id="evidence-crm-br-082"></a>
### Evidence for CRM-BR-082
[CRM-BR-082 rule record](#crm-br-082)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_to_opportunity_mass.py::CrmLead2opportunityPartnerMass.action_apply::L71-L87` | — |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_to_opportunity_mass.py::CrmLead2opportunityPartnerMass._action_convert_and_merge::L95-L132` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.merge_opportunity::L1505-L1519` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_and_merge::L386-L420` | — |

<a id="evidence-crm-br-083"></a>
### Evidence for CRM-BR-083
[CRM-BR-083 rule record](#crm-br-083)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_to_opportunity_mass.py::CrmLead2opportunityPartnerMass._convert_and_allocate::L134-L142` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._handle_salesmen_assignment::L1860-L1882` | — |

<a id="evidence-crm-br-084"></a>
### Evidence for CRM-BR-084
[CRM-BR-084 rule record](#crm-br-084)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_to_opportunity_mass.py::CrmLead2opportunityPartnerMass._convert_and_allocate::L134-L142` | — |
| Enforces | symbol/record | `addons/crm/wizard/crm_lead_to_opportunity_mass.py::CrmLead2opportunityPartnerMass._convert_handle_partner::L144-L151` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._handle_partner_assignment::L1844-L1858` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_link_to_matching_customer::L248-L260` | — |

<a id="evidence-crm-br-085"></a>
### Evidence for CRM-BR-085
[CRM-BR-085 rule record](#crm-br-085)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.partner_interested::L219-L226` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead._assert_portal_write_access::L37-L42` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842` | — |
| Corroborating test | symbol/record | `addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_partner_lead_accept::L131-L134` | — |

<a id="evidence-crm-br-086"></a>
### Evidence for CRM-BR-086
[CRM-BR-086 rule record](#crm-br-086)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/controllers/main.py::CrmController.crm_lead_convert::L35-L44` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.convert_opportunity::L1831-L1842` | — |
| Supporting context | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_convert_to_opportunity::L1320-L1326` | — |

<a id="evidence-crm-br-087"></a>
### Evidence for CRM-BR-087
[CRM-BR-087 rule record](#crm-br-087)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._find_matching_partner::L1950-L1963` | — |
| Enforces | symbol/record | `addons/mail/models/mail_thread.py::MailThread._partner_find_from_emails_single::L2057-L2069` | — |
| Supporting context | symbol/record | `odoo/tools/mail.py::email_normalize_all::L923-L933` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_convert.py::TestLeadConvert.test_lead_convert_corner_cases_matching::L174-L192` | — |

<a id="evidence-crm-br-088"></a>
### Evidence for CRM-BR-088
[CRM-BR-088 rule record](#crm-br-088)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._create_customer::L1965-L1986` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._prepare_customer_values::L2006-L2038` | — |
| Supporting context | symbol/record | `odoo/addons/base/models/res_partner.py::ResPartner._compute_commercial_partner::L597-L601` | — |

<a id="evidence-crm-br-089"></a>
### Evidence for CRM-BR-089
[CRM-BR-089 rule record](#crm-br-089)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_name::L388-L392` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_contact_name::L394-L400` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_partner_name::L402-L408` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_function::L410-L415` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_website::L417-L422` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_lang_id::L424-L438` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_partner_address_values::L444-L448` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_email_from::L450-L455` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_phone::L469-L474` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_partner_sync::L361-L391` | — |

<a id="evidence-crm-br-090"></a>
### Evidence for CRM-BR-090
[CRM-BR-090 rule record](#crm-br-090)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._inverse_email_from::L456-L459` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._inverse_phone::L475-L478` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._get_partner_email_update::L680-L697` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._get_partner_phone_update::L699-L716` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_partner_sync_email_phone::L393-L479` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead.py::TestCRMLead.test_crm_lead_partner_sync_email_phone_corner_cases::L481-L556` | — |

<a id="evidence-crm-br-091"></a>
### Evidence for CRM-BR-091
[CRM-BR-091 rule record](#crm-br-091)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.update_contact_details_from_portal::L286-L292` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead._get_partner_email_update::L44-L48` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead._get_partner_phone_update::L50-L54` | — |

<a id="evidence-crm-br-092"></a>
### Evidence for CRM-BR-092
[CRM-BR-092 rule record](#crm-br-092)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._message_post_after_hook::L2128-L2144` | — |

<a id="evidence-crm-br-093"></a>
### Evidence for CRM-BR-093
[CRM-BR-093 rule record](#crm-br-093)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm/controllers/website_form.py::WebsiteForm.insert_record::L58-L91` | — |
| Supporting context | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._inverse_phone::L475-L478` | — |

<a id="evidence-crm-br-094"></a>
### Evidence for CRM-BR-094
[CRM-BR-094 rule record](#crm-br-094)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `odoo/addons/base/wizard/base_partner_merge.py::BasePartnerMergeAutomaticWizard._update_foreign_keys::L333-L339` | — |
| Enforces | symbol/record | `odoo/addons/base/wizard/base_partner_merge.py::BasePartnerMergeAutomaticWizard._update_foreign_keys_generic::L118-L195` | — |
| Enforces | symbol/record | `odoo/addons/base/wizard/base_partner_merge.py::BasePartnerMergeAutomaticWizard._merge::L444-L505` | — |

<a id="evidence-crm-br-095"></a>
### Evidence for CRM-BR-095
[CRM-BR-095 rule record](#crm-br-095)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/res_partner.py::ResPartner._get_contact_opportunities_domain::L23-L24` | — |
| Enforces | symbol/record | `addons/crm/models/res_partner.py::ResPartner._compute_opportunity_count::L26-L39` | — |
| Enforces | symbol/record | `addons/crm/models/res_partner.py::ResPartner.action_view_opportunity::L51-L61` | — |
| Supporting context | symbol/record | `odoo/orm/fields_relational.py::One2many::L993-L1011` | — |

<a id="evidence-crm-br-096"></a>
### Evidence for CRM-BR-096
[CRM-BR-096 rule record](#crm-br-096)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_iap_enrich/models/crm_lead.py::CrmLead._iap_enrich_leads_cron::L27-L39` | — |
| Extension | symbol/record | `addons/crm_iap_enrich/models/crm_lead.py::CrmLead._process_leads::L51-L104` | — |
| Extension | symbol/record | `addons/crm_iap_enrich/models/crm_lead.py::CrmLead.iap_enrich::L106-L156` | — |
| Extension | symbol/record | `addons/crm_iap_enrich/models/crm_lead.py::CrmLead._iap_enrich_from_response::L158-L207` | — |
| Shipped default | symbol/record | `addons/crm_iap_enrich/data/ir_cron.xml::ir_cron_lead_enrichment::L3-L11` | — |

<a id="evidence-crm-br-097"></a>
### Evidence for CRM-BR-097
[CRM-BR-097 rule record](#crm-br-097)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_rule_personal_lead::L3-L3` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L5-L5` | — |
| Enforces | symbol/record | `odoo/orm/models.py::BaseModel._access_domain::L3603-L3647` | — |
| Shipped default | symbol/record | `addons/sales_team/security/sales_team_security.xml::group_sale_salesman::L8-L14` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_pls.py::TestLeadLost.test_lead_lost_crm_rights::L984-L1009` | — |

<a id="evidence-crm-br-098"></a>
### Evidence for CRM-BR-098
[CRM-BR-098 rule record](#crm-br-098)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_rule_all_lead_1::L4-L4` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_rule_all_lead::L2-L2` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L5-L5` | — |
| Shipped default | symbol/record | `addons/sales_team/security/sales_team_security.xml::group_sale_salesman_all_leads::L16-L22` | — |
| Shipped default | symbol/record | `addons/sales_team/security/sales_team_security.xml::group_sale_manager::L24-L31` | — |
| Enforces | symbol/record | `odoo/orm/models.py::BaseModel._access_domain::L3603-L3647` | — |

<a id="evidence-crm-br-099"></a>
### Evidence for CRM-BR-099
[CRM-BR-099 rule record](#crm-br-099)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L5-L5` | — |
| Enforces | symbol/record | `odoo/orm/models.py::BaseModel._access_domain::L3603-L3647` | — |
| Supporting context | symbol/record | `odoo/orm/models.py::BaseModel.has_access::L3463-L3470` | — |
| Supporting context | symbol/record | `odoo/addons/base/models/ir_access.py::IrAccess._get_all_access::L282-L306` | — |
| Corroborating test | symbol/record | `addons/crm/tests/test_crm_lead_multicompany.py::TestCRMLeadMultiCompany.test_lead_mc_company_form::L215-L251` | — |

<a id="evidence-crm-br-100"></a>
### Evidence for CRM-BR-100
[CRM-BR-100 rule record](#crm-br-100)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/sales_team/security/ir.access.csv::access_crm_team::L2-L2` | — |
| Enforces | symbol/record | `addons/sales_team/security/ir.access.csv::crm_rule_all_salesteam::L3-L3` | — |
| Enforces | symbol/record | `addons/sales_team/security/ir.access.csv::sale_team_comp_rule::L4-L4` | — |

<a id="evidence-crm-br-101"></a>
### Evidence for CRM-BR-101
[CRM-BR-101 rule record](#crm-br-101)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/pos_sale/security/ir.access.csv::pos_sale_rule_pos_channel_pos_manager::L2-L2` | — |
| Enforces | symbol/record | `addons/sales_team/security/ir.access.csv::sale_team_comp_rule::L4-L4` | — |

<a id="evidence-crm-br-102"></a>
### Evidence for CRM-BR-102
[CRM-BR-102 rule record](#crm-br-102)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/security/ir.access.csv::assigned_lead_portal_rule_1::L6-L6` | — |
| Conflicting source | symbol/record | `addons/website_crm_partner_assign/security/ir.access.csv::assigned_lead_portal_rule_1::L6-L6` | The title says “read and write assigned leads”; the operation is `r`. The Security and Access Owner should confirm whether ordinary write was ever intended. |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L5-L5` | — |
| Corroborating test | symbol/record | `addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_lead_access_right::L158-L169` | — |

<a id="evidence-crm-br-103"></a>
### Evidence for CRM-BR-103
[CRM-BR-103 rule record](#crm-br-103)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead._assert_portal_write_access::L37-L42` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.update_lead_portal::L252-L284` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.update_contact_details_from_portal::L286-L292` | — |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.update_stage_from_portal::L294-L298` | — |
| Supporting context | symbol/record | `addons/website_crm_partner_assign/security/ir.access.csv::assigned_lead_portal_rule_1::L6-L6` | — |
| Corroborating test | symbol/record | `addons/website_crm_partner_assign/tests/test_partner_assign.py::TestPartnerLeadPortal.test_lead_update::L184-L248` | — |

<a id="evidence-crm-br-104"></a>
### Evidence for CRM-BR-104
[CRM-BR-104 rule record](#crm-br-104)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/crm/views/crm_lead_views.xml::crm_lead_action_pipeline::L1149-L1163` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_rule_all_lead_1::L4-L4` | — |

<a id="evidence-crm-br-105"></a>
### Evidence for CRM-BR-105
[CRM-BR-105 rule record](#crm-br-105)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead::L235-L238` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_potential_lead_duplicates::L572-L627` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_show_potential_duplicates::L1307-L1318` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_lead_company_rule::L5-L5` | — |

<a id="evidence-crm-br-106"></a>
### Evidence for CRM-BR-106
[CRM-BR-106 rule record](#crm-br-106)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::res_partner_rule_edit_all::L8-L8` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::access_res_partner::L9-L9` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::res_partner_rule_user::L10-L10` | — |
| Supporting context | symbol/record | `odoo/orm/models.py::BaseModel._access_domain::L3603-L3647` | — |

<a id="evidence-crm-br-107"></a>
### Evidence for CRM-BR-107
[CRM-BR-107 rule record](#crm-br-107)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_activity_report_rule_all_activities::L14-L14` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_activity_report_rule_personal_activities::L15-L15` | — |
| Enforces | symbol/record | `addons/crm/security/ir.access.csv::crm_activity_report_rule_multi_company::L16-L16` | — |
| Supporting context | symbol/record | `addons/crm/report/crm_activity_report.py::CrmActivityReport._where::L78-L82` | — |

<a id="evidence-crm-br-108"></a>
### Evidence for CRM-BR-108
[CRM-BR-108 rule record](#crm-br-108)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Supporting context | symbol/record | `addons/base_automation/models/base_automation.py::BaseAutomation._process::L759-L807` | — |
| Supporting context | symbol/record | `odoo/addons/base/models/ir_actions.py::IrActionsServer.run::L1169-L1198` | — |

<a id="evidence-crm-br-109"></a>
### Evidence for CRM-BR-109
[CRM-BR-109 rule record](#crm-br-109)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/data_recycle/models/data_recycle_record.py::Data_RecycleRecord.action_validate::L66-L83` | — |
| Supporting context | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.action_set_lost::L1051-L1055` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._compute_won_status::L562-L570` | — |

<a id="evidence-crm-br-110"></a>
### Evidence for CRM-BR-110
[CRM-BR-110 rule record](#crm-br-110)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_livechat/models/crm_lead.py::CrmLead.create::L17-L26` | — |
| Extension | symbol/record | `addons/crm_livechat/models/crm_lead.py::CrmLead.write::L28-L36` | — |
| Corroborating test | symbol/record | `addons/crm_livechat/tests/test_discuss_channel_access.py::TestDiscussChannelAccess.test_cannot_link_lead_to_restricted_channel::L39-L65` | — |

<a id="evidence-crm-br-111"></a>
### Evidence for CRM-BR-111
[CRM-BR-111 rule record](#crm-br-111)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead.action_sale_quotations_new::L29-L33` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead.action_new_quotation::L35-L39` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L77-L96` | — |
| Conflicting source | heading/key | `addons/sale_crm/__manifest__.py::description::L6-L15` | The manifest says “The case is then closed and linked to the generated sales order”; the form action does not close it. The Sales Order Process Owner should confirm the intended close milestone. |

<a id="evidence-crm-br-112"></a>
### Evidence for CRM-BR-112
[CRM-BR-112 rule record](#crm-br-112)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead.action_sale_quotations_new::L29-L33` | — |
| Extension | symbol/record | `addons/sale_crm/wizard/crm_opportunity_to_quotation.py::CrmQuotationPartner.default_get::L12-L32` | — |
| Extension | symbol/record | `addons/sale_crm/wizard/crm_opportunity_to_quotation.py::CrmQuotationPartner.action_apply::L43-L52` | — |
| Corroborating test | symbol/record | `addons/sale_crm/tests/test_crm_lead_convert_quotation.py::TestLeadConvertToTicket.test_lead_convert_to_quotation_exist::L48-L77` | — |
| Corroborating test | symbol/record | `addons/sale_crm/tests/test_crm_lead_convert_quotation.py::TestLeadConvertToTicket.test_lead_convert_to_quotation_nothing::L99-L120` | — |

<a id="evidence-crm-br-113"></a>
### Evidence for CRM-BR-113
[CRM-BR-113 rule record](#crm-br-113)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| UI restriction | symbol/record | `addons/sale_crm/models/sale_order.py::SaleOrder::L7-L13` | — |
| Supporting context | symbol/record | `odoo/orm/fields_relational.py::_Relational.get_comodel_domain::L91-L101` | — |

<a id="evidence-crm-br-114"></a>
### Evidence for CRM-BR-114
[CRM-BR-114 rule record](#crm-br-114)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._compute_sale_data::L15-L27` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead.action_view_sale_quotation::L41-L51` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._get_action_view_sale_quotation_domain::L68-L69` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._get_lead_quotation_domain::L71-L72` | — |

<a id="evidence-crm-br-115"></a>
### Evidence for CRM-BR-115
[CRM-BR-115 rule record](#crm-br-115)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._compute_sale_data::L15-L27` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead.action_view_sale_order::L53-L66` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._get_lead_sale_order_domain::L74-L75` | — |

<a id="evidence-crm-br-116"></a>
### Evidence for CRM-BR-116
[CRM-BR-116 rule record](#crm-br-116)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/sale_crm/models/sale_order.py::SaleOrder.action_confirm::L14-L18` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._update_revenues_from_so::L104-L111` | — |
| Corroborating test | symbol/record | `addons/sale_crm/tests/test_sale_crm.py::TestSaleCrm.test_sale_crm_revenue::L10-L63` | — |

<a id="evidence-crm-br-117"></a>
### Evidence for CRM-BR-117
[CRM-BR-117 rule record](#crm-br-117)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_sale_project/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L103-L109` | — |
| Extension | symbol/record | `addons/sale_crm/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L77-L96` | — |

<a id="evidence-crm-br-118"></a>
### Evidence for CRM-BR-118
[CRM-BR-118 rule record](#crm-br-118)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_sale_project/models/sale_order.py::SaleOrder.create::L7-L17` | — |
| Extension | symbol/record | `addons/crm_sale_project/models/crm_lead.py::CrmLead._prepare_opportunity_quotation_context::L103-L109` | — |

<a id="evidence-crm-br-119"></a>
### Evidence for CRM-BR-119
[CRM-BR-119 rule record](#crm-br-119)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/mail/models/mail_thread.py::MailThread.message_process::L1495-L1568` | — |

<a id="evidence-crm-br-120"></a>
### Evidence for CRM-BR-120
[CRM-BR-120 rule record](#crm-br-120)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/mail/models/mail_thread.py::MailThread._message_route_process::L1394-L1458` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.message_new::L2104-L2126` | — |

<a id="evidence-crm-br-121"></a>
### Evidence for CRM-BR-121
[CRM-BR-121 rule record](#crm-br-121)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._creation_subtype::L2049-L2050` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_lead_create::L5-L11` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_salesteam_lead::L37-L44` | — |
| Enforces | symbol/record | `addons/mail/models/mail_thread.py::MailThread._message_auto_subscribe_followers::L4933-L4968` | — |

<a id="evidence-crm-br-122"></a>
### Evidence for CRM-BR-122
[CRM-BR-122 rule record](#crm-br-122)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._track_log_get_default_subtype::L2068-L2080` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_lead_stage::L12-L17` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_lead_won::L18-L23` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_lead_lost::L24-L29` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_lead_restored::L30-L35` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_salesteam_lead_stage::L45-L51` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_salesteam_lead_won::L52-L58` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_salesteam_lead_lost::L59-L66` | — |
| Shipped default | symbol/record | `addons/crm/data/mail_message_subtype_data.xml::mt_salesteam_lead_restored::L67-L74` | — |
| Enforces | symbol/record | `addons/mail/models/mail_thread.py::MailThread._message_auto_subscribe_followers::L4933-L4968` | — |

<a id="evidence-crm-br-123"></a>
### Evidence for CRM-BR-123
[CRM-BR-123 rule record](#crm-br-123)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._notify_get_reply_to::L2095-L2102` | — |

<a id="evidence-crm-br-124"></a>
### Evidence for CRM-BR-124
[CRM-BR-124 rule record](#crm-br-124)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/mail_activity.py::MailActivity.action_create_calendar_event::L10-L26` | — |
| Enforces | symbol/record | `addons/crm/models/calendar.py::CalendarEvent.default_get::L11-L24` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._get_opportunity_meeting_view_parameters::L1228-L1297` | — |

<a id="evidence-crm-br-125"></a>
### Evidence for CRM-BR-125
[CRM-BR-125 rule record](#crm-br-125)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/calendar.py::CalendarEvent.create::L38-L44` | — |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.log_meeting::L1435-L1454` | — |

<a id="evidence-crm-br-126"></a>
### Evidence for CRM-BR-126
[CRM-BR-126 rule record](#crm-br-126)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_partner_assign/models/crm_lead.py::CrmLead.update_lead_portal::L252-L284` | — |

<a id="evidence-crm-br-127"></a>
### Evidence for CRM-BR-127
[CRM-BR-127 rule record](#crm-br-127)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/crm_sms/views/crm_lead_views.xml::crm_lead_act_window_sms_composer_single::L4-L16` | — |
| Extension | symbol/record | `addons/crm_sms/views/crm_lead_views.xml::crm_lead_act_window_sms_composer_multi::L17-L28` | — |
| UI restriction | symbol/record | `addons/crm_sms/views/crm_lead_views.xml::crm_case_tree_view_oppor::L30-L42` | — |
| UI restriction | symbol/record | `addons/crm_sms/views/crm_lead_views.xml::crm_lead_view_tree_opportunity_reporting::L44-L51` | — |

<a id="evidence-crm-br-128"></a>
### Evidence for CRM-BR-128
[CRM-BR-128 rule record](#crm-br-128)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/website_crm_sms/models/website_visitor.py::WebsiteVisitor._check_for_sms_composer::L10-L16` | — |
| Extension | symbol/record | `addons/website_crm_sms/models/website_visitor.py::WebsiteVisitor._prepare_sms_composer_context::L18-L28` | — |

<a id="evidence-crm-br-129"></a>
### Evidence for CRM-BR-129
[CRM-BR-129 rule record](#crm-br-129)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Extension | symbol/record | `addons/mass_mailing_crm/models/mailing_mailing.py::MailingMailing._compute_crm_lead_count::L17-L24` | — |
| Extension | symbol/record | `addons/mass_mailing_crm/models/mailing_mailing.py::MailingMailing._prepare_statistics_email_values::L67-L85` | — |

<a id="evidence-crm-br-130"></a>
### Evidence for CRM-BR-130
[CRM-BR-130 rule record](#crm-br-130)

| Role | Kind | Locator | Interpretation |
| --- | --- | --- | --- |
| Enforces | symbol/record | `addons/crm/models/crm_lead.py::CrmLead.unlink::L971-L983` | — |
| Supporting context | symbol/record | `addons/crm/models/crm_lead.py::CrmLead._merge_dependences_calendar_events::L1676-L1686` | — |

## 6. Static validation results and limitations

| Check | Method and result |
| --- | --- |
| Rule IDs and record completeness | Parsed headings, explicit anchors and fixed record labels. Found 130 unique, sequential three-digit IDs and 125 proposed scenarios. Evidence statuses: 128 Source-confirmed, 2 Unverified, 0 Inferred. All 130 decisions are Pending review with one permitted decision owner each. |
| Coverage and ID sets | Compared against the pinned manifest and reference inventories: 70 coverage rows account for all 11 capabilities, core CRM, the 28 closure add-ons, all 75 outside-reference add-ons, additional connected add-ons, and 6 generic or unavailable runtime items. The 108 named add-ons are not duplicated. Each non-Covered row has a reason; the rule, coverage and appendix ID sets match. |
| Links | Verified 260 unique explicit rule/appendix anchors, same-ID links in both directions and links from coverage and decisions. The register link points to the required relative path; the repository target has not yet been supplied in this checkout. |
| Evidence locators and status | Checked 431 appendix locator occurrences against 104 pinned files: 429 symbol/record locators and 2 heading/key locators. Checked cited names and ranges, production data against manifest `data`, and enforcing Python files against package imports. Each Source-confirmed rule has a non-test enforcement locator. The two Unverified outcomes cite the calling or configuration path and name missing evidence and its supplier. The five traces below checked the applicable entry, outcome and exception by reading the source and cited assertions. |
| CSV structure and parity | The private projection passed strict Python CSV parsing: UTF-8 without BOM, LF-only, exact 17-column header and 130 unique rows in catalog order. Compared all 17 fields, including locator order and complete ID-to-status/decision parity; both Unverified rows are retained. This was a check of the projection, not of the separately delivered register. |
| Representative cases | Five static traces below. No scenario or existing test was executed. |
| Changed files | Re-ran the tracked and staged diffs, untracked listing and ordered content hashes against the saved baseline. Only this Markdown addition was present; no existing file changed. The exact two-addition, checked-out pair gate is pending the register and must be rerun against the actual deliverables. |

### Representative static traces

- **Won transition** ([CRM-BR-030](#crm-br-030), [CRM-BR-031](#crm-br-031), [CRM-BR-032](#crm-br-032), [CRM-BR-034](#crm-br-034), [CRM-BR-035](#crm-br-035)). The form offers Won only for an active, not-yet-Won opportunity and calls `action_set_won_rainbowman`, then `action_set_won`. `_stage_find` sees shared stages and stages of the selected records' teams. The action selects the first Won stage with a higher sequence, else the last one at or below the current sequence. Moving into Won makes the record active, sets both probabilities to 100 and stamps the close date; moves between Won stages preserve it. With no eligible stage, the stage clears and the active record remains pending even though the action writes 100. `TestCRMLead.test_crm_lead_stages` corroborates the earlier eligible of the next Won stages; `TestCrmPlsSides.test_won_lost_validity` corroborates the status and guard; `TestCRMLead.test_crm_lead_date_closed` corroborates close-date behavior. The lower-stage fallback and empty-stage result rest on source. The test comment about team selection is recorded in the appendix; it does not change the source's shared-or-selected-team search.
- **Lost transition** ([CRM-BR-034](#crm-br-034), [CRM-BR-036](#crm-br-036), [CRM-BR-037](#crm-br-037)). The form only offers Lost for active pending records. The list action opens the wizard without that per-record check. The wizard writes any reason/feedback as applicable and delegates to the Lost action, which archives the record and sets both probabilities to zero. A reason is optional. The Won-stage probability guard refuses zero; the form normally avoids this combination but the list action can offer it. `TestLeadLost.test_lead_lost` corroborates archive, both zero probabilities, a supplied reason and omission of empty feedback; `TestCrmPlsSides.test_won_lost_validity` corroborates the server rejection and a loss without requiring a reason. The form and list visibility conclusions rest on XML, not those tests.
- **Assignment opt-out** ([CRM-BR-046](#crm-br-046), [CRM-BR-049](#crm-br-049), [CRM-BR-050](#crm-br-050), [CRM-BR-051](#crm-br-051), [CRM-BR-055](#crm-br-055), [CRM-BR-056](#crm-br-056)). Out of rotation sets capacity to zero; the member filter excludes zero capacity in the scheduled, Settings and team-form runs. Daily quota is capacity divided by 30, rounded half-up, so 1–14 also yields zero. Both manual runs force full daily quota; the scheduled default subtracts counted assignments in the preceding 24 hours. The scheduled and Settings selectors skip paused teams; the direct team action has no pause filter. A manual salesperson write stamps the assignment date without using capacity or pause; company checking and the internal-user picker are separate. `TestLeadAssign.test_assign_count` and `TestLeadAssign.test_assign_quota` corroborate capacity and full/reduced quota. The pause distinction, 1–14 boundary and separate manual write path are source findings; the pinned test search found no uses of `assignment_optout`.
- **Merge** ([CRM-BR-053](#crm-br-053), [CRM-BR-072](#crm-br-072), [CRM-BR-073](#crm-br-073), [CRM-BR-074](#crm-br-074), [CRM-BR-075](#crm-br-075)). The wizard's default selection drops Won records, then delegates the remaining selection. The ordinary non-superuser path requires two to five; the generic method does not drop Won merely for its status. It keeps the highest-ranked record and ordinarily deletes the others. The lower ID wins a full tie, contrary to the ranking comment. Superuser mode can exceed five; team allocation passes no upper limit and deletes duplicates in the enclosing run. `TestLeadMerge.test_lead_merge_internals` corroborates the wizard filter, survivor and deletion. `TestLeadMerge.test_merge_method` corroborates ranking but disables both the limit and deletion. The size guard and both exceptions follow from the implementation, not those tests.
- **Record visibility** ([CRM-BR-097](#crm-br-097), [CRM-BR-098](#crm-br-098), [CRM-BR-099](#crm-br-099), [CRM-BR-105](#crm-br-105)). Own Documents grants own and unassigned records. All Documents and Sales Administrator grant records irrespective of salesperson, with deletion added for Sales Administrator. All ordinary grants are intersected with active companies or no company. The elevated similar-lead count can include records not openable through normal reads. `TestLeadLost.test_lead_lost_crm_rights` corroborates refusal through the wizard for someone else's lead, and `TestCRMLeadMultiCompany.test_lead_mc_company_form` corroborates the cross-company read restriction. The full grant matrix, company-less branch and elevated count distinction follow from the access records and code, not those assertions.

The review was static. No Odoo instance, database, integration, job, action or test was run. Installation, configuration, access changes, job state, customizations, channel use and external responses remain unverified until the deployment evidence in §2 is available. Locators apply only at the analyzed revision. The Markdown and private projection were checked together; repository CSV link resolution and final two-file parity and scope must be confirmed when the checked-out register is available.
