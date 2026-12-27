# 1. Status

The [Salesforce Lightning blueprint](docs/target-state-architecture.md) gives business owners a proposed CRM design from lead intake through quotation handoff, with quotes and orders staying in Odoo Sales. All five planned files are present at `fa1b2b454c5`; three are complete, and the conversion design and filterable gap register have remaining work. Have the owners review the package before publishing it; authorize implementation separately through the [four gates](docs/target-state-architecture.md#outstanding-inputs-approvals-and-gates).

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'pie1': '#5B39F3', 'pie2': '#FFFFFF', 'pieStrokeColor': '#B23AF2', 'pieOuterStrokeColor': '#B23AF2'}}}%%
pie title Project Completion: 77.7%
    "Completed Work (290h)" : 290
    "Remaining Work (83h)" : 83
```

| Complete | Remaining | Tests passing | Blocking |
| --- | --- | --- | --- |
| 77.7% (290h) | 83h | 12/12 documentation checks | 1 |

The hours estimate what an engineer working with an AI coding assistant would need. The check total covers the change inventory, whitespace, five file checks and five cross-document checks. No Salesforce or Odoo behavior was run; application changes, migration, production deployment and post-launch support are outside this design scope.

# 2. Work Completed

Each file passed its documentation check. Shared checks cover multiple files; they are counted only once in section 1.

| Capability | Status | Hours | Proven by | Not covered |
| --- | --- | ---: | --- | --- |
| System boundaries and data ownership | Complete | 32 | [Target architecture](docs/target-state-architecture.md): 1/1 file check, including the system context render; 1,600 body words, largest table 16 rows. Maps the proposed Salesforce and retained Odoo functions and routes 27 catalog evidence requests to named suppliers. | Customer entitlements, installed add-ons, production volumes and isolation across the proposed shared Salesforce environment. |
| CRM workflows and data model | Partial | 40 | [High-level design](docs/high-level-design.md#workflow-map): 1/1 file check, including the relationship diagram; 2,399 body words, largest table 13 rows. Its 13 workflow entries link to detail from intake and assignment through conversion, quoting, sharing, activities and reporting. | Pre-conversion enforcement for attachment to an existing Opportunity and native Close Date behavior on reopening. |
| Interface contracts and recovery | Complete | 66 | [Integration architecture](docs/target-integration-architecture.md#interface-register): 1/1 file check, including the system flow render, and 1/1 shared interface check; 1,662 body words, largest table 39 rows. Registers 36 exchanges and specifies buyer synchronization, drafts, order and amount updates, access, retries and recovery. | Service permissions, operational limits, provider-specific behavior, and real delivery or recovery in either system. |
| Business impact and decision navigation | Complete | 40 | [Readable gap analysis](docs/current-to-future-state-gap-analysis.md): 1/1 file check and 1/1 shared paired check; 1,600 body words, largest table 50 rows. Each of 718 assessments links to its design and catalog trace and back. | Whether the business owners accept each proposed disposition. |
| Filterable rule assessment | Partial | 112 | [Gap CSV](docs/current-to-future-state-gap-analysis.csv): 1/1 strict 14-column file check and 1/1 shared paired check. Assigns all 730 active rules exactly once with matching capabilities and owners; includes five direct fits, 14 cross-references, 14 target-only choices and two uncataloged behaviors. | Five unidentified catalog conflict notes; all 718 written acceptance scenarios remain unexecuted. |

The local reference check resolved 6,673 links and verified the bounds of 3,819 formal source citations across the package. It does not establish that every cited line supports the claim.

# 3. Work Remaining

“Blocks release” means publishing the specification. The [architecture register](docs/target-state-architecture.md#outstanding-inputs-approvals-and-gates) separately tracks 12 unanswered inputs, 16 proposed decisions and four implementation gates: org and access (GATE-01), CRM core (GATE-02), quotations (GATE-03) and other interfaces individually (GATE-04). The task counts below allocate all 718 register rows by decision owner, including 231 that hold named work and 487 that do not. The register has 267 Proposed and 451 Pending rows, and none Approved. A rule owner and an interface approver may be different people; use the scope and approver named in the [CSV](docs/current-to-future-state-gap-analysis.csv).

| Task | Why it matters | Priority | Hours | Blocks release |
| --- | --- | --- | ---: | --- |
| **T1 · Security and Access Owner:** Supply INP-06/11 and settle DEC-10/14 at GATE-01 and the affected GATE-02–04 operations. Cover 181 owned rows (49 holds). Specify proof or written risk acceptance for each [isolation path](docs/target-state-architecture.md#company-isolation-review), including manual sharing. Confirm summary, actor and seller rights, effective feed grants, file/calendar privacy and retention. | Sharing can grant access across selling companies. If any of the eight paths cannot be controlled or accepted, choose separate Salesforce environments. Do not enable affected quotation or feed operations before their access prerequisites clear. | High | 10 | No |
| **T2 · Sales Operations Manager:** Supply INP-05/12 and settle DEC-03/07/08/11. Review 334 owned rows (107 holds) for workflow, reporting, partner and channel choices. For [GAP-PLAT-12](docs/current-to-future-state-gap-analysis.md#gap-plat-12), specify how to prove the open-stage, same-account, same-company and mapped-currency checks before conversion, or leave attachment disabled. Decide optional batch and scheduled routing, separately readable Lead history, and the affected mailbox, upload and SMS operations. | Core lifecycle, ownership and reporting cannot be authorized as one blanket decision. Unverified attachment could convert a Lead into the wrong deal; new-deal conversion does not depend on it. | High | 16 | No |
| **T3 · Customer Data Steward:** Supply INP-07 and settle DEC-05/09. Review 114 owned rows (26 holds), covering identity ownership, permitted match/merge outcomes, Odoo buyer binding, mailbox contact reuse and Contacts count retirement ([architecture decisions](docs/target-state-architecture.md#key-decisions)). | A hidden or ambiguous match must not create a duplicate buyer, overwrite an existing binding, or disclose another company's record. | High | 8 | No |
| **T4 · Sales Order Process Owner:** Supply INP-10 and settle DEC-04/13/16 with the named co-approvers. Review 27 owned rows (20 holds) in [quotation approvals](docs/target-integration-architecture.md#quotation-path-approvals). Confirm Event Sales practice, post-Won eligibility, optional tracking and project effects, existing-order linkage, and that Salesforce `Amount` is editable under the proposed no-products assumption. | Quote authority holds the full path. The amount rule, after-Won eligibility, existing-order and project choices each hold only the affected operation, not ordinary draft creation. | High | 8 | No |
| **T5 · Integration Owner:** Supply INP-09 and settle DEC-06/15. Review four owned rows (four holds) and the [pending interface contracts](docs/target-integration-architecture.md#pending-contract-decisions). Confirm reachability, capacity, mapped keys, inbox admission and replies, service scopes, recovery controls, and remaining provider or automation decisions where the channel is retained. | Without capacity and recovery decisions, requests may be repeated or changes missed. Define the grants and verification needed for the feature; do not provision live connections as part of design review. | High | 10 | No |
| **T6 · Design package reviewer:** Sign off all five additions against `8fb12c99bfa2`. Re-run the checks in section 5 and read the diagrams, approval routes, material acceptance cases and cited sources for meaning. Check symbol names in locators that the range check cannot interpret and recheck the public product references relied on for decisions. | Passing structural checks does not authorize a contract or guarantee that a citation supports its claim. This is the release review for the documentation itself. | Medium | 6 | Yes |
| **T7 · Enterprise Architect:** Supply INP-01 and settle DEC-01/02, four owned rows (four holds). Confirm org boundary, edition, user counts, entitlements, limits and audit licence implications before [GATE-01](docs/target-state-architecture.md#gate-01); use T1 and T8 findings. | The proposed shared org and Enterprise feature set are not backed by customer entitlements or company-isolation proof. | Medium | 6 | No |
| **T8 · CRM System Administrator:** Return three inputs: INP-02 volumes and growth, INP-03 installed and custom add-ons, automation and imports, and INP-04 actual settings, schedules and defaults ([input routing](docs/target-state-architecture.md#input-routing)). | Shipped Odoo behavior does not establish what the organization uses. Deployment evidence is required before a workflow, job, or channel can be sized, preserved or retired. | Medium | 5 | No |
| **T9 · Marketing Operations Manager:** Supply INP-08 and settle DEC-12 with the named access and integration approvers. Review 54 owned rows (21 holds) in the [channel decisions](docs/target-state-architecture.md#channel-decisions), including file/visitor identifiers, retained intake feeds, order-driven attendee refresh, campaign reporting and dependent provider or notice choices. | The organization must distinguish channels it really uses from optional ones. A hold on an attendee refresh, upload or notice must not stop unrelated intake. | Medium | 8 | No |
| **T10 · CRM System Administrator and relevant rule owners:** Identify or disposition the five unattributed conflicts noted in the [gap evidence appendix](docs/current-to-future-state-gap-analysis.md#evidence-appendix). Record the result in the assessment, not the legacy catalog. | The catalog reports 37 conflict notes, but only 32 are identifiable. Reviewers cannot confirm which other rule decisions, if any, should change. | Medium | 4 | No |
| **T11 · Sales Operations Manager:** Confirm native Opportunity Close Date retention on reopening from permitted product evidence, and update [GAP-OUTC-08](docs/current-to-future-state-gap-analysis.md#gap-outc-08) if settled. | The proposed workflow requires explicit date confirmation either way, so this unknown does not hold the workflow. | Low | 2 | No |

# 4. Divergences

| Plan or rule said | Delivered | Why | Action |
| --- | --- | --- | --- |
| AAP §0.4.4 proposed attaching a qualified Lead to an eligible existing Opportunity through a Flow check. | Attachment stays disabled pending proof of a pre-conversion control on every permitted path ([HLD-07](docs/high-level-design.md#lead-conversion), [GAP-PLAT-12](docs/current-to-future-state-gap-analysis.md#gap-plat-12)). | Converted-Lead validation does not prove enforcement of the linked Opportunity's conditions before conversion. | T2, with T1 and T3: approve a verified control or leave attachment disabled. |
| AAP §0.4.4 proposed email matching at qualification and a user choice to create a new customer. | [HLD-07](docs/high-level-design.md#lead-conversion) preserves a confirmed buyer, matches only unknown buyers and requires authorized absence verification before creation. | The legacy path can keep its buyer; a seller's inability to see a record does not prove that it is absent. | T3: approve the match and creation policy. |
| AAP §0.4.4 described removing activities and files after attaching to the wrong Opportunity. | [HLD-07](docs/high-level-design.md#lead-conversion) calls for authorized correction of associations without deleting shared records and excludes Salesforce Sales Engagement cadence activities from transfer. | The cited Salesforce conversion guidance distinguishes eligible associations from shared activity records and excludes cadence activities. | T2: review the correction policy with the conversion design. No separate build is in scope. |
| AAP §§0.2.3 and 0.4.4 called standard conversion's Lead discussion-feed behavior unverified. | [HLD-07](docs/high-level-design.md#lead-conversion) and [GAP-PLAT-14](docs/current-to-future-state-gap-analysis.md#gap-plat-14) state that standard conversion does not transfer that feed. | Salesforce Help 000385450 states nontransfer. AAP §0.4.1 requires updating the baseline when evidence contradicts it. | None for the correction. T2 owns the separate, optional history-access choice. |
| AAP §0.2.1 asked the assessment to carry forward all 37 catalog conflict notes. | The [gap appendix](docs/current-to-future-state-gap-analysis.md#evidence-appendix) traces 32 explicit notes to 31 rules and records the other five as unidentified. | The catalog reports the total but gives no identifiers for the five additional notes. | T10: reconcile the five with the catalog owners without editing the catalog. |
| AAP §0.4.2 showed only an INT-15 write from Salesforce to the Odoo customer copy. | The [INT-15 flow](docs/target-integration-architecture.md#system-flow) also shows a daily Salesforce-initiated comparison read. Salesforce still owns customer identity. | AAP §0.4.5 requires daily reconciliation of linked customers; the read detects divergence without importing Odoo edits. | None for the added flow; T5 reviews the proposed contract. |
| AAP §0.4.2 said a reference missing from the full list becomes inactive. | [INT-26](docs/target-integration-architecture.md#int-26) preserves mappings until scope and archive or deletion are verified. | Incomplete or denied reads can look like deletion. | T5 and T1: confirm complete-read, mapping and access controls before enabling the feed. |
| AAP §0.4.5 showed the order number as input to the order-link command. | [INT-19](docs/target-integration-architecture.md#int-19) uses the number to look up the order, then links by its stable Odoo ID. It refuses a different existing link. | The selected ID identifies the exact authorized record even when a display number is ambiguous. | T4: confirm the scoped order-link choice under DEC-16. |
| The baseline context showed some retiring exchanges attached to Salesforce; the added visitor/contact and chat-backlink flows were also specified that way. | The [context](docs/target-state-architecture.md#target-architecture) and [system flow](docs/target-integration-architecture.md#system-flow) draw these exchanges, including INT-32/33, at their legacy Odoo CRM endpoints. | The diagrams distinguish retiring legacy paths from future Salesforce exchanges, consistent with the register and AAP §0.7.3. | None for the depiction. T9 owns the relevant retirement decisions. |

# 5. Run It

Use a checkout of `fa1b2b454c5` with base `8fb12c99bfa2` available locally. This package is Markdown, Mermaid diagrams and a CSV; there is no application to start. The verified toolchain is Bash, Python 3.13.18 (standard library only), Node 22.24.0, npm 11.21.3, Mermaid CLI 12.2.0, Chrome 159.0.8154.58, Git 2.56.1 and Git LFS 3.8.1. No project packages, database, product account or secret variables are needed.

1. From the repository root, load the `docs_check` and `docs_gate` Bash functions from the checkout setup instructions; they are not committed scripts. Set and export `SCRATCH_DIR` to a private directory outside the checkout for render output and Chrome's temporary profile. Set and export `CLONE_INDEX` to the assigned zero-based index, or `0` for one checkout. Keep strict mode, the short temporary path and one renderer at a time as in the supplied functions.
2. For an individual Markdown change, substitute its path in the first command. Run the second command for the assembled package from the same directory. It checks the scope, whitespace, document shape, diagram rendering, strict CSV and catalog coverage.

```bash
docs_check docs/high-level-design.md
docs_gate
```

3. Compare assessment and trace rows with the CSV from the repository root. The command below checks the fields shared by both formats and the two directions of each assessment link.

```bash
python3 -I -B - <<'PY'
import csv, re
from pathlib import Path
p = Path('docs/current-to-future-state-gap-analysis.md')
with p.with_suffix('.csv').open(encoding='utf-8', newline='') as f:
    rows = list(csv.DictReader(f, strict=True))
