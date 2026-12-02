import { resolveTimeRange, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { resolveAppSettings } from "./appSettings";
import { typeRatesOf } from "./lib/typeRates";
import { buildTypeBucketDaily, fetchTypeBucketRecords, type TrendByBucketRow } from "./lib/typeBucketCost";

// R3 (U15, plan §2.1) — Ingest & Process and Retain per UTC day, per bucket, per data type,
// priced per data type (api/lib/typeBucketCost.ts). One response holds every type and both
// cost types, so the Overview Trend's Ingest/Retain and Logs/Traces toggles filter in the
// browser with no new request. Metrics ingest rows are in data points (unit "data points").
// Replaces overviewIngestDailyTrend + overviewRetainDailyTrend once R5 shows identical totals;
// those stay in place until then.

export type { TrendByBucketRow };

export interface TrendByBucketResponse {
  rows: TrendByBucketRow[];
  /** O6 setting in effect (Full-Stack adaptive traces billable above the allowance). */
  extendedTraceIngest: boolean;
}

export default async function (payload: unknown = undefined): Promise<TrendByBucketResponse | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const range = resolveTimeRange(payload);
  // R3 speed check: the queries do not depend on the rate card or the settings; run all at once.
  const [records, rateCard, appSettings] = await Promise.all([
    fetchTypeBucketRecords(range),
    resolveRateCard(),
    resolveAppSettings(),
  ]);
  const extendedTraceIngest = appSettings.settings.extendedTraceIngest === true;
  const { rows } = buildTypeBucketDaily(records, typeRatesOf(rateCard), { extendedTraceIngest });
  return { rows, extendedTraceIngest };
}
