import { isResultTruncated, resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { ATTRIBUTION_FIELD_DQL, BILLED_QUERY_EVENTS_DQL } from "./lib/contextCostCensus";
import { billedQueryCostDql, DATA_TYPE_FIELD_DQL, typeRatesOf, type TypeRates } from "./lib/typeRates";

// Query cost per UTC day, per data type, per app (the Attribution row), for the Trend Analysis
// "Query" cost type. The same population and pricing as the Overview Query KPI and Query
// Explorer: every deduplicated query billing event whose own timestamp is in the window
// (BILLED_QUERY_EVENTS_DQL), priced per event at its data type's Query rate (billedQueryCostDql).
// So the bars of all data types add up to the Query KPI to the cent.
//
// Query billing events carry no bucket (Ingest and Retain are stacked by bucket), so the stack
// is the Attribution row: Dashboard, Notebook, Workflow, API, an app, ... as in Top apps.
//
// One small aggregate (days × data types × attributions, a few hundred rows): the browser asks
// for it only when the Query cost type is selected, so it adds nothing to the default Trend load.

function buildQuery(rates: TypeRates): string {
  return `${BILLED_QUERY_EVENTS_DQL}
| ${DATA_TYPE_FIELD_DQL}
| ${ATTRIBUTION_FIELD_DQL}
| summarize {billedBytes = sum(toDouble(billed_bytes)), costUsd = sum(${billedQueryCostDql(rates)}), queries = countDistinct(query_id)},
    by: {day = bin(timestamp, 1d), dataType, attribution}
| sort day asc, costUsd desc`;
}

export interface QueryDailyTrendRow {
  /** UTC day start, ISO 8601. */
  day: string;
  /** The Attribution row (api/lib/contextCostCensus.ts ATTRIBUTION_FIELD_DQL). */
  attribution: string;
  dataType: "Logs" | "Events" | "Traces" | "Metrics" | "Other";
  billedGiB: number;
  costUsd: number;
  /** Distinct billed query ids of that day. */
  queries: number;
}

const MAX_RESULT_RECORDS = 50_000;
const DATA_TYPES: ReadonlySet<string> = new Set(["Logs", "Events", "Traces", "Metrics", "Other"]);

export default async function (payload: unknown = undefined): Promise<QueryDailyTrendRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  // Grail returns 1,000 records unless told otherwise; 90 days of days × data types × apps is more.
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), resolveTimeRange(payload), { maxResultRecords: MAX_RESULT_RECORDS });
  // Never draw a cut series as a complete one.
  if (isResultTruncated(result)) throw new Error("The Query trend reached the result limit. Narrow the timeframe.");
  const records = result.records;
  const rows: QueryDailyTrendRow[] = [];
  for (const record of records) {
    const day = toStr(record?.["day"]);
    const dataType = toStr(record?.["dataType"]);
    if (!day || !DATA_TYPES.has(dataType)) continue;
    rows.push({
      day: new Date(day).toISOString(),
      attribution: toStr(record?.["attribution"]),
      dataType: dataType as QueryDailyTrendRow["dataType"],
      billedGiB: toNumber(record?.["billedBytes"]) / 1073741824,
      costUsd: toNumber(record?.["costUsd"]),
      queries: toNumber(record?.["queries"]),
    });
  }
  return rows;
}