assess, trace = {}, {}
for line in p.read_text(encoding='utf-8').splitlines():
    m = re.match(r'^\| <a id="((?:trace-)?gap-[\w-]+)"></a>\[(GAP-[\w-]+)\]\(#([\w-]+)\) \|(.+)\|$', line)
    if m:
        a, key, link, rest = m.groups()
        cols = tuple(re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', c).strip(' `') for c in rest.split('|'))
        target = trace if a.startswith('trace-') else assess
        assert key not in target and {a, link} == {key.lower(), 'trace-' + key.lower()}, key
        target[key] = cols if target is trace else cols[1:]
assert set(assess) == set(trace) == {r['gap_id'] for r in rows}
for r in rows:
    key = r['gap_id']
    assert assess[key] + trace[key] == tuple(r[c] for c in ('business_disposition', 'delivery_fit', 'decision_status', 'target_design_ref', 'legacy_rule_ids')), key
print(f'{len(rows)} paired assessments match')
PY
```

4. Complete the manual review: start with the [system context](docs/target-state-architecture.md#target-architecture), [workflow map](docs/high-level-design.md#workflow-map), [interface register](docs/target-integration-architecture.md#interface-register) and [gap analysis](docs/current-to-future-state-gap-analysis.md). Check the diagram captions, ownership and directions against the tables. Follow each local path and fragment, check the cited ranges and their relevance, and compare the rule outcomes and approvals with the CSV. Keep only trusted diagram sources and use no live endpoints. Remove your private render outputs after review.
