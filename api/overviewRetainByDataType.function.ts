import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { retainRateDql, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { RETAIN_DEDUP_DQL, RETAIN_BYTE_DAYS_DQL, RETAIN_IS_RWIQ_DQL } from "./lib/retainDaily";

// Verbatim port of Master Notebook section "Overview — Retain cost, by data type,
// WITH RWIQ rate branch AND Metrics classification". Highest-risk function in this
// app — do not simplify. Retain events are hourly snapshots of total stored volume,
// not per-period deltas, so cost MUST use one GiB-day per day per bucket, never a raw
// sum() (confirmed ~23x inflation if violated). R3b (user decision 2026-10-27): that
// GiB-day is the sum of the day's in-window hourly snapshots / 24 (what DPS bills),
// replacing the latest snapshot (takeFirst); see api/lib/retainDaily.ts. The rate MUST branch on
// "Retain with Included Queries" (confirmed ~28.6x understatement if omitted), and the
// dataType classification MUST include a Metric* branch (a prior draft was missing it,
// silently mis-bucketing real Metrics-Retain cost as "Other").
//
// Phase 8c: the two rate LITERALS are now interpolated from the live, editable rate
// card — the RWIQ branch structure itself (the safety-critical part) is untouched.
//
// R3: the standard (non-RWIQ) rate is the row's data type's Retain rate (Logs, Events,
// Traces, Metrics; "Other" keeps the Logs rate). The RWIQ branch is applied first, unchanged.
// Traces retain billed_bytes is already net of the 10 included days (R0-b).
//
// Retain tiers (2026-11-30): grouped per Retain event type, so a bucket-day split between RWIQ
// and standard Retain prices each tier at its own rate (no sampled tier). The tier rows are
// then folded back into one row per bucket-day (sums), so `dayCount` stays bucket-days.
export function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Retain*")
| ${RETAIN_DEDUP_DQL}
| fieldsAdd day = bin(timestamp, 1d)
| fieldsAdd dataType = if(matchesValue(event.type, "Log*"), "Logs",
    else: if(matchesValue(event.type, "Trace*"), "Traces",
    else: if(matchesValue(event.type, "Event*"), "Events",
    else: if(matchesValue(event.type, "Metric*"), "Metrics", else: "Other"))))
| summarize ${RETAIN_BYTE_DAYS_DQL},
    by:{day, usage.bucket, dataType, event.type}
| fieldsAdd billedGiB = billedByteDays / 1073741824.0
| fieldsAdd ${RETAIN_IS_RWIQ_DQL}
| fieldsAdd ratePerGiBDay = ${retainRateDql(rates, "event.type", "isRWIQ")}
| fieldsAdd estimatedCostUsd = billedGiB * ratePerGiBDay
| summarize billedGiB = sum(billedGiB), estimatedCostUsd = sum(estimatedCostUsd),
    by:{day, usage.bucket, dataType}
| summarize totalBilledGiB = sum(billedGiB), estimatedCostUsd = sum(estimatedCostUsd), dayCount = count(),
    by:{dataType}
| sort estimatedCostUsd desc`;
}

export interface RetainByDataTypeRow {
  dataType: string;
  totalBilledGiB: number;
  estimatedCostUsd: number;
  dayCount: number;
}

export default async function (payload: unknown = undefined): Promise<RetainByDataTypeRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(
    buildQuery(typeRatesOf(rateCard)),
    resolveTimeRange(payload)
  );
  return result.records.map((record) => ({
    dataType: toStr(record?.["dataType"]),
    totalBilledGiB: toNumber(record?.["totalBilledGiB"]),
    estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
    dayCount: toNumber(record?.["dayCount"]),
  }));
}
