// R3 — runs the two billing-event queries behind billable Traces / Metrics ingest and applies
// the rule in api/lib/ingestBillable.ts. DQL validated live on a test tenant over 14 days:
// the Traces and Metrics figures matched the DPS usage API.
//
// Window: Traces/Metrics usage is assigned to its 15-minute usage slot
// (bin(coalesce(usage.start, timestamp), 15m)), and the slot must fall inside [from, to).
// Billing events are written after the usage period (metrics lag ~4 h), so the fetch window is
// widened by one day on both sides and the slot filter does the windowing. This is the method
// that reproduced the DPS billed quantities exactly (R0 probe). Logs/Events ingest keep their
// existing event-timestamp window.

import { isResultTruncated, runDqlWithRetry, toNumber, toStr, type TimeRange } from "./dql";
import type { DayBucketRecord, SlotRecord } from "./ingestBillable";

const DAY_MS = 86_400_000;
const SLOT_MS = 15 * 60_000;
const MAX_RESULT_RECORDS_CAP = 100_000;

/** ISO literal re-serialised from the parsed time (never the caller's raw string). */
function isoLiteral(value: string): string {
  return new Date(Date.parse(value)).toISOString();
}

const KNOWN_TRACE_CLASSES = `{"otlp-trace-ingest", "fullstack-fixed-rate", "fullstack-adaptive"}`;

const TRACE_METRIC_EVENTS_DQL = `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"`;

function slotWindowDql(range: TimeRange): string {
  return `| fieldsAdd slot = bin(coalesce(usage.start, timestamp), 15m)
| filter slot >= toTimestamp("${isoLiteral(range.from)}") and slot < toTimestamp("${isoLiteral(range.to)}")`;
}

const IS_TRACE_INGEST = `(matchesValue(event.type, "Trace*") and matchesValue(event.type, "*Ingest*"))`;
const IS_METRIC_INGEST = `(matchesValue(event.type, "Metric*") and matchesValue(event.type, "*Ingest*"))`;

/** Per 15-minute slot, environment-wide: Full-Stack GiB-hours and the trace/metric volumes. */
export function buildSlotQuery(range: TimeRange): string {
  return `${TRACE_METRIC_EVENTS_DQL}
| filter event.type == "Full-Stack Monitoring" or ${IS_TRACE_INGEST} or ${IS_METRIC_INGEST}
| dedup event.id
${slotWindowDql(range)}
| fieldsAdd isTrace = ${IS_TRACE_INGEST}, isMetric = ${IS_METRIC_INGEST}
| summarize {fullStackGiBHours = sum(if(event.type == "Full-Stack Monitoring", toDouble(billed_gibibyte_hours), else: 0.0)),
    otlpBytes = sum(if(isTrace and licensing_type == "otlp-trace-ingest", toDouble(ingested_bytes), else: 0.0)),
    fixedRateBytes = sum(if(isTrace and licensing_type == "fullstack-fixed-rate", toDouble(ingested_bytes), else: 0.0)),
    adaptiveBytes = sum(if(isTrace and licensing_type == "fullstack-adaptive", toDouble(ingested_bytes), else: 0.0)),
    otherTraceBytes = sum(if(isTrace and not in(coalesce(licensing_type, ""), ${KNOWN_TRACE_CLASSES}), toDouble(ingested_bytes), else: 0.0)),
    fullStackDataPoints = sum(if(isMetric and monitoring_source == "fullstack", toDouble(data_points), else: 0.0)),
    otherDataPoints = sum(if(isMetric and coalesce(monitoring_source, "") != "fullstack", toDouble(data_points), else: 0.0))},
    by:{slot}
| sort slot asc`;
}

