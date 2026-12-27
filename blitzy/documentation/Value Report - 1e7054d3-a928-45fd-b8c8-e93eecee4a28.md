# 1. Value Delivered

You can now plan a move from Odoo to Salesforce Lightning with a blueprint that shows which systems would take over Odoo’s work, where the data would belong, and how to judge when Odoo is ready to retire. With an AI coding assistant, one of your engineers would have spent 12.8 working weeks starting each piece of work, steering it, and checking the result. With Blitzy, your engineers were free for other work while the blueprint was written.

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "layout": "dagre", "htmlLabels": true, "flowchart": {"theme": "base", "look": "classic", "htmlLabels": true, "padding": 3, "nodeSpacing": 16, "rankSpacing": 22, "diagramPadding": 2, "wrappingWidth": 200}, "themeVariables": {"fontSize": "15px", "primaryColor": "#F4F1FE", "primaryTextColor": "#333333", "primaryBorderColor": "#F4F1FE", "lineColor": "#5B39F3"}, "themeCSS": ".nodeLabel { display: block; box-sizing: border-box; width: 172px; padding: 10px 0 } .nodeLabel b { display: block; font-size: 28px; line-height: 34px; font-weight: 600; color: #5B39F3 }"}}%%
flowchart LR
    tile0["<b>514</b>engineer-hours"] ~~~ tile1["<b>$51,400</b>cost avoided"] ~~~ tile2["<b>20 hours</b>Blitzy run time"]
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
    section Blitzy, 0.8 days
    none of your engineers :active, 2001-01-01, 19.1h
    section 10 engineers, 9.0 days
    held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h; held :2001-01-01, 168h; held :2001-01-08, 47.9h
    section 5 engineers, 18.0 days
    held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 95.9h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 95.9h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 95.9h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 95.9h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 95.9h
    section 2 engineers, 45.0 days
    held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 168h; held :2001-01-22, 168h; held :2001-01-29, 168h; held :2001-02-05, 168h; held :2001-02-12, 71.9h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 168h; held :2001-01-22, 168h; held :2001-01-29, 168h; held :2001-02-05, 168h; held :2001-02-12, 71.9h
```

Your team sets the direction by approving the plan and reviews the result afterward in the pull request, which contains the proposed changes to your project. That gives you a say in the design without setting aside an engineer to steer it throughout.

# 2. What You Can Do Now

Your business and technical owners can now review the same Salesforce proposal before anyone starts building. Where the legacy catalog recorded what Odoo did, the blueprint connects those rules to proposed business decisions and considers standard Salesforce features before custom work.

**Completed hours by capability.**

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "xyChart": {"width": 600, "height": 152, "showDataLabel": true, "showDataLabelOutsideBar": true, "plotReservedSpacePercent": 45, "xAxis": {"labelFontSize": 15, "labelPadding": 8, "showTick": false, "axisLineWidth": 1}, "yAxis": {"showLabel": false, "showTick": false, "showTitle": false, "showAxisLine": false}}, "themeVariables": {"xyChart": {"backgroundColor": "#FFFFFF", "plotColorPalette": "#5B39F3", "xAxisLabelColor": "#333333", "xAxisLineColor": "#C9C2E8", "dataLabelColor": "#333333"}}, "themeCSS": ".left-axis text { font-size-adjust: 0.52 } .bar-plot-0 text { font-size: 15px; font-weight: 600 } .bar-plot-0 rect { rx: 2px }"}}%%
xychart-beta horizontal
    x-axis ["Review legacy rules by owner", "Plan system handoffs and exits", "Review the lead-to-order design", "Assess Odoo shutdown readiness"]
    y-axis 0 --> 276
    bar [230, 126, 80, 78]
```

