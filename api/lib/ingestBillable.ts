// R3 — billable Traces and Metrics ingest (R0-b rules, confirmed against the DPS usage API by
// the R0-a probe, 2026-10-27: our billing-event figures reproduced DPS billed quantities
// exactly for TRACE_INGEST and METRICS_INGEST over 14 days).
// Pure: the DQL runner is api/lib/traceMetricIngest.ts.
//
// Traces and Metrics ingest billing events carry no billed_bytes (F15). Their billable share
// depends on the Full-Stack Monitoring allowance, which is pooled per 15-minute slot:
// - Included trace volume per slot = Full-Stack GiB-hours × 60 × 200 KiB / 1,048,576
//   (200 KiB per GiB of monitored memory per minute).
// - Included Full-Stack metric data points per slot = Full-Stack GiB-hours × 4 × 900
//   (900 data points per GiB of monitored memory per 15 minutes).
//
// Traces (TRACE_INGEST, per GiB, `ingested_bytes`):
// - `otlp-trace-ingest` is always billable.
// - `fullstack-adaptive` uses the included volume first and is included ($0). Only when
//   "Extended trace ingest" is contracted (app setting `extendedTraceIngest`, default false;
//   O6: OFF on the test tenant) is adaptive volume above the included volume billable.
// - `fullstack-fixed-rate` is billable for the part above the included volume left after
//   adaptive (so with adaptive at or above the allowance, all of it).
// - Any other / missing licensing_type is treated as billable (never silently included).
// Metrics (METRICS_INGEST, per data point, `data_points`):
// - `fullstack`-sourced points are included up to the slot's allowance; the excess is billable.
// - every other point ("other", or no monitoring_source) is billable in full. O7: the
//   Infrastructure Monitoring allowance does NOT reduce them (exact DPS match).

export const GIB = 1073741824;
export const TRACE_INCLUDED_KIB_PER_GIB_MEMORY_MINUTE = 200;
export const METRIC_INCLUDED_POINTS_PER_GIB_MEMORY_15_MIN = 900;

/** Volumes of one 15-minute usage slot (whole environment). */
export interface SlotVolumes {
  fullStackGiBHours: number;
  otlpGiB: number;
  fixedRateGiB: number;
  adaptiveGiB: number;
  /** Trace volume with an unknown or missing licensing_type (billable). */
  otherTraceGiB: number;
  fullStackDataPoints: number;
  /** Metric data points not sourced from Full-Stack (billable in full). */
  otherDataPoints: number;
}

export interface SlotBillable {
  includedTraceGiB: number;
  includedDataPoints: number;
  /** Fixed-rate GiB above the included volume left after adaptive. */
  fixedRateBillableGiB: number;
  /** Adaptive GiB above the included volume (billable only with extended trace ingest). */
  adaptiveExcessGiB: number;
  adaptiveBillableGiB: number;
  tracesBillableGiB: number;
  /** Full-Stack trace GiB that is not billed. */
  tracesIncludedGiB: number;
  fullStackExcessDataPoints: number;
  metricsBillableDataPoints: number;
  metricsIncludedDataPoints: number;
}

export interface IngestOptions {
  extendedTraceIngest: boolean;
}

function nonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function includedTraceGiBForSlot(fullStackGiBHours: number): number {
  return (nonNegative(fullStackGiBHours) * 60 * TRACE_INCLUDED_KIB_PER_GIB_MEMORY_MINUTE) / 1048576;
}

export function includedDataPointsForSlot(fullStackGiBHours: number): number {
  return nonNegative(fullStackGiBHours) * 4 * METRIC_INCLUDED_POINTS_PER_GIB_MEMORY_15_MIN;
}

