# 1. Value Delivered

You can plan the move of your in-scope customer relationship management (CRM) work from Odoo to Salesforce Lightning. The Blueprint shows what moves, what stays in Odoo during the transition, and what evidence would justify acceptance in a sandbox, a test environment separate from your live system. With an AI coding assistant, one of your engineers would have been tied up for 14.3 working weeks starting, steering and checking the work. Your engineers were free for other work while Blitzy built the Blueprint.

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "layout": "dagre", "htmlLabels": true, "flowchart": {"theme": "base", "look": "classic", "htmlLabels": true, "padding": 3, "nodeSpacing": 16, "rankSpacing": 22, "diagramPadding": 2, "wrappingWidth": 200}, "themeVariables": {"fontSize": "15px", "primaryColor": "#F4F1FE", "primaryTextColor": "#333333", "primaryBorderColor": "#F4F1FE", "lineColor": "#5B39F3"}, "themeCSS": ".nodeLabel { display: block; box-sizing: border-box; width: 172px; padding: 10px 0 } .nodeLabel b { display: block; font-size: 28px; line-height: 34px; font-weight: 600; color: #5B39F3 }"}}%%
flowchart LR
    tile0["<b>574</b>engineer-hours"] ~~~ tile1["<b>$57,400</b>cost avoided"] ~~~ tile2["<b>35 hours</b>Blitzy run time"]
```

**Who the work holds, and for how long.** One block is one engineer for one calendar week.

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "gantt": {"displayMode": "compact", "useWidth": 600, "barHeight": 16, "barGap": 0, "topPadding": 28, "leftPadding": 184, "rightPadding": 28, "gridLineStartPadding": 4, "fontSize": 15, "sectionFontSize": 15, "topAxis": true}, "themeVariables": {"taskBkgColor": "#2D1C77", "activeTaskBkgColor": "#5B39F3", "taskTextOutsideColor": "#333333", "taskTextDarkColor": "#333333", "sectionBkgColor": "#FFFFFF", "altSectionBkgColor": "#FFFFFF", "sectionBkgColor2": "#FFFFFF", "titleColor": "#333333", "textColor": "#666666"}, "themeCSS": ".task { stroke: #FFFFFF; stroke-width: 2px; rx: 3px } .active0 { stroke-width: 0 } .taskText, .taskTextOutsideRight, .taskTextOutsideLeft, .grid .tick, .grid ~ .grid .domain { display: none } .grid .domain { display: block; stroke: #FFFFFF; stroke-width: 3000px } .grid ~ .grid .tick { display: block } .grid .tick line { stroke: #E4DEFD } .grid .tick text { font-size: 12px; transform: translateY(-5px) } .activeText0 { display: block } .activeText0:not(.taskTextOutsideRight) { fill: #FFFFFF !important } .sectionTitle0 { transform: translateX(-10px) } .task1 { transform: translateY(8px) } .task2 { transform: translateY(16px) } .task3 { transform: translateY(24px) } .sectionTitle1 { transform: translate(-10px, 8px) } .sectionTitle2 { transform: translate(-10px, 16px) } .sectionTitle3 { transform: translate(-10px, 24px) }"}}%%
gantt
    dateFormat YYYY-MM-DD
    axisFormat Week %-W
    tickInterval 1week
    weekday monday
    todayMarker off
    section Blitzy, 1.5 days
    none of your engineers :active, 2001-01-01, 35.9h
    section 10 engineers, 10.0 days
    held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 71.9h
    section 5 engineers, 20.1 days
    held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 146.3h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 146.3h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 146.3h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 146.3h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 146.3h
    section 2 engineers, 50.2 days
    held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 168h; held :2001-01-22, 168h; held :2001-01-29, 168h; held :2001-02-05, 168h; held :2001-02-12, 168h; held :2001-02-19, 28.7h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 168h; held :2001-01-22, 168h; held :2001-01-29, 168h; held :2001-02-05, 168h; held :2001-02-12, 168h; held :2001-02-19, 28.7h
```

Your team approves the plan beforehand and reviews the pull request, the proposal to merge the changes into your project, afterward. That keeps your engineers available for other priorities instead of assigning someone to drive each piece of the planning work.

# 2. What You Can Do Now

Your sales, data and engineering leads can review the migration together. They can start from a common view of how Odoo works today and what Salesforce is meant to do, instead of reconstructing that picture from the source code.

**Completed hours by capability.**

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "xyChart": {"width": 600, "height": 190, "showDataLabel": true, "showDataLabelOutsideBar": true, "plotReservedSpacePercent": 45, "xAxis": {"labelFontSize": 15, "labelPadding": 8, "showTick": false, "axisLineWidth": 1}, "yAxis": {"showLabel": false, "showTick": false, "showTitle": false, "showAxisLine": false}}, "themeVariables": {"xyChart": {"backgroundColor": "#FFFFFF", "plotColorPalette": "#5B39F3", "xAxisLabelColor": "#333333", "xAxisLineColor": "#C9C2E8", "dataLabelColor": "#333333"}}, "themeCSS": ".left-axis text { font-size-adjust: 0.52 } .bar-plot-0 text { font-size: 15px; font-weight: 600 } .bar-plot-0 rect { rx: 2px }"}}%%
xychart-beta horizontal
    x-axis ["Plan the migration in waves", "Plan which system owns the data", "Decide which rules to carry forward", "Define what counts as acceptance", "Check the schedule assumptions"]
    y-axis 0 --> 269
    bar [224, 128, 80, 73, 69]