| Capability | What it gives you | Hours | Value |
|---|---|---:|---:|
| Review legacy rules by owner | Your process owners can filter the decisions they own, find how each active rule in the legacy catalog was assessed, and see how material changes would be evaluated. They can distinguish lasting changes from temporary effects of running both systems. | 230 | $23,000 |
| Plan system handoffs and exits | Your integration owners can see what each system would send or receive, who would handle a failed exchange, and what would show that a temporary connection can be turned off. | 126 | $12,600 |
| Review the lead-to-order design | Your sales, finance, and access owners can review the proposed path from first contact to a confirmed order, including who could view or act on records. Your finance team can tell quote acceptance, order confirmation, billing, and corrections apart, and distinguish Salesforce orders from purchases paid through the online storefront. | 80 | $8,000 |
| Assess Odoo shutdown readiness | Your architects can see what Salesforce would own, from customer records to seller-led quotes, and which replacements have been proposed for other functions and data. They can trace Odoo dependencies to proposed successors or retirement decisions, so approving a new workflow is not mistaken for authorizing shutdown. | 78 | $7,800 |

# 3. What Is On Your Branch

Your maintainers now have a shared design reference for how the proposed workflows, system boundaries, and handoffs fit together. The documentation lets them revisit a design choice and follow it back to legacy behavior instead of piecing together the rationale from separate sources.

The design delivery accounts for 2,061 billed lines. Code, comments, and removed lines count toward the bill; blank lines do not. Here, the non-comment content counted as code is documentation.

| Category | Files | Code | Comments | Removed | Blank |
|---|---|---|---|---|---|
| Documentation | 3 | 2,061 | 0 | 0 | 604 |

# 4. How It Was Proven

Your teams received a design they can trace back to its sources. The checks verified that references resolve, that shared assessment details agree across the review formats, and that system handoffs and Odoo shutdown dependencies can be traced through the design. The completed hours include the testing, review, and corrections your engineers would otherwise have done.

**How the work was checked.**

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "layout": "dagre", "htmlLabels": true, "flowchart": {"theme": "base", "look": "classic", "htmlLabels": true, "padding": 3, "nodeSpacing": 16, "rankSpacing": 22, "diagramPadding": 2, "wrappingWidth": 200}, "themeVariables": {"fontSize": "15px", "primaryColor": "#F4F1FE", "primaryTextColor": "#333333", "primaryBorderColor": "#F4F1FE", "lineColor": "#5B39F3"}, "themeCSS": ".nodeLabel { display: block; box-sizing: border-box; width: 120px; padding: 10px 0 } .nodeLabel b { display: block; font-size: 28px; line-height: 34px; font-weight: 600; color: #5B39F3 }"}}%%
flowchart LR
    tile0["<b>79</b>reviews"] --> tile1["<b>17</b>test runs"] --> tile2["<b>937</b>issues found"] --> tile3["<b>11</b>tests passing"]
```

The 79 reviews checked the delivered work against the plan and your project’s rules. The 17 test runs exercised the design package, checking its usability as a reference and its compliance with the project’s documentation requirements. Of the 937 issues found, each was fixed before delivery unless the Project Guide lists it as remaining. In all, 11 of 12 automated documentation checks passed. These results are evidence about the blueprint, not about live system behavior. The Project Guide explains what remains before implementation.

# 5. How We Calculated This

- **Engineering effort.** The Project Guide’s 514 completed engineer-hours estimate what an engineer working with an AI coding assistant would need for the delivered work, including testing, review, and corrections.
- **Cost avoided.** At $100 an hour, that effort represents $51,400 in engineering cost avoided, before the price of Blitzy.
- **Working time.** The 12.8 working weeks assume one engineer works 8 hours a day, 40 hours a week, and 2,080 hours a year. Working time excludes weekends; calendar days include them.
- **Team comparison.** A team splits the work evenly. Each engineer works 8 hours a day on 5 of every 7 calendar days. The comparison favors those teams because it leaves out the time engineers spend handing work to one another.
- **Your engineer time.** Blitzy ties up no engineer while it works. This report does not count the time your team spends approving the plan beforehand or reviewing the pull request afterward.
- **Blitzy run time.** The 20 hours count the clock hours when Blitzy was working, not the hours it waited. Blitzy works around the clock, so 24 of those hours are one calendar day.
- **Billed lines.** The line figures cover the delivery billed at commit `4d400ce8c60b3b462383ebe96ed509bab2b565f2`. The bill also charges the current Project Guide and Value Report once each, and their lines are not included in these figures.
