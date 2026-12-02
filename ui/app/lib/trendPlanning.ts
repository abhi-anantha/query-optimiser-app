import type { TrendByBucketRow } from "../types/overview";
import type { KpiUnitCosts, TrendCostType, TrendDataType } from "./overviewModel";
import { MIN_COMPARE_DAYS, compareRowGroups } from "./trendCompare";
import { DAY_MS, type Slice } from "./windowSlices";

export type BaselineMode = "halves" | "previous" | "custom";
export type SpendKey = "grail" | keyof KpiUnitCosts;
export type SpendTotals = Record<SpendKey, number>;
const utcDay = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
const iso = (ms: number) => new Date(ms).toISOString();
const keyOf = (ms: number) => iso(ms).slice(0, 10);
const category: Record<TrendCostType, keyof KpiUnitCosts> = { Query: "query", Retain: "retain", "Ingest & Process": "ingest" };

export function previousPeriod(selected: Slice): Slice {
  const end = Date.parse(selected.from);
  return { from: iso(end - (Date.parse(selected.to) - end)), to: selected.from };
}

/** Custom dates include both UTC dates. Partial ranges and future dates do not start a load. */
export function customPeriod(start: string, end: string, nowMs = Date.now()): Slice | null {
  const from = Date.parse(start + "T00:00:00Z");
  const last = Date.parse(end + "T00:00:00Z");
  if (!Number.isFinite(from) || !Number.isFinite(last) || last < from || last >= utcDay(nowMs)) return null;
  if (keyOf(from) !== start || keyOf(last) !== end || last + DAY_MS - from > 400 * DAY_MS) return null;
  return { from: iso(from), to: iso(last + DAY_MS) };
}

export function enoughWholeDays(window: Slice): boolean {
  return utcDay(Date.parse(window.to)) - Math.ceil(Date.parse(window.from) / DAY_MS) * DAY_MS >= MIN_COMPARE_DAYS * DAY_MS;
}

export function enoughBaselineObservations(rows: TrendByBucketRow[], window: Slice): boolean {
  const start = Date.parse(window.from);
  const end = Date.parse(window.to);
  const observed = new Set<number>();
  for (const row of rows) {
    const date = utcDay(Date.parse(row.day));
    if (date >= start && date + DAY_MS <= end) observed.add(date);
    if (observed.size >= MIN_COMPARE_DAYS) return true;
  }
  return false;
}

export function compareExternalWindows(
  baseline: TrendByBucketRow[], current: TrendByBucketRow[], first: Slice, second: Slice,
  dataType: TrendDataType, costType: TrendCostType
) {
  if (!enoughWholeDays(first) || !enoughWholeDays(second) || !enoughBaselineObservations(baseline, first) || !current.length) return null;
  const selected = (row: TrendByBucketRow) => row.dataType === dataType && row.costType === costType;
  return compareRowGroups(baseline.filter(selected), current.filter(selected), {
    firstFrom: first.from.slice(0, 10), firstTo: keyOf(Date.parse(first.to) - 1),
    secondFrom: second.from.slice(0, 10), secondTo: keyOf(Date.parse(second.to) - 1),
    droppedPartialDay: false, droppedMiddleDay: false,
  });
}

export function spendTotals(rows: TrendByBucketRow[]): SpendTotals {
  const totals = { grail: 0, query: 0, ingest: 0, retain: 0 };
  for (const row of rows) {
    totals[category[row.costType]] += row.estimatedCostUsd;
    totals.grail += row.estimatedCostUsd;
  }
  return totals;
}

export function baselineUnitChanges(rows: TrendByBucketRow[], current: KpiUnitCosts): KpiUnitCosts {
  const cost = { query: 0, ingest: 0, retain: 0 };
  const qty = { ...cost };
  for (const row of rows) {
    if (row.unit === "data points" || row.quantity <= 0) continue;
    const key = category[row.costType];
    cost[key] += row.estimatedCostUsd;
    qty[key] += row.quantity;
  }
  const change = (key: keyof KpiUnitCosts) => {
    const prior = cost[key] / qty[key];
    const value = current[key];
    return prior > 0 && value !== null ? ((value - prior) / prior) * 100 : null;
  };
  return { query: change("query"), ingest: change("ingest"), retain: change("retain") };
}
