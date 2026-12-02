# How costs are calculated

Every cost in the app comes from Dynatrace **billing events** in Grail, multiplied by a rate. The app does not estimate cost from scanned volume or query shapes. If Dynatrace didn't bill it, the app shows no cost for it.

All costs cover the selected timeframe.

## Data types

Each billing event belongs to one data type:

| Data type | Includes |
|---|---|
| **Logs** | Log events |
| **Events** | Events and business events |
| **Traces** | Spans |
| **Metrics** | Metric data points |

For queries, the data type comes from the table the query read: spans are Traces, business events and events are Events, and so on. A query on any other table (for example a DEM table) uses the Logs query rate.

## Query

**Query cost = billed GiB × the query rate for the data type.**

- Billed GiB is the volume Dynatrace billed for the query.
- Metrics queries cost nothing. They are included in Ingest & Process.
- No estimates: a query with no billing event has no cost. The cost shown on a finding pattern, and the flagged cost of an asset, is the billed cost of the queries flagged (each query counted once, even when several checks flag it), so it is never more than the asset's own billed cost.
- **Only billed queries count anywhere in the app.** Users, executions and findings are taken from queries that have a billing event. A query that ran but was never billed (for example any Dynatrace employee's queries, or a query that scanned nothing) is not an execution, its user is not listed, and it cannot raise a finding. An execution is one billed query ID (Grail writes several execution records per query ID; they are counted once).

The total of every row in Query Explorer equals the Query card in Trend Analysis.

## Ingest & Process

Ingest & Process is priced per data type.

| Data type | Quantity billed | Rate |
|---|---|---|
| **Logs** | Billed bytes | per GiB |
| **Events** | Billed bytes | per GiB |
| **Traces** | OTLP volume, plus Full-Stack trace volume above what Full-Stack monitoring includes | per GiB |
| **Metrics** | Billable data points, plus Full-Stack data points above what Full-Stack monitoring includes | per data point |

**Traces and metrics.** Full-Stack hosts include some trace volume and some metric data points, based on their memory. The app charges only the volume above that allowance, following the Dynatrace licensing rules.

- OTLP trace ingest is always billable.
- Adaptive trace volume is included, unless the app setting "Extended trace ingest contracted" is on. Then adaptive volume above the allowance is billable.
- Metric data points not from Full-Stack monitoring are billable.
- The Infrastructure Monitoring allowance is not applied.

## Retain

**Retain cost = GiB-days stored × the bucket's retain rate.**

GiB-days is the average volume a bucket held during each day of the timeframe, added up over the days. Only the part of the timeframe you selected counts, so a timeframe that starts at noon counts only the hours from noon. This matches how Dynatrace bills retention.

**Retain with included queries.** A bucket whose retention tier includes queries uses the "Retain with included queries" rate instead of the normal retain rate.

**Daily trend.** The daily Retain value in Trend Analysis is the sum over all buckets for that day. The sum of all days equals the Retain card.

## Bucket strategy estimate

The Bucket strategy sub-tab in Trend Analysis compares two models for each log bucket over the timeframe:

- **Retain = billed GiB-days × the retain rate.**
- **Query = scanned GiB × the Query rate.**
- **RwIQ = billed GiB-days × the Retain with included queries rate.**

Usage-based cost is Retain + Query. The estimated difference compares it with RwIQ.

- Billed GiB-days are the bucket's Retain in the timeframe, on both tiers. They come from the trend data the page already loads, so there is no extra request.
- A bucket with no billed Retain uses stored GiB × days instead, so its current stored size is held constant.
- The current model comes from billing: RwIQ if Retain was billed at the RwIQ rate, usage-based if at the standard rate. Both tiers on more than one of the same days is a split and counts as RwIQ. Otherwise both tiers mean the model changed: a single day with both tiers is the day it changed, and the latest tier is the current model.
- Without billed Retain, the current model comes from the bucket's included-query days. When billing and the setting disagree, the row shows a mismatch.
- Rates come from the rate card (**Configure** → **Rate card**).
- It uses query scan volume, not billed GiB.
- It excludes query discounts and included-allowance overages.
- For retention over 35 days or a partially included bucket, the advisor evaluates every permitted included window from 10 through the smaller of 35 and the retention period. With a window of K days and N retained days, the model assigns K/N of the volume (billed GiB-days, or current storage when none were billed) and of the scan volume to the included tier. The rest incurs standard retention and query charges. This assumes uniform volume and access by age. A workload that mostly queries recent logs can have a different optimum.
- The estimated difference is usage-based cost minus the cheapest included option. A tie preserves the current model and, where possible, its current window. The calculation excludes allowance overages and never changes a bucket. [Dynatrace included-query billing](https://docs.dynatrace.com/docs/analyze-explore-automate/logs/lma-use-cases/lma-e2e-included-log-queries)

The estimate is advisory. The app never changes a bucket.

## Unit cost and compare halves

**Unit cost.** The Query, Ingest & Process and Retain cards show the cost per GiB scanned, per GiB ingested and per GiB-day:

unit cost = sum of estimated cost over the rows measured in GiB / sum of billed GiB over the same rows

Rows not measured in GiB are left out of both sums. Metrics ingest is priced per data point, so it is not in this line. The unit cost is an estimate from the rate card. It mostly follows the rates, and moves with the data mix and with included volume (for example Retain with Included Queries). It is computed from data the page already loads and adds no request. It shows nothing when the timeframe has no billed volume. It has 2 decimals from $1, 3 from $0.01 and 4 below that.

**Unit cost change.** With Compare halves selected, the line under each category card expresses its unit-cost change as a percentage. The calculation is (second half cost / second half GiB − first half cost / first half GiB) / (first half cost / first half GiB). It uses the same halves as Compare halves and the same rows as the unit cost (GiB or GiB-day rows, every data type, Metrics ingest left out). Ingest & Process and Retain are read from the trend response the page loads. Query is read from the Query daily series, which is loaded with the page (one extra request); the Trend Query view reuses it. The line is not shown when the timeframe is too short or a half has no billed volume.

**Compare halves.** The halves are cut from the daily rows already loaded, so it adds no request:

- A partial last day (under 60% of the average of the other days) is left out.
- With an odd number of days, the middle day is left out, so both halves have the same number of days.
- It needs at least 4 whole days. Otherwise it shows "Nothing to compare".
- change = second half − first half, in dollars and in percent of the first half.
- volume change = (second half GiB − first half GiB) / first half GiB, in GiB or GiB-day. It is "—" when the first half has no volume.

The biggest movers are up to 8 buckets (apps for Query), sorted by absolute dollar change. Compare halves uses the selected timeframe. Previous period and Custom range compare the same movers across two requested windows. With either external baseline, spend change equals selected spend minus baseline spend. Unit-cost change equals the selected unit cost divided by the baseline unit cost, minus one, expressed as a percentage. [Trend comparison method](trend-planning.md)

## Rates

### Where rates come from

For each data type and capability (Ingest & Process, Query, Retain), the app picks a rate in this order:

1. **Manual override**: only when an admin has turned on "Use manual override", and only for the rates entered. Overrides are available for the Logs rates.
2. **API rate card**: the rate from your account's rate card, after an admin has fetched it. See [Admin setup](setup.md).
3. **Public list price**: when there is no override and no fetched rate.

Each rate is resolved on its own. If your rate card lacks one rate, that rate falls back to the public list price.

The app reads only the current licence period: the quote whose start and end dates cover today. It reads only the Logs, Events, Traces and Metrics rates. Infrastructure, DEM and other capabilities are ignored.

### Public list prices

| Capability | Logs, Events, Traces | Metrics |
|---|---|---|
| Ingest & Process | 0.20 per GiB | 0.15 per 100,000 data points |
| Query | 0.0035 per GiB | 0 (included) |
| Retain | 0.0007 per GiB-day | 0.0007 per GiB-day |
| Retain with included queries (Logs) | 0.02 per GiB-day | – |

### Currency

The app works with plain numbers. It never assumes a currency or converts between currencies.

- When rates come from your rate card, the app shows the rate card's currency code next to rates and costs.
- At public list prices, or with a manual override, the numbers are in the currency the rate is in.

## Attribution

Every billed query is assigned to one asset, using the details Dynatrace records with it.

| Asset type | How it is found |
|---|---|
| **Dashboard** | The query ran from a dashboard. |
| **Notebook** | The query ran from a notebook. |
| **App** | The query ran from an app or platform service, but not from a document. For example the Logs app or a classic log view. |
| **Workflow** | The query ran inside an automation workflow, including a site reliability guardian run by a workflow. Each workflow is one asset. |
| **Davis Anomaly Detector** | The query ran for a custom anomaly detector. Each detector is one asset. |
| **Query API / Integration** | The query came through the query API, outside any app. |

**Query API / Integration in detail.** A tool that names itself, such as a CLI or an MCP server, is shown by that name. Otherwise the app uses Dynatrace audit records to find the platform token or OAuth client that made the call. When exactly one credential matches, the query is assigned to it, shown as "Platform token dt0s16.…ABCD" or "OAuth client dt0s02.…ABCD" (the prefix and last 4 characters of the public ID only).

**"Unattributed query activity"** is a query API call the app can't tie to one credential. That happens when:

- two or more credentials match the call;
- no credential matches;
- the user signed in with an OAuth sign-in as themselves, so no separate credential exists;
- the audit records couldn't be read in full.

A query that ran from a dashboard or notebook that can't be identified is grouped under that asset type.

## The prioritisation map

The Overview map places each asset with billed query cost on two axes.

- **Cost axis (vertical).** The asset's billed query cost, on a logarithmic scale. The divider is the average of the log costs of all assets on the map.
- **Effort axis (horizontal).** The number of distinct queries you would have to change to fix the asset. Fewer queries is easier, so it is further right. The divider is the average over all assets.
- **Bubble size.** The number of findings on the asset.

An asset above the cost divider and right of the effort divider is **Act Now**. An asset exactly on a divider counts as the lower-cost or harder-to-fix side. The corners are explained in the [user guide](user-guide.md#overview).

An asset with no finding is in Deprioritise whatever its cost. If it costs more than the cost divider, it sits at the top of Deprioritise, spread across the corner, sorted by cost and not drawn to scale. Every other bubble is placed by its true cost. Bubbles that overlap are only nudged sideways, never up or down.

The two cost measures in the app are never merged: the map uses billed query cost only, never ingest or retain.

## Estimated query savings

Each finding pattern shows a dollar estimate for the selected window and the assumption behind it. An asset's total includes every observed pattern, including those beyond the ten displayed in the detail panel.

| Finding | Calculation |
|---|---|
| Duplicate | Retain the first document in stable ID order. Other copies receive their own measured billed cost if their consumers can reuse the retained result. A shared document or missing document-level billing contributes zero. |
| High refresh | Allow six refreshes per user in each flagged half-hour. Price excess runs at the average cost per billed run for the same document and exact query. |
| Missing bucket restriction | Multiply each matching group's billed cost by the fraction of on-demand GiB from buckets with zero matches. Historical matches inform the scenario. A subsequent window can match other buckets. |
| DQL to metric | For a single scalar summary, subtract one metric point per minute across the entire window, priced using the effective metric ingest rate. Grouped or unrecognised shapes contribute zero until cardinality is known. |
| Other findings | A flagged owner, scan limit, sampling setting or timeframe alone supplies no avoidable amount. The estimate is zero. |

When checks overlap, the calculation uses the largest single intervention per normalised pattern. Repeated evidence for the same billed group counts once. Each pattern is capped at its associated cost. If the uncapped total exceeds the asset's measured bill, all pattern estimates scale down proportionally. Missing measured asset cost yields zero credit.

In Query Explorer, **Load saving estimates** retrieves the finding census. For the same time window, an exact pattern match receives a proportional share of the pattern estimate based on the row's billed cost. An em dash means no matching estimate is available, for example when query text is missing or truncated. Filtering the table preserves the original allocation.

## Known limits

- **Query Explorer load time.** A 30-day timeframe can take around 10 seconds to load in Query Explorer. Shorter timeframes load in a few seconds.
- **Long timeframes in Prioritise.** Users, executions and findings come only from billed queries, which means matching every execution to its billing event. The checks share one query per piece of the timeframe. Up to 14 days that is one query (about 3 seconds). Longer timeframes are cut into 7-day pieces that run in parallel: about 6 seconds at 30 days, 21 at 60 days and 31 at 90 days. Timeframes much longer than 90 days can approach the time a function may run.
- **Real query text.** The app shows the stored DQL of a dashboard, notebook, workflow or anomaly detector only when the person viewing can read it. Private documents and other users' private workflows show the text as Grail recorded it, with literal values masked.
- **Names.** Dashboard and notebook names come from document metadata and depend on who is viewing. See [Private and named assets](user-guide.md#private-and-named-assets).
- **Rate card.** The app reads only the current licence period. It doesn't fetch automatically.
