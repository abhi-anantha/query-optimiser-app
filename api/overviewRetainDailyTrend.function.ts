import { isResultTruncated, resolveTimeRange, runDqlWithRetry, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { typeRatesOf } from "./lib/typeRates";
import {
  buildRetainTrendRows,
  LEGACY_RETAIN_TREND_QUERY,
  type RetainDailyTrendRow,
} from "./lib/retainDaily";

// Bug #2 fix (Phase 4 Bug1 Step 3): replaces the previous manual daily-snapshot query
// with the corrected version, provided directly by the user. Bins hourly and lets
// makeTimeseries build the series from billing_period directly — no manual
// daily-snapshot-then-append. Ported as close to verbatim as the App Function
// execution context allows. Timeframe applied via runDql's defaultTimeframeStart/End,
// not an inline fetch from:/to: (confirmed via a real 400 INVALID_TIMESTAMP that
// neither accepts a relative "now-30d" string — App.tsx always resolves to absolute
// ISO8601 before this is called).
//
// Real bug fix, found via a real user screenshot: this cell's own event.type filter
// was the single Logs-specific literal ("Log Management & Analytics - Retain"),
// silently excluding every other real Retain event type this tenant actually has
// (confirmed live via overviewBillingCensus: "Traces - Retain", "Events - Retain" also
// carry real, nonzero billed bytes) — so the chart's own real total could never match
// the tenant-wide "Total Retain Cost" summary tile, by construction, regardless of
// whether it showed volume or cost. Broadened to `matchesValue(event.type, "*Retain*")`,
// matching the same broad-match pattern every other real cost query in this app
// already uses (e.g. overviewRetainByDataType.function.ts).
//
// R3b (user decision 2026-10-27): "the daily trend shouldn't be an average, it should be a
// sum of all the buckets, equivalent to the overall cost for the duration selected". The
// previous query (makeTimeseries max(billed_bytes) per bucket at the auto interval, 3 h for
// 14 days) returned several stock readings per bucket-day, so its rows never summed to the
// Retain total. It now returns ONE row per UTC day per bucket: the bucket-day's GiB-day (its
// in-window hourly snapshots summed / 24, the quantity DPS bills; api/lib/retainDaily.ts), priced with
// the RWIQ branch first and otherwise the bucket-day's type's Retain rate. So a day's value
// is the sum of its bucket rows, and the window's total is the sum of its days, which equals
// overviewRetainByDataType's total for the same window. The old separate per-bucket tier query
// is no longer needed.
//
// Retain tiers (2026-11-30): the query returns one row per day, bucket and Retain event type,
// each priced at its own tier (no sampled tier), and buildRetainTrendRows folds a bucket-day's
// tier rows into ONE row (sums), so RetainTrendChart (max per bucket-day) still gets one row per
// bucket-day. A split bucket-day is two query rows, so the default 1,000-record cap is raised
// (as in api/lib/typeBucketCost.ts) and a truncated result is an error, never a partial chart.
export type { RetainDailyTrendRow };

const MAX_RESULT_RECORDS = 100_000;

export default async function (
  payload: unknown = undefined
): Promise<RetainDailyTrendRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const timeRange = resolveTimeRange(payload);
  const [rateCard, trendResult] = await Promise.all([
    resolveRateCard(),
    runDqlWithRetry(LEGACY_RETAIN_TREND_QUERY, timeRange, { maxResultRecords: MAX_RESULT_RECORDS }),
  ]);
  if (isResultTruncated(trendResult)) {
    throw new Error("Retain daily trend result was truncated by Grail");
  }
  return buildRetainTrendRows(trendResult.records, typeRatesOf(rateCard));
}