```

| Capability | What it gives you | Hours | Value |
|---|---|---:|---:|
| Plan the migration in waves | Your delivery leads can see the order of work and what depends on what, from the lead-to-opportunity sample through sandbox handoff. The roadmap shows how to reconcile records during rehearsal and return control to Odoo if a rehearsal fails. | 224 | $22,400 |
| Plan which system owns the data | Your architects can see where standard Salesforce features are proposed and where custom work may be needed. They can distinguish the planned source of truth for the data at each stage from the connections that are planned to be ready at that stage. | 128 | $12,800 |
| Decide which rules to carry forward | Your sales and access owners can compare existing Odoo rules with the proposed Salesforce rules and see which to keep or change. The security assessment gives them a basis for reviewing access without assuming that the conditions it describes apply to your deployment. | 80 | $8,000 |
| Define what counts as acceptance | Your business owners can trace proposed requirements to what they would check and who would sign off. For example, they can see how to judge whether converting a lead would link the opportunity to the right customer, avoid duplicates and show the result only to the right people. | 73 | $7,300 |
| Check the schedule assumptions | Your planning leads can compare provisional staffing and schedule scenarios for the same scope and milestones. They can trace how the assumptions affect when milestones are expected to finish, rather than taking a single forecast on trust. | 69 | $6,900 |

# 3. What Is On Your Branch

Your maintainers can update the Blueprint without reconstructing the evidence behind it. You own the planning documents in editable text and PDF, along with the reference tables, figure sources and schedule calculations that help your team keep the plan and its supporting evidence in step.

The delivery totals 7,375 billed lines. Billing counts code, comments and removed lines, but not blank lines. For this package, the Code column covers the nonblank text, data and figure definitions.

| Category | Files | Code | Comments | Removed | Blank |
|---|---|---|---|---|---|
| Documentation | 60 | 7,375 | 0 | 0 | 650 |

# 4. How It Was Proven

You can review the Blueprint knowing that the proposed rules trace to acceptance criteria and that the modeled schedule totals agree with the supporting figures. The figures reproduced consistently, and the PDF implementation plan preserved its headings and links to supporting tables.

**How the work was checked.**

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "layout": "dagre", "htmlLabels": true, "flowchart": {"theme": "base", "look": "classic", "htmlLabels": true, "padding": 3, "nodeSpacing": 16, "rankSpacing": 22, "diagramPadding": 2, "wrappingWidth": 200}, "themeVariables": {"fontSize": "15px", "primaryColor": "#F4F1FE", "primaryTextColor": "#333333", "primaryBorderColor": "#F4F1FE", "lineColor": "#5B39F3"}, "themeCSS": ".nodeLabel { display: block; box-sizing: border-box; width: 120px; padding: 10px 0 } .nodeLabel b { display: block; font-size: 28px; line-height: 34px; font-weight: 600; color: #5B39F3 }"}}%%
flowchart LR
    tile0["<b>73</b>reviews"] --> tile1["<b>35</b>test runs"] --> tile2["<b>481</b>issues found"] --> tile3["<b>457</b>tests passing"]
```

Across 73 reviews, the delivered material was read against the plan and your project's rules. The 35 test runs exercised the documentation as readers and maintainers use it, checking its references, schedules and print materials. In the whole-package check, 457 of 462 documentation assertions passed. Those assertions check specific facts or properties of the planning package.

The work surfaced 481 delivery issues. They were corrected before handoff except where the Project Guide records an exception. The completed hours include the testing, review and corrections your own engineers would otherwise have done.

# 5. How We Calculated This

- **Engineering effort.** The Project Guide's 574 completed hours estimate what an engineer working with an AI coding assistant would need to produce the Blueprint, including testing, review and corrections. They are not the effort to carry out the migration.
- **Engineering cost avoided.** At $100 an hour, 574 hours come to $57,400 before the price of Blitzy. You can substitute your own hourly rate.
- **One engineer's working time.** The estimate uses 8 hours a day, 40 hours a week and 2,080 hours a year. Working time excludes weekends; calendar days include them.
- **Team calendar time.** The comparison divides the work evenly, with each engineer working 8 hours a day on 5 of every 7 calendar days. It favors the teams by leaving out time spent handing work from one engineer to another.
- **Your team's time.** Blitzy ties up none of your engineers while it works. Time your team spends approving the plan before work starts and reviewing the pull request afterward is outside these figures.
- **Blitzy's run time.** The 35 hours count clock hours spent working, not waiting. Blitzy works around the clock, so 24 of those hours make one calendar day.
- **Billed lines.** The line count is for commit `a6bc20346fd5adff9bae4e14bf4ff7ce86e39a65`. The bill also counts the current Project Guide and Value Report once each; their lines are not included here.
