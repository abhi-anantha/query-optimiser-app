// R3 (U15, plan §2.1) — Ingest & Process and Retain per UTC day, bucket and data type, priced
// per data type. Shared by overviewTrendByBucket (daily rows) and overviewBucketCost (per
// bucket). Starts from the validated trend_by_type_bucket and
// retain_daily_by_type_bucket DQL, re-validated live for R3.
//
// - Logs / Events (and any "Other") ingest: billed_bytes per billing event, event-timestamp
//   window, priced at the type's ingest rate (per GiB).
// - Traces / Metrics ingest: the billable quantities from api/lib/traceMetricIngest.ts
//   (Traces per GiB, Metrics per DATA POINT), usage-slot window.
// - Retain (R3b, user decision 2026-10-27): per day per bucket and Retain event type (tier), the
//   sum of the day's in-window hourly snapshots / 24 (the GiB-day DPS bills; never a raw sum, no
//   longer the latest snapshot; see api/lib/retainDaily.ts) and the RWIQ branch (RWIQ → the Logs
//   RWIQ rate); otherwise the type's standard retain rate. A bucket-day split between RWIQ and
//   standard Retain gives two Retain rows (one per tier, each at its own rate); every consumer
//   sums rows. Traces retain billed_bytes is already net of the 10 included days (R0-b, F16
//   resolved), so the sum is net too and no adjustment is applied.

import { runDqlWithRetry, isResultTruncated, toNumber, toStr, type TimeRange } from "./dql";
import { fetchTraceMetricRecords, type TraceMetricRecords } from "./traceMetricIngest";
import { aggregateTraceMetricIngest, UNKNOWN_BUCKET, utcDayOf, type TraceMetricIngest } from "./ingestBillable";
import {
  DATA_TYPE_FIELD_DQL,
  dataTypeOfLabel,
  ingestRateFor,
  retainRateFor,
  type DataTypeLabel,
  type TypeRates,
} from "./typeRates";
import { RETAIN_DEDUP_DQL, RETAIN_BYTE_DAYS_DQL, RETAIN_IS_RWIQ_DQL } from "./retainDaily";

const GIB = 1073741824;

export type CostType = "Ingest & Process" | "Retain";
export type QuantityUnit = "GiB" | "GiB-day" | "data points";

export interface TrendByBucketRow {
  /** UTC day start, ISO 8601. */
  day: string;
  bucketName: string;
  /** Price type from the billing event.type (business events are "Events"). */
  dataType: DataTypeLabel;
  costType: CostType;
  /** Billable quantity: GiB (ingest), GiB-day (retain), data points (Metrics ingest). */
  quantity: number;
  unit: QuantityUnit;
  /** Ingested but included in Full-Stack Monitoring (Traces GiB / Metrics data points); 0 otherwise. */
  includedQuantity: number;
  estimatedCostUsd: number;
  /** Retain rows: this row's volume is on the Retain with Included Queries tier. A bucket-day
   * split between tiers has one Retain row per tier, so (day, bucket, data type) is not unique. */
  isRWIQ: boolean;
}

/** Logs / Events / Other ingest (billed_bytes), per UTC day, bucket and type. Traces and
 * Metrics ingest are excluded here (they carry no billed_bytes; see traceMetricIngest.ts). */
export const BILLED_INGEST_DAILY_QUERY = `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Ingest*")
| filter not(matchesValue(event.type, "Trace*") or matchesValue(event.type, "Metric*"))
| dedup event.id
| ${DATA_TYPE_FIELD_DQL}
| fieldsAdd bucketName = coalesce(usage.bucket, usage.event_bucket, "${UNKNOWN_BUCKET}")
| summarize {billedBytes = sum(toDouble(billed_bytes)), events = count()}, by:{day = bin(timestamp, 24h), bucketName, dataType}
| sort day asc, bucketName asc`;

/** Retain GiB-day per UTC day, bucket, type and Retain event type (tier): in-window hourly
 * snapshots summed / 24 (R3b). dataType follows from event.type, so it adds no rows. */
export const RETAIN_DAILY_QUERY = `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Retain*")
| ${RETAIN_DEDUP_DQL}
| fieldsAdd day = bin(timestamp, 24h)
| ${DATA_TYPE_FIELD_DQL}
| summarize {${RETAIN_BYTE_DAYS_DQL}}, by:{day, usage.bucket, dataType, event.type}
| fieldsAdd gibDays = billedByteDays / 1073741824.0, ${RETAIN_IS_RWIQ_DQL}
| fields day, usage.bucket, dataType, gibDays, isRWIQ
| sort day asc`;

