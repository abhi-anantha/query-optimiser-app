// R5 — pure helpers for the new Overview (no React). Every figure is a sum of rows the
// R3 functions already returned; nothing here prices anything.
import type { BilledServiceAppBreakdownRow } from "../types/attribution";
import type {
  BucketCostRow,
  IngestQueryByDataTypeRow,
  QueryDailyTrendRow,
  RetainByDataTypeRow,
  TrendByBucketRow,
} from "../types/overview";
import type { StackedVerticalBarListDatum } from "../components/overview/StackedVerticalBarList";

/** KPI split (U18): Logs, Traces, and everything else (Events, Metrics, Other). */
export interface TypeSplit {
  total: number;
  logs: number;
  traces: number;
  eventsOther: number;
}

const EMPTY_SPLIT: TypeSplit = { total: 0, logs: 0, traces: 0, eventsOther: 0 };

function addToSplit(split: TypeSplit, dataType: string, cost: number): TypeSplit {
  return {
    total: split.total + cost,
    logs: split.logs + (dataType === "Logs" ? cost : 0),
    traces: split.traces + (dataType === "Traces" ? cost : 0),
    eventsOther: split.eventsOther + (dataType !== "Logs" && dataType !== "Traces" ? cost : 0),
  };
}

export interface OverviewKpis {
  grail: TypeSplit;
  query: TypeSplit;
  ingest: TypeSplit;
  retain: TypeSplit;
}

/** The four KPI cards, from the ingest-and-query and retain by-data-type functions. Traces
 * and Metrics ingest are in the Ingest & Process total (R3, R0-b confirmed). */
export function overviewKpis(ingestQuery: IngestQueryByDataTypeRow[], retain: RetainByDataTypeRow[]): OverviewKpis {
  let query = EMPTY_SPLIT;
  let ingest = EMPTY_SPLIT;
  let retainSplit = EMPTY_SPLIT;
  for (const row of ingestQuery) {
    if (row.costType === "Query") query = addToSplit(query, row.dataType, row.estimatedCostUsd);
    else if (row.costType === "Ingest & Process") ingest = addToSplit(ingest, row.dataType, row.estimatedCostUsd);
  }
  for (const row of retain) retainSplit = addToSplit(retainSplit, row.dataType, row.estimatedCostUsd);
  const grail: TypeSplit = {
    total: query.total + ingest.total + retainSplit.total,
    logs: query.logs + ingest.logs + retainSplit.logs,
    traces: query.traces + ingest.traces + retainSplit.traces,
    eventsOther: query.eventsOther + ingest.eventsOther + retainSplit.eventsOther,
  };
  return { grail, query, ingest, retain: retainSplit };
}

/** Estimated cost per billed unit of each KPI cost type: Query per GiB scanned, Ingest & Process per GiB
 * ingested, Retain per GiB-day. null when the window has no billed volume. */
export interface KpiUnitCosts {
  query: number | null;
  ingest: number | null;
  retain: number | null;
}

/** Only rows with billed GiB count, in the cost and the volume: Metrics ingest is priced per data point (it
 * has no GiB), so its cost must not be spread over GiB. */
function unitCostOf(rows: { totalBilledGiB: number; estimatedCostUsd: number }[]): number | null {
  let gib = 0;
  let usd = 0;
  for (const row of rows) {
    if (row.totalBilledGiB > 0) {
      gib += row.totalBilledGiB;
      usd += row.estimatedCostUsd;
    }
  }
  return gib > 0 ? usd / gib : null;
}

/** The unit costs under the KPI cards, from the same two functions as overviewKpis (no extra request). */
export function kpiUnitCosts(ingestQuery: IngestQueryByDataTypeRow[], retain: RetainByDataTypeRow[]): KpiUnitCosts {
  return {
    query: unitCostOf(ingestQuery.filter((row) => row.costType === "Query")),
    ingest: unitCostOf(ingestQuery.filter((row) => row.costType === "Ingest & Process")),
    retain: unitCostOf(retain),
  };
}

/** Share in percent of a part in a whole; 0 when the whole is 0. */
export function sharePercent(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0;
}

// ---- Trend ------------------------------------------------------------------------------

export type TrendDataType = "Logs" | "Traces";
export type TrendCostType = "Ingest & Process" | "Retain" | "Query";

const OTHER_LABEL = "Other";
const MAX_NAMED_BUCKETS = 4;

export interface TrendSeries {
  data: StackedVerticalBarListDatum[];
  segmentOrder: string[];
  /** Sum of every bar (equals the KPI figure for this type and cost type). */
  totalUsd: number;
  /** Ingested volume included in Full-Stack Monitoring (Traces ingest only), GiB. */
  includedGiB: number;
}

/**
 * Stacked daily bars per bucket for one data type and cost type: top 4 buckets by window
 * cost + "Other". The R3 rows are one per UTC day (billing days are UTC, Log Licensing advisor spec §5), so
 * the bar key is the UTC date. Every day of the response is a bar, so switching a toggle
 * keeps the same x-axis. Segment labels carry the bucket's window total for the legend.
 */
