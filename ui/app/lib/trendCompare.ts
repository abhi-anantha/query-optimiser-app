// Before/after on the Trend sub-tab: the loaded daily rows split into a first and a second half of the
// window. Pure (no React) and no request: it only re-reads the rows overviewTrendByBucket (or the Query
// series) already returned.
import type { TrendByBucketRow } from "../types/overview";
import type { TrendCostType, TrendDataType } from "./overviewModel";

/** Fewer days than this leave halves too small to compare (e.g. a 24-hour window). */
export const MIN_COMPARE_DAYS = 4;
/** Same partial-last-day rule as trendSeries: a last day under 60% of the other days' average is a partial day. */
const PARTIAL_DAY_RATIO = 0.6;
const DEFAULT_TOP_MOVERS = 8;

export interface HalfMover {
  /** The bucket, or the app for the Query cost type. */
  name: string;
  firstUsd: number;
  secondUsd: number;
  changeUsd: number;
  firstQty: number;
  secondQty: number;
  /** Change in billed volume between the halves, in percent; null when the first half had none. */
  qtyChangePercent: number | null;
}

export interface HalvesComparison {
  /** UTC dates (YYYY-MM-DD) of each half's first and last day. */
  firstFrom: string;
  firstTo: string;
  secondFrom: string;
  secondTo: string;
  firstTotalUsd: number;
  secondTotalUsd: number;
  changeUsd: number;
  /** null when the first half cost nothing. */
  changePercent: number | null;
  /** Unit of the volume columns: "GiB" or "GiB-day". */
  unit: string;
  /** Largest absolute dollar change first. */
  movers: HalfMover[];
  /** The last day was a partial day and is left out of both halves. */
  droppedPartialDay: boolean;
  /** An odd number of days: the middle day is left out so the halves are the same length. */
  droppedMiddleDay: boolean;
}

function percentChange(from: number, to: number): number | null {
  return from > 0 ? ((to - from) / from) * 100 : null;
}

interface HalfSplit {
  /** The whole days used (a dropped partial last day is not in it), oldest first. */
  days: string[];
  half: number;
  firstDays: Set<string>;
  secondDays: Set<string>;
  droppedPartialDay: boolean;
}

/**
 * Cuts the window into two equal halves of whole days. `allRows` fixes the x-axis (every day of the response
 * counts); `selected` is the part of it being compared and decides whether the last day is a partial day. The
 * middle day of an odd count is left out. Returns null with fewer than MIN_COMPARE_DAYS whole days.
 */
function splitIntoHalves(allRows: TrendByBucketRow[], selected: TrendByBucketRow[]): HalfSplit | null {
  const allDays = Array.from(new Set(allRows.map((row) => row.day.slice(0, 10)))).sort();
  const dayCost = new Map<string, number>();
  for (const row of selected) {
    const day = row.day.slice(0, 10);
    dayCost.set(day, (dayCost.get(day) ?? 0) + row.estimatedCostUsd);
  }
  let days = allDays;
  let droppedPartialDay = false;
  if (allDays.length > 1) {
    const last = allDays[allDays.length - 1];
    const others = allDays.slice(0, -1);
    const average = others.reduce((sum, day) => sum + (dayCost.get(day) ?? 0), 0) / others.length;
    if ((dayCost.get(last) ?? 0) < average * PARTIAL_DAY_RATIO) {
      days = others;
      droppedPartialDay = true;
    }
  }
  if (days.length < MIN_COMPARE_DAYS) return null;
  const half = Math.floor(days.length / 2);
  return {
    days,
    half,
    firstDays: new Set(days.slice(0, half)),
    secondDays: new Set(days.slice(days.length - half)),
    droppedPartialDay,
  };
}

/**
 * Change in a cost type's unit cost (cost per GiB or GiB-day over every data type) from the first half to the
 * second half of the window, in percent: positive means it got more expensive per unit. Rows measured in data
 * points (Metrics ingest) are left out, as in the KPI unit cost. null when the window is too short or a half
 * has no billed volume.
 */