const MAX_RESULT_RECORDS = 100_000;

function labelOf(value: string): DataTypeLabel {
  return value === "Logs" || value === "Events" || value === "Traces" || value === "Metrics" ? value : "Other";
}

export interface TypeBucketDaily {
  rows: TrendByBucketRow[];
  traceMetric: TraceMetricIngest;
}

/** Pure: builds the priced rows from the three query outputs (unit-tested). */
export function buildTypeBucketRows(
  billedIngestRecords: Record<string, unknown>[],
  retainRecords: Record<string, unknown>[],
  traceMetric: TraceMetricIngest,
  rates: TypeRates
): TrendByBucketRow[] {
  const rows: TrendByBucketRow[] = [];
  for (const r of billedIngestRecords) {
    const dataType = labelOf(toStr(r["dataType"]));
    const quantity = toNumber(r["billedBytes"]) / GIB;
    rows.push({
      day: utcDayOf(toStr(r["day"])),
      bucketName: toStr(r["bucketName"]) || UNKNOWN_BUCKET,
      dataType,
      costType: "Ingest & Process",
      quantity,
      unit: "GiB",
      includedQuantity: 0,
      estimatedCostUsd: quantity * ingestRateFor(rates, dataTypeOfLabel(dataType)),
      isRWIQ: false,
    });
  }
  for (const r of traceMetric.byDayBucket) {
    const type = r.dataType === "Traces" ? "traces" : "metrics";
    rows.push({
      day: r.day,
      bucketName: r.bucketName,
      dataType: r.dataType,
      costType: "Ingest & Process",
      quantity: r.billableQuantity,
      unit: r.unit,
      includedQuantity: r.includedQuantity,
      estimatedCostUsd: r.billableQuantity * ingestRateFor(rates, type),
      isRWIQ: false,
    });
  }
  for (const r of retainRecords) {
    const dataType = labelOf(toStr(r["dataType"]));
    const isRWIQ = r["isRWIQ"] === true || r["isRWIQ"] === "true";
    const quantity = toNumber(r["gibDays"]);
    rows.push({
      day: utcDayOf(toStr(r["day"])),
      bucketName: toStr(r["usage.bucket"]) || UNKNOWN_BUCKET,
      dataType,
      costType: "Retain",
      quantity,
      unit: "GiB-day",
      includedQuantity: 0,
      estimatedCostUsd: quantity * retainRateFor(rates, dataTypeOfLabel(dataType), isRWIQ),
      isRWIQ,
    });
  }
  return rows
    .filter((row) => row.day)
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        a.costType.localeCompare(b.costType) ||
        a.bucketName.localeCompare(b.bucketName) ||
        a.dataType.localeCompare(b.dataType)
    );
}

/** The raw query outputs behind the rows; none of them depends on the rate card or the app
 * settings (rates and the O6 setting are applied in buildTypeBucketDaily). */
export interface TypeBucketRecords {
  billedIngestRecords: Record<string, unknown>[];
  retainRecords: Record<string, unknown>[];
  traceMetric: TraceMetricRecords;
}

/** Runs the three sources in parallel. Rejects on any failed or truncated result. R3 speed
 * check: callers start this together with the rate card and app settings reads. */
export async function fetchTypeBucketRecords(range: TimeRange): Promise<TypeBucketRecords> {
  const [ingestResult, retainResult, traceMetric] = await Promise.all([
    runDqlWithRetry(BILLED_INGEST_DAILY_QUERY, range, { maxResultRecords: MAX_RESULT_RECORDS }),
    runDqlWithRetry(RETAIN_DAILY_QUERY, range, { maxResultRecords: MAX_RESULT_RECORDS }),
    fetchTraceMetricRecords(range),
  ]);
  if (isResultTruncated(ingestResult) || isResultTruncated(retainResult)) {
    throw new Error("Ingest/Retain by bucket result was truncated by Grail");
  }
  return { billedIngestRecords: ingestResult.records, retainRecords: retainResult.records, traceMetric };
}

/** Pure: prices the fetched records (rates and the O6 setting applied here). */
export function buildTypeBucketDaily(
  records: TypeBucketRecords,
  rates: TypeRates,
  options: { extendedTraceIngest: boolean }
): TypeBucketDaily {
  const traceMetric = aggregateTraceMetricIngest(records.traceMetric.slots, records.traceMetric.dayBuckets, options);
  const rows = buildTypeBucketRows(records.billedIngestRecords, records.retainRecords, traceMetric, rates);
  return { rows, traceMetric };
}
