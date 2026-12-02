# User guide

This guide covers the app's new view: the **Prioritise**, **Trend Analysis** and **Query Explorer** tabs, the **Configure** dialog and the shared detail panel. It also covers the Classic view.

Every tab uses the **timeframe** in the header. All costs are for that timeframe. How each cost is calculated is in [How costs are calculated](cost-model.md).

Costs are shown in the currency of your rate card when an admin has fetched it. Otherwise they use public list prices. See [Currency](cost-model.md#currency).

## Prioritise

![Prioritise: assets by cost and effort to fix](../ui/assets/about-overview.png)

Prioritise is a map of every asset with billed query cost: dashboards, notebooks, apps, workflows, Davis anomaly detectors and API callers. It shows where to start fixing.

**Est. saving** is the best modelled intervention for each query pattern, summed once per asset and capped at measured billed cost. Open the evidence to see the calculation. In Query Explorer, **Load saving estimates** adds matching estimates to the billed rows.

**The map.**

- **Up = higher cost.** The vertical position is the asset's billed query cost in the timeframe. The scale is logarithmic, so a few very expensive assets don't squash the rest.
- **Right = easier to fix.** The horizontal position is the number of distinct queries you would have to change. Fewer queries means less work, so those assets sit further right.
- **Bubble size = number of findings** on the asset.
- The dividing lines are the averages of all assets on the map. An asset exactly on a line counts as the lower side.

**The four corners.**

| Corner | Meaning |
|---|---|
| **Act Now** (top right) | High cost and easy to fix. Start here. |
| **Plan & Fund** (top left) | High cost but many queries to change. Plan the work. |
| **Quick Win** (bottom right) | Lower cost, easy to fix. |
| **Deprioritise** (bottom left) | Lower cost and harder to fix. |

Each corner name on the map has an info icon. Hover it to see what the bubbles in that corner mean.

**Assets with no finding.**

- They are counted in Deprioritise.
- Those that cost more than the cost dividing line sit at the top of Deprioritise, spread across the corner. They are sorted by cost, highest at the top, and are not drawn to scale.
- Below them, Deprioritise bubbles are placed by their true cost.
- Bubbles that overlap are only moved sideways, so a bubble's height always follows its cost (or its cost order at the top of Deprioritise).

The four cards above the map show how many assets are in each corner and their total cost. Click a bubble to open the [detail panel](#the-detail-panel).

**Pattern Explorer.** The second tab on Prioritise lists the assets that match at least one finding pattern, and follows the **All types** and **Top 10 per quadrant** filters above the map. Each row shows the asset, its type, its quadrant as a coloured tag, its cost, how many of the five patterns it matches and its effort (queries to change). Sort by **Patterns** to see the busiest assets first. Select a row to open the detail panel, whose Findings tab names the patterns.

Every asset with billed query cost is on the map. An asset with no finding is plotted in Deprioritise (it has nothing to fix yet), so the cost on the map adds up to the billed query cost.

**Findings.** The app checks every asset for five kinds of finding:

- **Duplicate Query Detection**: the same query runs from several places.
- **High-Refresh Dashboard**: a dashboard that refreshes very often.
- **Missing Best Practices**: queries with an unbounded scan limit, no bucket restriction, no field selection or, for aggregations, no sampling ratio. Two groups of queries are included:
  - the log queries that scan the most per execution (the 250 highest), and
  - any billed query that scanned at least 100 GiB and either read buckets that matched nothing (at least half of its scan, with no bucket restriction) or returned no records for at least half of its scan. There is no row limit on this second group.

  The reasons are listed on each query pattern: how much of the scan was in buckets with no matches and which buckets did match, how much returned nothing, and a timeframe wider than 7 days (taken from the execution, not the query text). Bucket names are shown in the app and are not sent to Ask Assist.
- **DQL-to-Metric Candidate**: frequent aggregation queries that a metric could replace.
- **High-volume Query Owner**: a query run many times by a single owner, often an automation nobody watches.

## Trend Analysis

![Trend Analysis: Grail spend over time](../ui/assets/about-trend.png)

Trend Analysis shows your Grail spend for the timeframe.

**The four cards.**

| Card | Meaning |
|---|---|
| **Grail spend** | Query + Ingest & Process + Retain. |
| **Query** | The cost of billed queries. |
| **Ingest & Process** | The cost of data ingested and processed into Grail. |
| **Retain** | The cost of keeping data in Grail buckets. |

Each card splits its cost into **Logs**, **Traces** and **Other** (events and metrics), and shows its share of Grail spend.

The Query, Ingest & Process and Retain cards also show a unit cost under the split: `$X / GiB scanned`, `$X / GiB ingested` and `$X / GiB-day`. It is the card's estimated cost divided by its billed volume in the timeframe. Grail spend has no unit cost. See [Unit cost and compare halves](cost-model.md#unit-cost-and-compare-halves). By default the next line compares the second half's unit cost with the first half's. Selecting a previous period or custom baseline compares the selected range's unit cost with that baseline. A percentage needs billed volume in both periods and a positive baseline unit cost. [Trend comparisons](trend-planning.md)

**The sub-tabs.**

- **Trend**: daily Ingest & Process or Retain cost, split by bucket, or daily Query cost, split by app (Dashboard, Notebook, API and so on, as in Top apps). Toggle between Ingest & Process, Retain and Query, and between Logs and Traces. The Query series is loaded with the page, because the Query card's change line uses it. Events and other data types are not charted, so the bars can add up to less than the Query card. Use **View** to switch between **Daily** and **Compare**. See [Compare halves](#compare-halves).
- **Top buckets**: the buckets with the highest cost, with their data type, retention, Ingest & Process cost and Retain cost.
- **Bucket strategy**: for each log bucket, compares usage-based billing with Retain with Included Queries (RwIQ) for the timeframe. See [Bucket strategy](#bucket-strategy).
- **Top apps**: the apps and assets with the highest query cost.
- **Top 10 users**: the 10 users with the highest query cost. Links take you to Query Explorer, filtered to that user.

Each sub-tab shows the top rows. Use the links to see the full list.

### Compare halves

On the Trend sub-tab, choose **Compare**. The default **Compare halves** baseline splits the timeframe in two. The comparison shows the following figures.

- **First half** and **Second half**: the total cost of each half, with its dates (`YYYY-MM-DD to YYYY-MM-DD`).
- **Change**: the second half minus the first, in dollars and percent. Red means cost went up, green means it went down.
- A table of the biggest movers: up to 8 buckets (apps for Query), largest dollar change first. **Volume** is the change in billed volume in percent, or "—" when the first half had no volume.

It follows the Logs/Traces and Ingest & Process / Retain / Query toggles. A partial last day is left out, and with an odd number of days so is the middle day, so both halves have the same number of days. It needs at least 4 whole days of cost. Compare halves uses the loaded rows. Choose **Previous period** for the preceding range of equal duration, or **Custom range** to apply inclusive UTC dates. The cards and movers then compare both ranges. Switching sub-tabs returns the chart to Daily and preserves the applied baseline. [Comparison calculations](trend-planning.md)

### Bucket strategy

Bucket strategy lists your log buckets (not `default_database_monitoring`) and compares, for the timeframe, usage-based billing (Retain + Query) with Retain with Included Queries (RwIQ).

| Column | Meaning |
|---|---|
| **Bucket** | The bucket name. |
| **Retention** | The bucket's retention. |
| **Stored GiB** | The bucket's current size. |
| **Scanned GiB** | Query scans of the bucket in the timeframe. |
| **Scan ÷ stored** | Scanned GiB divided by stored GiB. |
| **Current model** | How the bucket's Retain was billed in the timeframe: Usage-based, RwIQ, Split (both tiers on more than one day) or "since MM-DD" when the model changed (a single day with both tiers is the day it changed). If no Retain was billed, it comes from the bucket's included-query days. When billing and the bucket setting disagree, the setting is shown in brackets. |
| **Estimated difference (USD)** | The estimated saving from switching model, or how much more the other model would cost. |
| **Suggestion** | See below. |

**Suggestions.**

- **Consider RwIQ**: RwIQ is estimated to be cheaper.
- **Keep usage-based** or **Keep RwIQ**: the current model is estimated to be cheaper.
- **Consider usage-based**: the bucket is billed at RwIQ, but usage-based is estimated to be cheaper.
- **Route to purpose buckets**: shown on `default_logs` when it holds 20% or more of all stored log data.
- **Split retention** compares the cost of 10–35 included days with standard prices for older data. The suggestion shows which window to keep or consider, or when usage-based pricing is cheaper. It assumes scans and stored volume are evenly distributed by age.
- **Not eligible: <reason>**: default, built-in or custom bucket rules make the bucket ineligible.
- **Configuration not reported**: the bucket's configuration is not available.
- **No recorded scans**, **Scan data incomplete**, **Bucket attribution missing**, **Loading scans…** or **Scan query failed**: the bucket's scan volume is missing, for the reason shown (these are the same reasons the Classic Log bucket storage table gives), so no estimate is shown. Empty buckets show **No recorded scans**.
- **Rates unavailable** or **Size not reported**: the rate card or the bucket's stored size is missing.

A bucket can include queries for 10 to 35 days; retention beyond that is billed as usage-based. RwIQ suits buckets that are scanned heavily or queried by users who do not follow DQL best practices. Usage-based suits data that is rarely queried or kept for a long time.

Rows with the largest saving come first. The line above the table counts the buckets to consider for RwIQ, the buckets to consider usage-based, and the buckets whose setting does not match their billing. If billing data cannot be loaded, the current model comes from the bucket setting.

The estimate is advisory and read-only: the app never changes a bucket. For how it is calculated, see [Bucket strategy estimate](cost-model.md#bucket-strategy-estimate). The Classic view keeps its Log Licensing Advisor.

## Query Explorer

![Query Explorer: every billed query](../ui/assets/about-explore.png)

Query Explorer lists every billed query in the timeframe. Each row is one query text, run by one user, from one asset, against one table.

| Column | Meaning |
|---|---|
| **Query** | The first part of the query text. Open the row to see all of it. |
| **Asset** | The dashboard, notebook, app, workflow, detector or API caller that ran it. See [Private and named assets](#private-and-named-assets). |
| **Table** | The Grail table the query read, such as `logs` or `spans`. |
| **User** | The user who ran it. Emails are masked. |
| **Executions** | How many billed queries (query IDs) it ran in the timeframe. Queries with no billing event are not counted. |
| **Billed GiB** | The data volume Dynatrace billed for these runs. |
| **Billed cost** | Billed GiB × the query rate for the table's data type. |

The total of **Billed cost** over all rows equals the **Query** card in Trend Analysis.

**Filter the list.** Use the panel on the left to filter by **Asset type**, **Asset**, **Table**, **User** and **Data type**, or type in the filter field. Asset and User have a search box.

**Open a row** to see the query's full DQL and the asset's findings in the [detail panel](#the-detail-panel).

**Asset types.**

| Type | What it is |
|---|---|
| Dashboard, Notebook | A document. |
| App | A Dynatrace or custom app, for example Logs or a classic log view. |
| Workflow | An automation workflow, including site reliability guardians run by a workflow. |
| Davis Anomaly Detector | A custom anomaly detector. |
| Query API / Integration | A call to the query API from outside an app, such as a CLI, an MCP server or a script using a platform token or OAuth client. |

How the app decides the asset is in [Attribution](cost-model.md#attribution).

**Load time.** A 30-day timeframe can take around 10 seconds to load in Query Explorer. Shorter timeframes are faster.

## Configure

Open **Configure** from the header. It has two tabs. Everyone can view them; only admins can change anything.

### Rate card

- **Status**: whether the rate card is connected, which rates are in use ("Your contracted rate card" or "Public list prices"), and when they were last fetched.
- **Priority cards**: the three rate sources and which one is in use: the API rate card, public list prices, and the manual override.
- **Rates by data type**: for Logs, Events, Traces and Metrics, each capability (Ingest & Process, Query, Retain) with its unit, your API rate, the public list price, any override, and the rate in use.
- **Use manual override** (admins): turn on to enter your own Logs rates. They apply only while the switch is on, and only for the rates you enter.
- **Connection** (admins): the account UUID and vault ID, shown masked, with **Test connection**. See [Admin setup](setup.md).
- **Fetch now** (admins): reads the latest rates from your account.

If the last fetch is more than 30 days old, a banner at the top of the app asks an admin to fetch again.

### Admins

The list of app admins. Admins can fetch rates, change the override and the connection, and add or remove admins. See [Admins](setup.md#admins).


## The detail panel

Open it by clicking a bubble on Prioritise, or a row in Query Explorer. It shows the asset's name, type, cost and the users who ran its queries. It has three tabs.

### Findings

The asset's findings by type, with their counts, plus **Usage and cost**: executions, billed GiB and billed cost. On Query Explorer, findings may take a moment to load the first time you open a panel; the panel shows "Loading findings…" until they arrive.

### Evidence

The asset's billed queries, costliest first, with their DQL. For each query the app shows the best text it can find:

- **The stored query**: for dashboards, notebooks, workflows and anomaly detectors, the real DQL from the tile, section, task or detector, when you can read it.
- **The executed text**: for apps and API callers, the text that ran. There is no stored query for these.
- **The recorded text**: when the stored query can't be read, the text as Grail recorded it. Grail masks literal values in recorded text.

A query whose stored text has variables may show more than one possible match.

### Ask Assist

Ask Davis Assist for a recommendation on this asset. It works for dashboards, notebooks, Davis anomaly detectors, workflows, apps and integrations, and only runs when you click. The app sends the asset type and ID, the timeframe, cost figures and the DQL with comments and quoted values removed. It never sends user names, emails or asset names. See [Assist](security.md#davis-assist).

Each recommendation can include an **optimised DQL**: the pattern's own DQL rewritten to fix its flagged checks, shown under Implementation guidance, with every change marked `// Fix:`. The app checks it before showing it: it must name its pattern, mark at least one change, and keep every other line of the original query. If it does not, the recommendation shows without a rewrite. Values that were removed before asking appear as placeholders such as `<redacted-literal-1>` and bucket names as `<bucket-name>`: put the originals back and check the query before you use it.

## Private and named assets

Dashboards and notebooks are shown by name when you can open them, for example **"Weekly Ops Dashboard"**.

When the app has checked and you can't open the document (it isn't shared with you, or it was deleted), it is shown as **"Private Dashboard 1a2b3c4d…"** or **"Private Notebook …"**. Hover to see the full ID.

Until the check finishes, or if it fails, the document is shown by its ID. Apps, workflows, detectors and API callers are never renamed.

Names depend on who is looking: two users can see different labels for the same asset.

## CSV export

In Query Explorer, click the download icon above the table. One click downloads the rows you have filtered, in the current sort order, across all pages.

The file is named `explore-billed-queries-<from>-<to>.csv` and has these columns: Query (preview), Asset (the label you see), Asset ID, Asset type, Table, User (masked), Executions, Billed GiB and Billed cost. Numbers are plain, without currency symbols. Private documents read "Private Dashboard <full id>".

## Classic view

The earlier layout is still available. Open the ⓘ menu and choose **Classic view**. Choose **Back to new view** to return.

Classic view has these tabs: Overview, Asset Workspace, Quadrant, Recommendations (including the Log Licensing Advisor), Query Inventory, Attribution (when enabled), Rate Card Validation and Free Assets. It uses the same rate card and admin list as the new view.

## Planning and cost ownership

See [spend spikes](spend-monitoring.md) and [comparison periods](trend-planning.md).
