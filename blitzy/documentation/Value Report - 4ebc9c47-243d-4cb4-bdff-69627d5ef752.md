# 1. Value Delivered

Your returning sales reps can reopen saved Odoo CRM work and queue eligible changes through a connection drop, a delivery that would otherwise take one engineer about half a working year to build and verify.

| Engineer-hours | Cost avoided | Blitzy run time | Lines |
|---:|---:|---:|---:|
| 1,137 | $113,700 | 283 hours | 125,347 |

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'xyChart': {'backgroundColor': '#FFFFFF', 'plotColorPalette': '#5B39F3'}}}}%%
xychart-beta horizontal
    title "Calendar days to deliver this work"
    x-axis ["Blitzy", "10 engineers", "5 engineers", "2 engineers"]
    y-axis "Days" 0 --> 99.5
    bar [11.8, 19.9, 39.8, 99.5]
```

Even with the work split across your largest comparison team, building and checking the same capabilities in-house would take longer. You get that engineering capacity back for work your team would otherwise have to set aside.

# 2. What You Can Do Now

Your reps can return to a saved sales pipeline, open a deal and keep recording eligible changes when the signal drops. Before, missing startup data could stop CRM from opening offline, and resending after a lost reply could repeat a change.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'xyChart': {'backgroundColor': '#FFFFFF', 'plotColorPalette': '#5B39F3'}}}}%%
xychart-beta horizontal
    title "Completed hours by capability"
    x-axis ["Test recovery and desktop changes", "Send queued changes in order", "Reopen saved CRM offline", "Edit and track work offline", "Look up supported offline workflows", "Trace sync from browser to server", "Upgrade and keep existing CRM data"]
    y-axis "Hours" 0 --> 285
    bar [285, 279, 271, 159, 54, 51, 38]
```

| Capability | What it gives you | Hours | Value |
|---|---|---:|---:|
| Test recovery and desktop changes | Your engineers can cut and restore a real browser connection to check what the database saved, including in tested cases of interrupted sends and concurrent edits. They can compare screenshots and rerun checks to see whether changes affect existing desktop workflows. | 285 | $28,500 |
| Send queued changes in order | Odoo saves eligible changes on the device before sending them and sends them in order when the connection returns. On a shared device, saved information and pending work stay with the account they belong to; the server uses that account’s permissions and records outcomes so retries don’t apply the same change twice. | 279 | $27,900 |
| Reopen saved CRM offline | Reps can reopen their saved sales pipeline as a board or list, with its saved team, filters and page, then open saved deal details, notes and activities. Odoo tells them how old the data is, marks gaps in the saved history and explains when a new search needs a connection. | 271 | $27,100 |
| Edit and track work offline | Reps can make eligible edits, move deals between stages, create an opportunity, log a text note or finish an activity with feedback. They can see what is waiting to send, what couldn’t be sent and which actions need a connection. | 159 | $15,900 |
| Look up supported offline workflows | Your maintainers can look up which actions work offline, why others require a connection and what the checks showed. The design and data references show what changed and how offline records are stored. | 54 | $5,400 |
| Trace sync from browser to server | Your support engineers can match a browser’s send attempt to the server’s record without logging CRM field values. A dashboard template checked locally shows whether CRM is ready to receive changes and how many changes the server has recorded that still lack confirmation from the browser. | 51 | $5,100 |
| Upgrade and keep existing CRM data | The normal CRM update adds the database structures that record protected changes. In sample databases for CRM and the apps that depend on it, the update kept existing records, their relationships and attachments intact. | 38 | $3,800 |

# 3. What Is On Your Branch

You own both the offline CRM features and repeatable checks your engineers can use when they change them. The production code runs saved views and protected updates and includes configuration for watching how changes reach the server. Tests exercise the browser and server; sample data and a controllable network let your team repeat the same scenarios. Documentation explains which workflows are supported, why the design works as it does and what the checks showed.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'pie1': '#5B39F3', 'pie2': '#A8FDD9', 'pie3': '#B23AF2', 'pie4': '#E4DEFD', 'pieStrokeColor': '#B23AF2', 'pieOuterStrokeColor': '#B23AF2'}}}%%
pie showData title Lines by category
    "Production code" : 37569
    "Tests" : 81695
    "Test data and fixtures" : 2004
    "Documentation" : 4079
```

| Category | Files | Code | Comments | Removed | Blank |
|---|---|---|---|---|---|
| Production code | 53 | 37,366 | 115 | 88 | 2,015 |
| Tests | 27 | 81,521 | 174 | 0 | 4,983 |
| Test data and fixtures | 2 | 1,979 | 25 | 0 | 257 |
| Documentation | 4 | 4,079 | 0 | 0 | 1,119 |

The chart counts the billed code, comment and removed lines in the table. Blank lines are not billed.

# 4. How It Was Proven

You have evidence from real connection cuts: the browser exercised sales workflows and the checks independently read what the database saved. The checks also exercised separate accounts on a shared device and compared data before and after the CRM update.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'primaryColor': '#FFFFFF', 'primaryBorderColor': '#5B39F3', 'lineColor': '#B23AF2'}}}%%
flowchart LR
    specify["Specified"] --> build["Built<br/>125,347 lines"] --> test["Tested"] --> deliver["Delivered<br/>526/528 Odoo test executions passed"]
```

| Tests passing |
|---|
| 526/528 Odoo test executions passed; 9 skipped. Browser cases are reported separately from their Odoo wrappers. |

The wrappers are Odoo tests that launch the browser suites. See the Project Guide for the full test breakdown and release readiness.

# 5. How We Calculated This

- **Engineering effort.** The hours are the Project Guide’s completed hours: what an engineer working with an AI coding assistant would need to do the work, including testing, review and corrections. A working year for one engineer is 2,080 hours.
- **Cost avoided.** Multiply those hours by $100 per hour, or substitute your own rate. This is the engineering cost avoided before the price of Blitzy. Each capability uses the same rate.
- **Calendar days for your team.** The comparison assumes the work is split evenly and each engineer works 8 hours a day on 5 of every 7 calendar days. For your own team, divide the hours by the number of engineers, divide by 8 and multiply by 7/5.
- **Blitzy run time.** The run counts clock hours spent working and excludes hours spent waiting. It works around the clock, so divide active hours by 24 to get calendar days.
- **Billed lines.** The counts cover what this delivery is billed for at commit `f67644368eeb02b779ec6cfdec8e64b408eaa2ae`. The bill also charges the current Project Guide and the current Value Report once each; neither document’s lines are in these figures.
- **Tests passing.** The Odoo pass and skip counts come from the Project Guide. They count test executions, with browser cases reported separately.
