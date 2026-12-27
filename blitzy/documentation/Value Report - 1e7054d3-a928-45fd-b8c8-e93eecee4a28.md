# 1. Value Delivered

You now have a blueprint for moving customer relationship management (CRM) to Salesforce Lightning while keeping quotes and orders in Odoo Sales, a design that would otherwise take 0.1 working years for one engineer.

| Engineer-hours | Cost avoided | Blitzy run time | Lines |
| --- | --- | --- | --- |
| 290 | $29,000 | 11 hours | 3,610 |

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'xyChart': {'backgroundColor': '#FFFFFF', 'plotColorPalette': '#5B39F3'}}}}%%
xychart-beta horizontal
    title "Calendar days to deliver this work"
    x-axis ["Blitzy", "10 engineers", "5 engineers", "2 engineers"]
    y-axis "Days" 0 --> 25.4
    bar [0.5, 5.1, 10.2, 25.4]
```

Your existing catalog told you how Odoo behaves, but it did not say what Salesforce should do or how the two systems would work together. Your team can now review those proposals instead of spending its own engineering days tracing the old rules and drawing up the design.

# 2. What You Can Do Now

Your business owners can now see how a proposed change would affect your teams and trace the recommendation back to the legacy rule it addresses.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'xyChart': {'backgroundColor': '#FFFFFF', 'plotColorPalette': '#5B39F3'}}}}%%
xychart-beta horizontal
    title "Completed hours by capability"
    x-axis ["Compare migration choices by rule", "Review handoffs and recovery", "Walk through proposed sales workflows", "See which system owns what"]
    y-axis "Hours" 0 --> 152
    bar [152, 66, 40, 32]
```

| Capability | What it gives you | Hours | Value |
| --- | --- | ---: | ---: |
| Compare migration choices by rule | Your business owners can read the impact of a change, then filter the same assessment by business area or decision owner. They can see what the proposal would keep, change or retire and follow the links to the proposed design and the evidence for how Odoo works today. | 152 | $15,200 |
| Review handoffs and recovery | Your integration team can trace how buyer details would stay in sync, how Salesforce would request a draft quote in Odoo, and how order status and amount updates would come back. The design spells out who could see or exchange data and how failed or repeated requests would be handled. | 66 | $6,600 |
| Walk through proposed sales workflows | Your sales operations team can walk through how a lead would be captured, routed, scored and converted into a deal, and how a seller would take it through the sales stages to a quote request. They can also review how the design treats duplicates, buyer links, wins and losses, record access, activities and reporting. | 40 | $4,000 |
| See which system owns what | Your architects can see where each record should be maintained: Salesforce would own leads, deals and customer identity, while Odoo would keep quotes, orders, pricing and billing data. That gives both teams the same answer about which system's record should take precedence. | 32 | $3,200 |

# 3. What Is On Your Branch

You own a linked design package that lets maintainers follow a proposed change from the business rule behind it to the affected workflow or system handoff.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'pie1': '#5B39F3', 'pie2': '#A8FDD9', 'pie3': '#B23AF2', 'pie4': '#E4DEFD', 'pieStrokeColor': '#B23AF2', 'pieOuterStrokeColor': '#B23AF2'}}}%%
pie showData title Lines by category
    "Documentation" : 3610
```

| Category | Files | Code | Comments | Removed | Blank |
|---|---|---|---|---|---|
| Documentation | 5 | 3,610 | 0 | 0 | 482 |

Code, comments and removed lines are billed; blank lines are not. Here, the Code column counts the text and data in the design package, not application code.

# 4. How It Was Proven

You can review the proposal knowing its diagrams render, its local links resolve, and both versions of the rule assessment agree on the fields checked.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'primaryColor': '#FFFFFF', 'primaryBorderColor': '#5B39F3', 'lineColor': '#B23AF2'}}}%%
flowchart LR
    specify["Specified"] --> build["Built<br/>3,610 lines"] --> review["Reviewed<br/>54 reviews"] --> test["Tested<br/>10 test runs"] --> deliver["Delivered<br/>12/12 documentation checks"]
```

| Reviews | Test runs | Tests passing | Issues found |
| --- | --- | --- | --- |
| 54 | 10 | 12/12 documentation checks | 596 |

Each review checked the delivered work against the plan and your project's rules. A test run normally exercises the product as users and connected systems would. For this design delivery, the runs checked the specification itself, including whether the register accounts for every active rule; they did not exercise Salesforce or Odoo behavior. Each issue found was fixed before delivery unless the Project Guide lists it for follow-up.

# 5. How We Calculated This

- **Engineering effort.** The hours are the completed hours from the Project Guide: what an engineer working with an AI coding assistant would need for the completed work. Divide those hours by 2,080 hours per year to estimate working years for one engineer.
- **Cost avoided.** Multiply the completed hours by $100 per hour, or substitute your own hourly rate. This is the engineering cost avoided before the price of Blitzy.
- **Team calendar days.** The estimate divides the work evenly among the engineers. Each works 8 hours a day on 5 of every 7 calendar days. Divide the completed hours by the number of engineers and by 8, then multiply by 7/5.
- **Blitzy calendar days.** Run time counts clock hours spent working and excludes waiting. Because Blitzy works around the clock, divide those hours by 24 to get calendar days.
- **Billed lines.** The line figures are for the delivery at commit `fa1b2b454c55f8060d59a573c02e3669dd037804`. The bill also charges the current Project Guide and the current Value Report once each. Their lines are not in these figures.
