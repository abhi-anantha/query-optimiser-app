import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { resolveAppSettings } from "./appSettings";
import { typeRatesOf, type DataTypeLabel } from "./lib/typeRates";
import { buildTypeBucketDaily, fetchTypeBucketRecords, type TrendByBucketRow } from "./lib/typeBucketCost";
import { UNKNOWN_BUCKET } from "./lib/ingestBillable";

// R3 (U15, plan §2.1) — per bucket and data type: retention, Ingest & Process and Retain,
// priced per data type. Same rows as overviewTrendByBucket, summed over the window, plus the
// bucket's table and retention days from dt.system.buckets (a small config table, not
// time-scoped). Replaces overviewCostByBucket, rateCardIngestByBucket and
// rateCardRetainByBucket once R5 shows identical totals; those stay in place until then.
// UNKNOWN_BUCKET = ingest events with no bucket (Logs ingest on the test tenant); kept and labelled.

const BUCKETS_QUERY = `fetch dt.system.buckets
| fields name, dt.system.table, retention_days`;

export interface BucketCostRow {
  bucketName: string;
  /** Price type from the billing event.type (business events are "Events"). */
  dataType: DataTypeLabel;
  /** dt.system.table of the bucket (display data type: logs, spans, events, bizevents, …). */
  tableType: string | null;
  retentionDays: number | null;
  /** True for UNKNOWN_BUCKET (ingest billing events that carry no bucket). */
  isUnknownBucket: boolean;
  /** Billable ingest: GiB, or data points for Metrics. */
  ingestQuantity: number;
  ingestUnit: "GiB" | "data points";
  /** Ingested but included in Full-Stack Monitoring (Traces GiB / Metrics data points). */
  ingestIncludedQuantity: number;
  ingestCostUsd: number;
  /** Sum of the daily snapshots (GiB-days). */
  retainGiBDays: number;
  retainCostUsd: number;
  /** Some of this bucket's Retain volume in the window is on the Retain with Included Queries
   * tier. A bucket split between tiers is true; retainGiBDays / retainCostUsd sum both tiers,
   * each priced at its own rate. */
  isRWIQ: boolean;
  totalCostUsd: number;
}

export interface BucketCostResponse {
  rows: BucketCostRow[];
  extendedTraceIngest: boolean;
}

/** Pure: folds the daily rows into one row per (bucket, data type). A bucket-day split between
 * Retain tiers arrives as one Retain row per tier: the rows are summed, never overwritten. */
export function foldBucketCost(
  daily: TrendByBucketRow[],
  buckets: Map<string, { tableType: string | null; retentionDays: number | null }>
): BucketCostRow[] {
  const byKey = new Map<string, BucketCostRow>();
  for (const r of daily) {
    const key = `${r.bucketName}\u0000${r.dataType}`;
    let row = byKey.get(key);
    if (!row) {
      const meta = buckets.get(r.bucketName);
      row = {
        bucketName: r.bucketName,
        dataType: r.dataType,
        tableType: meta?.tableType ?? null,
        retentionDays: meta?.retentionDays ?? null,
        isUnknownBucket: r.bucketName === UNKNOWN_BUCKET,
        ingestQuantity: 0,
        ingestUnit: r.dataType === "Metrics" ? "data points" : "GiB",
        ingestIncludedQuantity: 0,
        ingestCostUsd: 0,
        retainGiBDays: 0,
        retainCostUsd: 0,
        isRWIQ: false,
        totalCostUsd: 0,
      };
      byKey.set(key, row);
    }
    if (r.costType === "Ingest & Process") {
      row.ingestQuantity += r.quantity;
      row.ingestIncludedQuantity += r.includedQuantity;
      row.ingestCostUsd += r.estimatedCostUsd;
    } else {
      row.retainGiBDays += r.quantity;
      row.retainCostUsd += r.estimatedCostUsd;
      if (r.isRWIQ) row.isRWIQ = true;
    }
    row.totalCostUsd += r.estimatedCostUsd;
  }
  return Array.from(byKey.values()).sort((a, b) => b.totalCostUsd - a.totalCostUsd || a.bucketName.localeCompare(b.bucketName));
}

export default async function (payload: unknown = undefined): Promise<BucketCostResponse | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const range = resolveTimeRange(payload);
  // R3 speed check: the queries do not depend on the rate card or the settings; run all at once.
  const [records, rateCard, appSettings, bucketResult] = await Promise.all([
    fetchTypeBucketRecords(range),
    resolveRateCard(),
    resolveAppSettings(),
    runDqlWithRetry(BUCKETS_QUERY, range),
  ]);
  const extendedTraceIngest = appSettings.settings.extendedTraceIngest === true;
  const { rows: daily } = buildTypeBucketDaily(records, typeRatesOf(rateCard), { extendedTraceIngest });
  const buckets = new Map<string, { tableType: string | null; retentionDays: number | null }>();
  for (const raw of bucketResult.records) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const name = toStr(r["name"]);
    if (!name) continue;
    const table = toStr(r["dt.system.table"]);
    buckets.set(name, {
      tableType: table || null,
      retentionDays: r["retention_days"] != null ? toNumber(r["retention_days"]) : null,
    });
  }
  return { rows: foldBucketCost(daily, buckets), extendedTraceIngest };
}
