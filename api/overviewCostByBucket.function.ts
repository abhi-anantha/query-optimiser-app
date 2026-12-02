import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { ingestRateByEventTypeDql, queryRateByEventTypeDql, retainRateDql, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { RETAIN_DEDUP_DQL, RETAIN_BYTE_DAYS_DQL, RETAIN_IS_RWIQ_DQL } from "./lib/retainDaily";

// Verbatim port of Master Notebook section "Overview — Ingest/Query/Retain, by BUCKET,
// with retention days". Same RWIQ rate branch and daily-snapshot Retain method as
// overviewRetainByDataType.function.ts, plus a lookup against dt.system.buckets (a
// small config table — safe to lookup unbounded, not a billing-event stream, so its
// own fetch is intentionally NOT time-scoped). Timeframe applied via runDql's
// defaultTimeframeStart/End (Bug #2 fix) — applies to both billing-event fetches below.
// Bug #3 fix (Step 5, Phase 8): limited to top 10 by estimatedCostUsd (was limit 100) —
// that cap existed specifically so the single combined "Cost by Bucket (Top 10)" table
// stayed readable. Phase 9 Step 4 removes that table entirely, replacing it with 3
// cost-type-filtered sliding panels (Steps 1-3) that each need the COMPLETE per-bucket
// breakdown for their cost type — a real arithmetic cross-check (Step 1-3's own
// requirement: sum of a panel's rows == the matching summary tile's total) cannot pass
// against a globally-capped top-10-across-all-cost-types slice, since a genuine bucket
// ranked 11th overall could still be a real top bucket for one specific cost type.
// Raised to `limit 100` — generous headroom over real bucket cardinality (this
// project's own live data has shown well under 20 real buckets across all cost types
// combined; unbounded was considered and rejected only because `bucketName × costType`
// is still, in principle, an event-derived grouping, not `dt.system.buckets`' own
// small, inherently-bounded config-table cardinality).
//
// Phase 8c: rates are no longer hardcoded literals — interpolated from the live,
// editable rate card (resolveRateCard()) so a saved override genuinely changes this
// real cost figure, not just the Rate Card Validation tab's own display.
//
// R3: every event is priced at its own data type's rate (api/lib/typeRates.ts): Query and
// Ingest by event.type, Retain by the row's Retain event type with the RWIQ branch first
// (unchanged). Ingest here is billed_bytes only, so Traces / Metrics ingest stay $0 in this
// legacy function (F15); overviewBucketCost carries their billable figures and replaces this
// function in R5.
//
// R3b (user decision 2026-10-27): a bucket-day's Retain GiB-day is the sum of its in-window
// hourly snapshots / 24 (api/lib/retainDaily.ts), no longer the latest snapshot.
//
// Retain tiers (2026-11-30): grouped per Retain event type, so a bucket-day split between RWIQ
// and standard Retain prices each tier at its own rate (no sampled tier). The tier rows are
// then folded back into one row per bucket-day (sums), so `count` stays bucket-days.
export function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Ingest*") or matchesValue(event.type, "*Query*")
| dedup event.id
| fieldsAdd costType = if(matchesValue(event.type, "*Query*"), "Query", else: "Ingest & Process")
| fieldsAdd ratePerGiB = if(costType == "Query", ${queryRateByEventTypeDql(rates)},
    else: ${ingestRateByEventTypeDql(rates)})
| fieldsAdd billedGiB = toDouble(billed_bytes) / 1073741824.0
| fieldsAdd estimatedCostUsd = billedGiB * ratePerGiB
| summarize totalBilledGiB = sum(billedGiB), estimatedCostUsd = sum(estimatedCostUsd), count = count(),
    by:{bucketName = usage.bucket, costType}
| append [
    fetch dt.system.events
    | filter event.kind == "BILLING_USAGE_EVENT"
    | filter matchesValue(event.type, "*Retain*")
    | ${RETAIN_DEDUP_DQL}
    | fieldsAdd day = bin(timestamp, 1d)
    | summarize ${RETAIN_BYTE_DAYS_DQL},
        by:{day, usage.bucket, event.type}
    | fieldsAdd billedGiB = billedByteDays / 1073741824.0
    | fieldsAdd ${RETAIN_IS_RWIQ_DQL}
    | fieldsAdd ratePerGiBDay = ${retainRateDql(rates, "event.type", "isRWIQ")}
    | fieldsAdd estimatedCostUsd = billedGiB * ratePerGiBDay
    | summarize billedGiB = sum(billedGiB), estimatedCostUsd = sum(estimatedCostUsd),
        by:{day, usage.bucket}
    | summarize totalBilledGiB = sum(billedGiB), estimatedCostUsd = sum(estimatedCostUsd), count = count(),
        by:{bucketName = usage.bucket}
    | fieldsAdd costType = "Retain"
  ]
| lookup [
    fetch dt.system.buckets
    | fields name, dt.system.table, retention_days
  ], sourceField: bucketName, lookupField: name
| sort estimatedCostUsd desc
| limit 100`;
}

export interface CostByBucketRow {
  bucketName: string;
  costType: string;
  totalBilledGiB: number;
  estimatedCostUsd: number;
  count: number;
  tableType: string | null;
  retentionDays: number | null;
}

export default async function (payload: unknown = undefined): Promise<CostByBucketRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), resolveTimeRange(payload));
  return result.records.map((record) => ({
    bucketName: toStr(record?.["bucketName"]),
    costType: toStr(record?.["costType"]),
    totalBilledGiB: toNumber(record?.["totalBilledGiB"]),
    estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
    count: toNumber(record?.["count"]),
    // The `lookup` command prefixes joined fields with the "lookup." alias by default
    // (confirmed empirically — the field is NOT bare `dt.system.table`/`retention_days`).
    tableType: (record?.["lookup.dt.system.table"] as string | undefined) ?? null,
    retentionDays:
      record?.["lookup.retention_days"] != null
        ? toNumber(record["lookup.retention_days"])
        : null,
  }));
}