/** The billable rule for one 15-minute slot. */
export function slotBillable(v: SlotVolumes, options: IngestOptions): SlotBillable {
  const otlp = nonNegative(v.otlpGiB);
  const fixed = nonNegative(v.fixedRateGiB);
  const adaptive = nonNegative(v.adaptiveGiB);
  const otherTrace = nonNegative(v.otherTraceGiB);
  const fsPoints = nonNegative(v.fullStackDataPoints);
  const otherPoints = nonNegative(v.otherDataPoints);

  const includedTraceGiB = includedTraceGiBForSlot(v.fullStackGiBHours);
  const remainingAfterAdaptive = Math.max(0, includedTraceGiB - adaptive);
  const fixedRateBillableGiB = Math.max(0, fixed - remainingAfterAdaptive);
  const adaptiveExcessGiB = Math.max(0, adaptive - includedTraceGiB);
  const adaptiveBillableGiB = options.extendedTraceIngest ? adaptiveExcessGiB : 0;
  const tracesBillableGiB = otlp + otherTrace + fixedRateBillableGiB + adaptiveBillableGiB;
  const tracesIncludedGiB = adaptive + fixed - fixedRateBillableGiB - adaptiveBillableGiB;

  const includedDataPoints = includedDataPointsForSlot(v.fullStackGiBHours);
  const fullStackExcessDataPoints = Math.max(0, fsPoints - includedDataPoints);
  const metricsBillableDataPoints = otherPoints + fullStackExcessDataPoints;
  const metricsIncludedDataPoints = fsPoints - fullStackExcessDataPoints;

  return {
    includedTraceGiB,
    includedDataPoints,
    fixedRateBillableGiB,
    adaptiveExcessGiB,
    adaptiveBillableGiB,
    tracesBillableGiB,
    tracesIncludedGiB,
    fullStackExcessDataPoints,
    metricsBillableDataPoints,
    metricsIncludedDataPoints,
  };
}

/** One slot as returned by the slot query (bytes, not GiB). */
export interface SlotRecord {
  slot: string;
  fullStackGiBHours: number;
  otlpBytes: number;
  fixedRateBytes: number;
  adaptiveBytes: number;
  otherTraceBytes: number;
  fullStackDataPoints: number;
  otherDataPoints: number;
}

/** Ingest volumes per UTC day, bucket and type, as returned by the day-bucket query. */
export interface DayBucketRecord {
  day: string;
  bucketName: string;
  dataType: "Traces" | "Metrics";
  otlpBytes: number;
  fixedRateBytes: number;
  adaptiveBytes: number;
  otherTraceBytes: number;
  fullStackDataPoints: number;
  otherDataPoints: number;
  events: number;
}

export interface TraceMetricDayBucketRow {
  /** UTC day start, ISO 8601. */
  day: string;
  bucketName: string;
  dataType: "Traces" | "Metrics";
  /** GiB for Traces, data points for Metrics. */
  unit: "GiB" | "data points";
  billableQuantity: number;
  includedQuantity: number;
  events: number;
}

export interface TraceTotals {
  billableGiB: number;
  includedGiB: number;
  otlpGiB: number;
  fixedRateGiB: number;
  fixedRateBillableGiB: number;
  adaptiveGiB: number;
  adaptiveExcessGiB: number;
  adaptiveBillableGiB: number;
  otherTraceGiB: number;
  includedAllowanceGiB: number;
}

export interface MetricTotals {
  billableDataPoints: number;
  includedDataPoints: number;
  fullStackDataPoints: number;
  fullStackExcessDataPoints: number;
  otherDataPoints: number;
  includedAllowanceDataPoints: number;
}

export interface TraceMetricIngest {
  extendedTraceIngest: boolean;
  traces: TraceTotals;
  metrics: MetricTotals;
  /** Per UTC day: the environment-wide billable figures (sum of the day's slots). */
  daily: {
    day: string;
    tracesBillableGiB: number;
    tracesIncludedGiB: number;
    metricsBillableDataPoints: number;
    metricsIncludedDataPoints: number;
  }[];
  /** Per UTC day, bucket and type; sums equal the totals above. */
  byDayBucket: TraceMetricDayBucketRow[];
}