export function unitCostChange(rows: TrendByBucketRow[], costType: TrendCostType): number | null {
  const selected = rows.filter((row) => row.costType === costType && row.unit !== "data points");
  if (selected.length === 0) return null;
  const split = splitIntoHalves(rows, selected);
  if (!split) return null;
  const sums = { first: { usd: 0, qty: 0 }, second: { usd: 0, qty: 0 } };
  for (const row of selected) {
    const day = row.day.slice(0, 10);
    const half = split.firstDays.has(day) ? sums.first : split.secondDays.has(day) ? sums.second : null;
    if (!half) continue;
    half.usd += row.estimatedCostUsd;
    half.qty += row.quantity;
  }
  if (sums.first.qty <= 0 || sums.second.qty <= 0) return null;
  return percentChange(sums.first.usd / sums.first.qty, sums.second.usd / sums.second.qty);
}

/**
 * Compares the first half of the window with the second half for one data type and cost type, per bucket.
 * Returns null when there is nothing to compare: no rows for the selection, or fewer than MIN_COMPARE_DAYS
 * whole days.
 */
export function compareHalves(
  rows: TrendByBucketRow[],
  dataType: TrendDataType,
  costType: TrendCostType,
  topN: number = DEFAULT_TOP_MOVERS
): HalvesComparison | null {
  const selected = rows.filter((row) => row.dataType === dataType && row.costType === costType);
  if (selected.length === 0) return null;

  const split = splitIntoHalves(rows, selected);
  if (!split) return null;
  const { days, half, firstDays, secondDays, droppedPartialDay } = split;
  return compareRowGroups(
    selected.filter(row => firstDays.has(row.day.slice(0, 10))),
    selected.filter(row => secondDays.has(row.day.slice(0, 10))),
    { firstFrom: days[0], firstTo: days[half - 1], secondFrom: days[days.length - half], secondTo: days[days.length - 1],
      droppedPartialDay, droppedMiddleDay: days.length % 2 === 1 }, topN
  );
}

/** Both periods can contain the same UTC date (custom ranges can overlap). Keep their rows separate. */
export function compareRowGroups(
  first: TrendByBucketRow[], second: TrendByBucketRow[],
  dates: Pick<HalvesComparison, "firstFrom" | "firstTo" | "secondFrom" | "secondTo" | "droppedPartialDay" | "droppedMiddleDay">,
  topN = DEFAULT_TOP_MOVERS
): HalvesComparison | null {
  if (first.length === 0 && second.length === 0) return null;
  const byName = new Map<string, HalfMover>();
  let firstTotalUsd = 0;
  let secondTotalUsd = 0;
  let unit = "GiB";
  const accumulate = (row: TrendByBucketRow, isFirst: boolean) => {
    unit = row.unit;
    const mover = byName.get(row.bucketName) ?? {
      name: row.bucketName, firstUsd: 0, secondUsd: 0, changeUsd: 0, firstQty: 0, secondQty: 0, qtyChangePercent: null,
    };
    if (isFirst) {
      mover.firstUsd += row.estimatedCostUsd;
      mover.firstQty += row.quantity;
      firstTotalUsd += row.estimatedCostUsd;
    } else {
      mover.secondUsd += row.estimatedCostUsd;
      mover.secondQty += row.quantity;
      secondTotalUsd += row.estimatedCostUsd;
    }
    byName.set(row.bucketName, mover);
  };
  first.forEach(row => accumulate(row, true));
  second.forEach(row => accumulate(row, false));
  const movers = Array.from(byName.values())
    .map((mover) => ({
      ...mover,
      changeUsd: mover.secondUsd - mover.firstUsd,
      qtyChangePercent: percentChange(mover.firstQty, mover.secondQty),
    }))
    .sort((a, b) => Math.abs(b.changeUsd) - Math.abs(a.changeUsd) || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, topN));

  return {
    ...dates,
    firstTotalUsd,
    secondTotalUsd,
    changeUsd: secondTotalUsd - firstTotalUsd,
    changePercent: percentChange(firstTotalUsd, secondTotalUsd),
    unit,
    movers,
  };
}
