import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { retainRateDql, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { RETAIN_DEDUP_DQL, RETAIN_BYTE_DAYS_DQL, RETAIN_IS_RWIQ_DQL } from "./lib/retainDaily";

// Bug #11 fix (Phase 8d): Phase 8b's instruction was to remove the Snapshot Check ONLY
// (an internal-only technical checker) — the actual Phase 8c change also removed Table
// Type, Retention Days, Retain Cost, and billed details, which were never asked to be
// removed (rule #53: "remove X" means remove ONLY X). Restored here to the same real,
// verbatim Retain cost logic as `overviewCostByBucket.function.ts` (daily-snapshot
// method + RWIQ rate branch — the single most safety-critical rule in this app),
// scoped to Retain only (not Query/Ingest, matching this tab's original Phase 8b
// scope), reading the live, editable rate card (Phase 8c). The Snapshot Check itself
// (rawEventCount vs. expected hours) remains correctly removed — that part of Phase 8b
// was correct and is not restored.
//
// R3: the standard rate is the row's data type's Retain rate (its Retain event type); the
// RWIQ branch is applied first, unchanged.
//
// R3b (user decision 2026-10-27): a bucket-day's GiB-day is the sum of its in-window hourly
// snapshots / 24 (api/lib/retainDaily.ts), no longer the latest snapshot.
//
// Retain tiers (2026-11-30): grouped per Retain event type, so a bucket-day split between RWIQ
// and standard Retain prices each tier at its own rate (no sampled tier); the per-bucket
// summarize sums the tiers.
export function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.events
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
| summarize totalBilledGiB = sum(billedGiB), estimatedCostUsd = sum(estimatedCostUsd),
    by:{bucketName = usage.bucket}
| lookup [
    fetch dt.system.buckets
    | fields name, dt.system.table, retention_days
  ], sourceField: bucketName, lookupField: name
| sort estimatedCostUsd desc`;
}

export interface RetainByBucketRow {
  bucketName: string;
  tableType: string | null;
  retentionDays: number | null;
  totalBilledGiB: number;
  estimatedCostUsd: number;
}

export default async function (payload: unknown = undefined): Promise<RetainByBucketRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(
    buildQuery(typeRatesOf(rateCard)),
    resolveTimeRange(payload)
  );
  return result.records.map((record) => ({
    bucketName: toStr(record?.["bucketName"]),
    // The `lookup` command prefixes joined fields with the "lookup." alias by default
    // (confirmed empirically in overviewCostByBucket.function.ts).
    tableType: (record?.["lookup.dt.system.table"] as string | undefined) ?? null,
    retentionDays:
      record?.["lookup.retention_days"] != null
        ? toNumber(record["lookup.retention_days"])
        : null,
    totalBilledGiB: toNumber(record?.["totalBilledGiB"]),
    estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
  }));
}
