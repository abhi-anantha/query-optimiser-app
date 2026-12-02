import type { QueryDailyTrendRow, TrendByBucketResponse, TrendByBucketRow } from "../types/overview";
import { queryTrendRows } from "./overviewModel";
import type { SliceStore } from "./sliceStore";
import { DAY_MS, type Slice } from "./windowSlices";
import { loadWindowed, type WindowedProgress } from "./windowedLoad";

/** Midday split points change the allocation of a day's included usage across buckets. */
export function splitTrendDays(slice: Slice): [Slice, Slice] | null {
  const start = Date.parse(slice.from);
  const end = Date.parse(slice.to);
  const midpoint = (start + end) / 2;
  const midnight = Math.max(Math.floor(start / DAY_MS) + 1, Math.min(Math.ceil(end / DAY_MS) - 1, Math.round(midpoint / DAY_MS))) * DAY_MS;
  if (midnight <= start || midnight >= end) return null;
  const mark = new Date(midnight).toISOString();
  return [{ from: slice.from, to: mark }, { from: mark, to: slice.to }];
}

export function loadTrendBaseline(
  window: Slice,
  fetchBucket: (slice: Slice, lost: AbortSignal) => Promise<TrendByBucketResponse>,
  fetchQuery: (slice: Slice, lost: AbortSignal) => Promise<QueryDailyTrendRow[]>,
  store: SliceStore, signal: AbortSignal, isSplittable: (error: unknown) => boolean, onProgress: (progress: WindowedProgress) => void
): Promise<TrendByBucketRow[]> {
  return loadWindowed<TrendByBucketRow[]>({
    fn: "overviewComparisonTrend", window, sliceMs: 7 * DAY_MS, minSliceMs: DAY_MS, split: splitTrendDays,
    // Only the outer, session-scoped cache keeps this result. Pricing and trace allowances can change.
    store, userId: null, rateCardSalt: "", signal, isSplittable, onProgress,
    fetchSlice: async (slice, lost) => {
      const [bucket, query] = await Promise.all([fetchBucket(slice, lost), fetchQuery(slice, lost)]);
      if (!Array.isArray(bucket?.rows) || !Array.isArray(query)) throw new Error("Unable to load the comparison period.");
      return [...bucket.rows, ...queryTrendRows(query)];
    },
    merge: (pieces) => pieces.flat(),
  });
}
