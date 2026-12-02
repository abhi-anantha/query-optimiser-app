import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { ingestRateByEventTypeDql, typeRatesOf, type TypeRates } from "./lib/typeRates";

// Phase 9, Step 6: structural clone of the Retain Daily Trend function's real,
// already-validated makeTimeseries pattern (per the phase's own instruction: "do not
// design this from scratch") — with the one real, deliberate difference the Technical
// Gotchas already document: Ingest billing events are independent per-period DELTAS,
// not snapshots of total stored volume (see the Ingest-vs-Query cost function's own
// comment) — so this SUMS billed_bytes per hour bin, where the Retain original
// takes the max/latest snapshot value. The inner per-event.id dedup step is kept
// unchanged (a hygiene guard against a single logical event producing duplicate raw
// rows, not a snapshot-vs-delta concern) — multiple genuinely distinct event.ids within
// the same hour bin are correctly summed. Because Ingest is delta-based (not a
// snapshot), summing multiple same-day hourly rows on the frontend is CORRECT — unlike
// the real bug found and fixed in the Retain trend's own frontend aggregation, this
// chart does not need a max-based day reduction.
//
// Real bug fix, found via a real user report: this cell's own event.type filter was
// the single Logs-specific literal ("Log Management & Analytics - Ingest & Process"),
// silently excluding every other real Ingest event type this tenant has
// ("Events - Ingest & Process", "Traces - Ingest & Process", "Metrics - Ingest & Process").
// Broadened to `matchesValue(event.type, "*Ingest*")`, matching the same broad-match
// pattern every other real cost query in this app already uses.
//
// R3 (F15) — correction of the comment that stood here: it said the Metrics, Traces and
// Events ingest events "all carry real billed bytes". Only Events do. Over 30 days (live
// DQL, test tenant), no Metrics or Traces ingest event had billed_bytes (every Events one
// did): Metrics carry `data_points`, Traces `ingested_bytes`, and
// their billable share depends on the Full-Stack allowance. So this function (billed_bytes
// only) shows Logs + Events ingest; Traces and Metrics ingest are $0 here. Their billable
// figures are in overviewTrendByBucket (api/lib/traceMetricIngest.ts), which replaces this
// function in R5.
//
// R3: each event is priced at its own data type's ingest rate (api/lib/typeRates.ts).
function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT" and matchesValue(event.type, "*Ingest*")
| fieldsAdd costUsd = toDouble(billed_bytes) / 1073741824.0 * ${ingestRateByEventTypeDql(rates)}
| summarize {usage.bucket = takeLast(coalesce(usage.bucket, usage.event_bucket)), billed_bytes = takeLast(billed_bytes), costUsd = takeLast(costUsd)}, by:{billing_period = bin(timestamp, 1h), event.id}
| fields billing_period, billed_bytes, costUsd, usage.bucket
| makeTimeseries {sum(billed_bytes), sum(costUsd)}, by:{usage.bucket}, time: billing_period`;
}

export interface IngestDailyTrendRow {
  day: string;
  bucketName: string;
  ingestedGiB: number;
  estimatedCostUsd: number;
}

// Flattening logic is a verbatim clone of overviewRetainDailyTrend.function.ts's own
// real, already-validated makeTimeseries-to-flat-rows conversion (one record per
// usage.bucket, timeframe.start + i * interval per datapoint) — only the aggregator's
// real output field key changes, from "max(billed_bytes)" to "sum(billed_bytes)".
export default async function (
  payload: unknown = undefined
): Promise<IngestDailyTrendRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const timeRange = resolveTimeRange(payload);
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), timeRange);
  const rows: IngestDailyTrendRow[] = [];
  for (const record of result.records) {
    const bucketName = toStr(record?.["usage.bucket"]);
    const timeframe = record?.["timeframe"] as { start?: Date | string | number } | undefined;
    const startMs = timeframe?.start ? new Date(timeframe.start).getTime() : NaN;
    const intervalMs = toNumber(record?.["interval"]) / 1_000_000; // nanoseconds -> ms
    const values = record?.["sum(billed_bytes)"];
    const costs = record?.["sum(costUsd)"];
    if (Number.isNaN(startMs) || !intervalMs || !Array.isArray(values)) continue;
    values.forEach((bytes, i) => {
      if (bytes == null) return;
      const ingestedGiB = toNumber(bytes) / 1073741824;
      rows.push({
        day: new Date(startMs + i * intervalMs).toISOString(),
        bucketName,
        ingestedGiB,
        estimatedCostUsd: Array.isArray(costs) ? toNumber(costs[i]) : 0,
      });
    });
  }
  return rows;
}