/** Per UTC day, bucket and type: the trace/metric volumes (for the per-bucket split). */
export function buildDayBucketQuery(range: TimeRange): string {
  return `${TRACE_METRIC_EVENTS_DQL}
| filter ${IS_TRACE_INGEST} or ${IS_METRIC_INGEST}
| dedup event.id
${slotWindowDql(range)}
| fieldsAdd isTrace = ${IS_TRACE_INGEST}
| fieldsAdd bucketName = coalesce(usage.bucket, usage.event_bucket, "UNKNOWN_BUCKET")
| summarize {otlpBytes = sum(if(isTrace and licensing_type == "otlp-trace-ingest", toDouble(ingested_bytes), else: 0.0)),
    fixedRateBytes = sum(if(isTrace and licensing_type == "fullstack-fixed-rate", toDouble(ingested_bytes), else: 0.0)),
    adaptiveBytes = sum(if(isTrace and licensing_type == "fullstack-adaptive", toDouble(ingested_bytes), else: 0.0)),
    otherTraceBytes = sum(if(isTrace and not in(coalesce(licensing_type, ""), ${KNOWN_TRACE_CLASSES}), toDouble(ingested_bytes), else: 0.0)),
    fullStackDataPoints = sum(if(not isTrace and monitoring_source == "fullstack", toDouble(data_points), else: 0.0)),
    otherDataPoints = sum(if(not isTrace and coalesce(monitoring_source, "") != "fullstack", toDouble(data_points), else: 0.0)),
    events = count()},
    by:{day = bin(slot, 24h), bucketName, dataType = if(isTrace, "Traces", else: "Metrics")}
| sort day asc, bucketName asc`;
}

/** The fetch window: [from − 1 day, to + 1 day] (see header). */
export function widenedRange(range: TimeRange): TimeRange {
  return {
    from: new Date(Date.parse(range.from) - DAY_MS).toISOString(),
    to: new Date(Date.parse(range.to) + DAY_MS).toISOString(),
  };
}

function slotRecordLimit(range: TimeRange): number {
  const slots = Math.ceil((Date.parse(range.to) - Date.parse(range.from)) / SLOT_MS);
  return Math.min(MAX_RESULT_RECORDS_CAP, Math.max(1_000, slots + 200));
}

export interface TraceMetricRecords {
  slots: SlotRecord[];
  dayBuckets: DayBucketRecord[];
}

/** The two queries behind billable Traces / Metrics ingest for the window; the caller applies
 * the rule with aggregateTraceMetricIngest (api/lib/ingestBillable.ts). R3 speed check: they
 * depend on neither the rate card nor the app settings, so callers start them while those load.
 * Rejects on a failed or truncated result (a partial figure is never presented as complete). */
export async function fetchTraceMetricRecords(range: TimeRange): Promise<TraceMetricRecords> {
  const fetchRange = widenedRange(range);
  const [slotResult, dayBucketResult] = await Promise.all([
    runDqlWithRetry(buildSlotQuery(range), fetchRange, { maxResultRecords: slotRecordLimit(range) }),
    runDqlWithRetry(buildDayBucketQuery(range), fetchRange, { maxResultRecords: MAX_RESULT_RECORDS_CAP }),
  ]);
  if (isResultTruncated(slotResult) || isResultTruncated(dayBucketResult)) {
    throw new Error("Traces/Metrics ingest result was truncated by Grail");
  }
  const slots: SlotRecord[] = slotResult.records.map((raw) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    return {
      slot: toStr(r["slot"]),
      fullStackGiBHours: toNumber(r["fullStackGiBHours"]),
      otlpBytes: toNumber(r["otlpBytes"]),
      fixedRateBytes: toNumber(r["fixedRateBytes"]),
      adaptiveBytes: toNumber(r["adaptiveBytes"]),
      otherTraceBytes: toNumber(r["otherTraceBytes"]),
      fullStackDataPoints: toNumber(r["fullStackDataPoints"]),
      otherDataPoints: toNumber(r["otherDataPoints"]),
    };
  });
  const dayBuckets: DayBucketRecord[] = dayBucketResult.records.map((raw) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    return {
      day: toStr(r["day"]),
      bucketName: toStr(r["bucketName"]),
      dataType: toStr(r["dataType"]) === "Traces" ? "Traces" : "Metrics",
      otlpBytes: toNumber(r["otlpBytes"]),
      fixedRateBytes: toNumber(r["fixedRateBytes"]),
      adaptiveBytes: toNumber(r["adaptiveBytes"]),
      otherTraceBytes: toNumber(r["otherTraceBytes"]),
      fullStackDataPoints: toNumber(r["fullStackDataPoints"]),
      otherDataPoints: toNumber(r["otherDataPoints"]),
      events: toNumber(r["events"]),
    };
  });
  return { slots, dayBuckets };
}