export function trendSeries(
  rows: TrendByBucketRow[],
  dataType: TrendDataType,
  costType: TrendCostType,
  valueFormatter: (value: number) => string
): TrendSeries {
  const allDays = Array.from(new Set(rows.map((r) => r.day.slice(0, 10)))).sort();
  const selected = rows.filter((r) => r.dataType === dataType && r.costType === costType);
  const byBucket = new Map<string, number>();
  const byDay = new Map<string, Map<string, number>>();
  let includedGiB = 0;
  for (const row of selected) {
    const day = row.day.slice(0, 10);
    byBucket.set(row.bucketName, (byBucket.get(row.bucketName) ?? 0) + row.estimatedCostUsd);
    const dayMap = byDay.get(day) ?? new Map<string, number>();
    dayMap.set(row.bucketName, (dayMap.get(row.bucketName) ?? 0) + row.estimatedCostUsd);
    byDay.set(day, dayMap);
    if (row.unit === "GiB") includedGiB += row.includedQuantity;
  }
  const ranked = Array.from(byBucket.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const named = ranked.slice(0, MAX_NAMED_BUCKETS);
  const namedSet = new Set(named.map(([name]) => name));
  const rest = ranked.slice(MAX_NAMED_BUCKETS);
  const restTotal = rest.reduce((sum, [, v]) => sum + v, 0);
  const labelOf = new Map<string, string>(named.map(([name, total]) => [name, `${name} · ${valueFormatter(total)}`]));
  const otherLabel = `${OTHER_LABEL} (${rest.length}) · ${valueFormatter(restTotal)}`;
  const segmentOrder = [...named.map(([name]) => labelOf.get(name)!), ...(rest.length > 0 ? [otherLabel] : [])];

  const dayTotals = allDays.map((day) =>
    Array.from(byDay.get(day)?.values() ?? []).reduce((sum, v) => sum + v, 0)
  );
  const avgOfOtherDays =
    allDays.length > 1 ? dayTotals.slice(0, -1).reduce((s, v) => s + v, 0) / (allDays.length - 1) : dayTotals[0] ?? 0;
  const lastIdx = allDays.length - 1;
  const data = allDays.map((day, idx) => {
    const dayMap = byDay.get(day) ?? new Map<string, number>();
    const segments = named.map(([name]) => ({ label: labelOf.get(name)!, value: dayMap.get(name) ?? 0 }));
    if (rest.length > 0) {
      const other = Array.from(dayMap.entries())
        .filter(([name]) => !namedSet.has(name))
        .reduce((sum, [, v]) => sum + v, 0);
      segments.push({ label: otherLabel, value: other });
    }
    // Same partial-last-day rule as the classic trend charts.
    return { day, category: day.slice(5), segments, partial: idx === lastIdx && dayTotals[idx] < avgOfOtherDays * 0.6 };
  });
  const totalUsd = dayTotals.reduce((s, v) => s + v, 0);
  return { data, segmentOrder, totalUsd, includedGiB };
}

/** Query cost rows (per day, data type and app) as trend rows, so the Query cost type is drawn by
 * the same trendSeries: the stack is the app (its Top apps label) instead of the bucket. */
export function queryTrendRows(rows: QueryDailyTrendRow[]): TrendByBucketRow[] {
  return rows.map((row) => ({
    day: row.day,
    bucketName: appLabel(row.attribution),
    dataType: row.dataType,
    costType: "Query",
    quantity: row.billedGiB,
    unit: "GiB",
    includedQuantity: 0,
    estimatedCostUsd: row.costUsd,
    isRWIQ: false,
  }));
}

// ---- Top buckets ------------------------------------------------------------------------

export type BucketChip = "All" | "Logs" | "Traces" | "Events";
export const BUCKET_CHIPS: readonly BucketChip[] = ["All", "Logs", "Traces", "Events"];

export interface BucketTableRow extends BucketCostRow {
  id: string;
  /** Share of every bucket's Ingest & Process + Retain, in percent (not of the chip's rows). */
  sharePercent: number;
}

export function bucketTableRows(rows: BucketCostRow[], chip: BucketChip): BucketTableRow[] {
  const grand = rows.reduce((sum, r) => sum + r.totalCostUsd, 0);
  return rows
    .filter((r) => chip === "All" || r.dataType === chip)
    .map((r) => ({ ...r, id: `${r.bucketName}|${r.dataType}`, sharePercent: sharePercent(r.totalCostUsd, grand) }))
    .sort((a, b) => b.totalCostUsd - a.totalCostUsd || a.bucketName.localeCompare(b.bucketName));
}

// ---- Top apps ---------------------------------------------------------------------------

// Display names from the approved mockup (Overview board) for the Attribution labels
// (api/attributionBilledServiceAppBreakdown); any other label is shown as returned.
const APP_LABELS: Record<string, string> = {
  API: "API (external clients)",
  logs: "Logs app",
  "Anomaly Detector": "Davis anomaly detectors",
  Dashboard: "Dashboards",
  Notebook: "Notebooks",
  "classic.log-events": "Classic log events",
  automations: "Workflows (automations)",
  "classic.dashboard-log-tile": "Classic dashboard log tile",
  appshell: "App shell",
  "classic.embedded-logs": "Classic embedded logs",
};

export function appLabel(attribution: string): string {
  return APP_LABELS[attribution] ?? attribution;
}

/** Billed apps by cost, highest first. U21: an app with no billed cost is left out. */
export function billedApps(rows: BilledServiceAppBreakdownRow[]): BilledServiceAppBreakdownRow[] {
  return rows
    .filter((r) => r.estimatedBilledCostUsd > 0)
    .sort((a, b) => b.estimatedBilledCostUsd - a.estimatedBilledCostUsd || a.attribution.localeCompare(b.attribution));
}

/** Attribution labels whose rows open to their costliest documents (asset census). */
export const DOCUMENT_APP_TYPES: Record<string, "Dashboard" | "Notebook"> = {
  Dashboard: "Dashboard",
  Notebook: "Notebook",
};