/** UTC day start (ISO) of a timestamp string; "" when unparseable. */
export function utcDayOf(timestamp: string): string {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

export const UNKNOWN_BUCKET = "UNKNOWN_BUCKET";

interface DayFigures {
  fixedRateBillableGiB: number;
  adaptiveBillableGiB: number;
  fullStackExcessDataPoints: number;
  tracesBillableGiB: number;
  tracesIncludedGiB: number;
  metricsBillableDataPoints: number;
  metricsIncludedDataPoints: number;
}

/**
 * Applies the slot rule to every slot, then splits each day's environment-wide billable
 * Full-Stack share across buckets in proportion to the bucket's share of that class's volume
 * on that day (the allowance is environment-wide, so no bucket "owns" it). OTLP / other trace
 * GiB and non-Full-Stack data points stay on their own bucket. Totals are exact by
 * construction; only the split of the Full-Stack excess across buckets is proportional.
 */
export function aggregateTraceMetricIngest(
  slots: SlotRecord[],
  dayBuckets: DayBucketRecord[],
  options: IngestOptions
): TraceMetricIngest {
  const traces: TraceTotals = {
    billableGiB: 0,
    includedGiB: 0,
    otlpGiB: 0,
    fixedRateGiB: 0,
    fixedRateBillableGiB: 0,
    adaptiveGiB: 0,
    adaptiveExcessGiB: 0,
    adaptiveBillableGiB: 0,
    otherTraceGiB: 0,
    includedAllowanceGiB: 0,
  };
  const metrics: MetricTotals = {
    billableDataPoints: 0,
    includedDataPoints: 0,
    fullStackDataPoints: 0,
    fullStackExcessDataPoints: 0,
    otherDataPoints: 0,
    includedAllowanceDataPoints: 0,
  };
  const byDay = new Map<string, DayFigures>();
  for (const s of slots) {
    const day = utcDayOf(s.slot);
    if (!day) continue;
    const v: SlotVolumes = {
      fullStackGiBHours: s.fullStackGiBHours,
      otlpGiB: s.otlpBytes / GIB,
      fixedRateGiB: s.fixedRateBytes / GIB,
      adaptiveGiB: s.adaptiveBytes / GIB,
      otherTraceGiB: s.otherTraceBytes / GIB,
      fullStackDataPoints: s.fullStackDataPoints,
      otherDataPoints: s.otherDataPoints,
    };
    const b = slotBillable(v, options);
    traces.billableGiB += b.tracesBillableGiB;
    traces.includedGiB += b.tracesIncludedGiB;
    traces.otlpGiB += nonNegative(v.otlpGiB);
    traces.fixedRateGiB += nonNegative(v.fixedRateGiB);
    traces.fixedRateBillableGiB += b.fixedRateBillableGiB;
    traces.adaptiveGiB += nonNegative(v.adaptiveGiB);
    traces.adaptiveExcessGiB += b.adaptiveExcessGiB;
    traces.adaptiveBillableGiB += b.adaptiveBillableGiB;
    traces.otherTraceGiB += nonNegative(v.otherTraceGiB);
    traces.includedAllowanceGiB += b.includedTraceGiB;
    metrics.billableDataPoints += b.metricsBillableDataPoints;
    metrics.includedDataPoints += b.metricsIncludedDataPoints;
    metrics.fullStackDataPoints += nonNegative(v.fullStackDataPoints);
    metrics.fullStackExcessDataPoints += b.fullStackExcessDataPoints;
    metrics.otherDataPoints += nonNegative(v.otherDataPoints);
    metrics.includedAllowanceDataPoints += b.includedDataPoints;

    const d = byDay.get(day) ?? {
      fixedRateBillableGiB: 0,
      adaptiveBillableGiB: 0,
      fullStackExcessDataPoints: 0,
      tracesBillableGiB: 0,
      tracesIncludedGiB: 0,
      metricsBillableDataPoints: 0,
      metricsIncludedDataPoints: 0,
    };
    d.fixedRateBillableGiB += b.fixedRateBillableGiB;
    d.adaptiveBillableGiB += b.adaptiveBillableGiB;
    d.fullStackExcessDataPoints += b.fullStackExcessDataPoints;
    d.tracesBillableGiB += b.tracesBillableGiB;
    d.tracesIncludedGiB += b.tracesIncludedGiB;
    d.metricsBillableDataPoints += b.metricsBillableDataPoints;
    d.metricsIncludedDataPoints += b.metricsIncludedDataPoints;
    byDay.set(day, d);
  }

  // Per-day class volumes across buckets (denominators of the proportional split).
  const dayClassTotals = new Map<string, { fixed: number; adaptive: number; fsPoints: number }>();
  const rowsIn = dayBuckets
    .map((r) => ({ ...r, day: utcDayOf(r.day), bucketName: r.bucketName || UNKNOWN_BUCKET }))
    .filter((r) => r.day);
  for (const r of rowsIn) {
    const t = dayClassTotals.get(r.day) ?? { fixed: 0, adaptive: 0, fsPoints: 0 };
    t.fixed += nonNegative(r.fixedRateBytes) / GIB;
    t.adaptive += nonNegative(r.adaptiveBytes) / GIB;
    t.fsPoints += nonNegative(r.fullStackDataPoints);
    dayClassTotals.set(r.day, t);
  }

  const share = (part: number, whole: number): number => (whole > 0 ? part / whole : 0);
  const byDayBucket: TraceMetricDayBucketRow[] = [];
  const allocated = new Map<string, { traces: number; tracesIncluded: number; metrics: number; metricsIncluded: number }>();
  for (const r of rowsIn) {
    const d = byDay.get(r.day);
    const t = dayClassTotals.get(r.day) ?? { fixed: 0, adaptive: 0, fsPoints: 0 };
    const acc = allocated.get(r.day) ?? { traces: 0, tracesIncluded: 0, metrics: 0, metricsIncluded: 0 };
    if (r.dataType === "Traces") {
      const fixed = nonNegative(r.fixedRateBytes) / GIB;
      const adaptive = nonNegative(r.adaptiveBytes) / GIB;
      const fsBillable =
        (d ? d.fixedRateBillableGiB * share(fixed, t.fixed) + d.adaptiveBillableGiB * share(adaptive, t.adaptive) : 0);
      const billable = nonNegative(r.otlpBytes) / GIB + nonNegative(r.otherTraceBytes) / GIB + fsBillable;
      const included = Math.max(0, fixed + adaptive - fsBillable);
      acc.traces += billable;
      acc.tracesIncluded += included;
      byDayBucket.push({ day: r.day, bucketName: r.bucketName, dataType: "Traces", unit: "GiB", billableQuantity: billable, includedQuantity: included, events: r.events });
    } else {
      const fs = nonNegative(r.fullStackDataPoints);
      const fsBillable = d ? d.fullStackExcessDataPoints * share(fs, t.fsPoints) : 0;
      const billable = nonNegative(r.otherDataPoints) + fsBillable;
      const included = Math.max(0, fs - fsBillable);
      acc.metrics += billable;
      acc.metricsIncluded += included;
      byDayBucket.push({ day: r.day, bucketName: r.bucketName, dataType: "Metrics", unit: "data points", billableQuantity: billable, includedQuantity: included, events: r.events });
    }
    allocated.set(r.day, acc);
  }

  // Any part of a day's environment-wide figure the bucket rows did not account for (only
  // possible if the two queries disagreed, e.g. data written between them) goes to
  // UNKNOWN_BUCKET, so the per-bucket rows always sum to the totals.
  const EPS = 1e-9;
  for (const [day, d] of byDay) {
    const acc = allocated.get(day) ?? { traces: 0, tracesIncluded: 0, metrics: 0, metricsIncluded: 0 };
    const traceGap = d.tracesBillableGiB - acc.traces;
    const traceIncludedGap = d.tracesIncludedGiB - acc.tracesIncluded;
    if (Math.abs(traceGap) > EPS || Math.abs(traceIncludedGap) > EPS) {
      byDayBucket.push({ day, bucketName: UNKNOWN_BUCKET, dataType: "Traces", unit: "GiB", billableQuantity: traceGap, includedQuantity: traceIncludedGap, events: 0 });
    }
    const metricGap = d.metricsBillableDataPoints - acc.metrics;
    const metricIncludedGap = d.metricsIncludedDataPoints - acc.metricsIncluded;
    if (Math.abs(metricGap) > EPS || Math.abs(metricIncludedGap) > EPS) {
      byDayBucket.push({ day, bucketName: UNKNOWN_BUCKET, dataType: "Metrics", unit: "data points", billableQuantity: metricGap, includedQuantity: metricIncludedGap, events: 0 });
    }
  }
  byDayBucket.sort((a, b) => a.day.localeCompare(b.day) || a.bucketName.localeCompare(b.bucketName) || a.dataType.localeCompare(b.dataType));

  const daily = Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, d]) => ({
      day,
      tracesBillableGiB: d.tracesBillableGiB,
      tracesIncludedGiB: d.tracesIncludedGiB,
      metricsBillableDataPoints: d.metricsBillableDataPoints,
      metricsIncludedDataPoints: d.metricsIncludedDataPoints,
    }));

  return { extendedTraceIngest: options.extendedTraceIngest, traces, metrics, daily, byDayBucket };
}
