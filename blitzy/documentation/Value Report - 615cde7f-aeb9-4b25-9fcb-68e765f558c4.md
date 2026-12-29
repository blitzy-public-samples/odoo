# 1. Value Delivered

You can plan your move from Odoo CRM to Salesforce Lightning without piecing together the business rules and system dependencies from scratch. Producing and checking this blueprint with an AI coding assistant would have held one of your engineers for 12.3 working weeks. Your engineers were free for other work while Blitzy built it.

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "layout": "dagre", "htmlLabels": true, "flowchart": {"theme": "base", "look": "classic", "htmlLabels": true, "padding": 3, "nodeSpacing": 16, "rankSpacing": 22, "diagramPadding": 2, "wrappingWidth": 200}, "themeVariables": {"fontSize": "15px", "primaryColor": "#F4F1FE", "primaryTextColor": "#333333", "primaryBorderColor": "#F4F1FE", "lineColor": "#5B39F3"}, "themeCSS": ".nodeLabel { display: block; box-sizing: border-box; width: 172px; padding: 10px 0 } .nodeLabel b { display: block; font-size: 28px; line-height: 34px; font-weight: 600; color: #5B39F3 }"}}%%
flowchart LR
    tile0["<b>492</b>engineer-hours"] ~~~ tile1["<b>$49,200</b>cost avoided"] ~~~ tile2["<b>24 hours</b>Blitzy run time"]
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
    section Blitzy, 1.0 days
    none of your engineers :active, 2001-01-01, 23.9h
    section 10 engineers, 8.6 days
    held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h; held :2001-01-01, 168h; held :2001-01-08, 38.3h
    section 5 engineers, 17.2 days
    held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 76.7h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 76.7h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 76.7h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 76.7h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 76.7h
    section 2 engineers, 43.1 days
    held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 168h; held :2001-01-22, 168h; held :2001-01-29, 168h; held :2001-02-05, 168h; held :2001-02-12, 26.3h; held :2001-01-01, 168h; held :2001-01-08, 168h; held :2001-01-15, 168h; held :2001-01-22, 168h; held :2001-01-29, 168h; held :2001-02-05, 168h; held :2001-02-12, 26.3h
```

With a coding assistant, your engineer starts each piece of work, steers it and checks the result. With Blitzy, your team approves the plan up front and reviews the pull request, the proposed changes to your project, at the end. That gives your engineers room to keep other priorities moving during the build.

# 2. What You Can Do Now

Your sales, data and engineering leads can plan the move across the CRM functions in scope: what should change, which system should own the records and what evidence will count at handoff. The detailed planned checks focus on lead conversion, starting with a lead that matches an existing customer.

**Completed hours by capability.**

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "xyChart": {"width": 600, "height": 190, "showDataLabel": true, "showDataLabelOutsideBar": true, "plotReservedSpacePercent": 45, "xAxis": {"labelFontSize": 15, "labelPadding": 8, "showTick": false, "axisLineWidth": 1}, "yAxis": {"showLabel": false, "showTick": false, "showTitle": false, "showAxisLine": false}}, "themeVariables": {"xyChart": {"backgroundColor": "#FFFFFF", "plotColorPalette": "#5B39F3", "xAxisLabelColor": "#333333", "xAxisLineColor": "#C9C2E8", "dataLabelColor": "#333333"}}, "themeCSS": ".left-axis text { font-size-adjust: 0.52 } .bar-plot-0 text { font-size: 15px; font-weight: 600 } .bar-plot-0 rect { rx: 2px }"}}%%
xychart-beta horizontal
    x-axis ["Plan the move in waves", "Map which system owns what", "Decide which rules to keep", "Know what counts as acceptance", "Trace the schedule assumptions"]
    y-axis 0 --> 214
    bar [178, 128, 80, 73, 33]
```

| Capability | What it gives you | Hours | Value |
|---|---|---:|---:|
| Plan the move in waves | Program leads can sequence the move from a proposed lead-conversion proof through handoff in a sandbox, a test environment separate from live operations. They can see what each stage depends on, what evidence closes it and how to rehearse a data move or a return to Odoo. | 178 | $17,800 |
| Map which system owns what | System owners can see which records Odoo would still own as Salesforce takes on CRM work, and when the connections between systems would change. That gives teams a common plan for how the systems can work side by side. | 128 | $12,800 |
| Decide which rules to keep | Sales and security owners can see which Odoo rules the blueprint proposes keeping, changing or leaving open. They can also see the conditions that make a security observation relevant to their review. | 80 | $8,000 |
| Know what counts as acceptance | Sales and access owners can trace proposed requirements to the evidence they would need for sign-off. For turning a lead into a sales opportunity, that means comparing business outcomes: the right customer link, no unintended duplicates and visibility for the right roles. | 73 | $7,300 |
| Trace the schedule assumptions | Planners can compare both approaches against the same scope and milestones, and see what inputs each schedule calculation would use. They can distinguish the planned order from estimates that depend on measured inputs. | 33 | $3,300 |

# 3. What Is On Your Branch

Your maintainers inherit a blueprint they can update as migration decisions change. They have editable planning materials, the records and figure sources that keep those materials traceable, and print copies for reviewers.

The delivery totals 4,040 billed lines. The bill counts code, comments and removed lines, but not blank lines.

| Category | Files | Code | Comments | Removed | Blank |
|---|---|---|---|---|---|
| Documentation | 58 | 4,040 | 0 | 0 | 543 |

# 4. How It Was Proven

Your reviewers can use the print copies to discuss the same plan as your engineers: the diagrams and charts matched their source images, and the PDFs passed checks for headings, fonts and links. That verification applies to the blueprint itself, not to Salesforce behavior.

**How the work was checked.**

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "layout": "dagre", "htmlLabels": true, "flowchart": {"theme": "base", "look": "classic", "htmlLabels": true, "padding": 3, "nodeSpacing": 16, "rankSpacing": 22, "diagramPadding": 2, "wrappingWidth": 200}, "themeVariables": {"fontSize": "15px", "primaryColor": "#F4F1FE", "primaryTextColor": "#333333", "primaryBorderColor": "#F4F1FE", "lineColor": "#5B39F3"}, "themeCSS": ".nodeLabel { display: block; box-sizing: border-box; width: 120px; padding: 10px 0 } .nodeLabel b { display: block; font-size: 28px; line-height: 34px; font-weight: 600; color: #5B39F3 }"}}%%
flowchart LR
    tile0["<b>61</b>reviews"] --> tile1["<b>31</b>test runs"] --> tile2["<b>386</b>issues found"] --> tile3["<b>26</b>tests passing"]
```

The delivery included 61 reviews that checked the work against the plan and your project's rules, and 31 test runs that checked the materials in the forms readers and document tools use. The Project Guide records 26 of 27 documentation check groups passing.

The delivery identified 386 issues and corrected them before delivery except where the Project Guide records remaining work or a divergence. The completed hours include the testing, review and corrections your engineers would otherwise have done. See the Project Guide for the supporting evidence and release status.

# 5. How We Calculated This

- **Effort.** The Project Guide's 492 completed hours estimate what an engineer using an AI coding assistant would need to do the same work, including testing, review and corrections.
- **Cost avoided.** At $100 an hour, the completed work represents $49,200 in engineering cost avoided, before the price of Blitzy. Use your own hourly rate to estimate the cost for your team.
- **Working time.** One engineer works 8 hours a day, 40 hours a week and 2,080 hours a year. That makes 492 hours equal to 12.3 working weeks. Working time excludes weekends; calendar days include them.
- **Team comparison.** Divide the work evenly among the engineers, each working 8 hours a day on 5 of every 7 calendar days. This favors teams of two or more because it leaves out the time engineers spend handing work to one another.
- **Your engineers' time.** Blitzy ties up no engineer while it works. Your team's time approving the plan beforehand and reviewing the pull request afterward is not counted.
- **Blitzy's run time.** The 24 hours count clock time spent working, not time spent waiting. Blitzy works around the clock, so 24 active hours are one calendar day.
- **Billed lines.** The line figures cover the delivery billed at commit `92f2b200af738851dda7b9d65ae0e84e7c8d3ac9`. The current Project Guide and Value Report are each billed once; their lines are not included in these figures.
