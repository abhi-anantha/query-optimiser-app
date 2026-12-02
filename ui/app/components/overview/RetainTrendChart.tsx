import React, { useMemo } from "react";
import { Paragraph } from "@dynatrace/strato-components/typography";
import { getTimezone } from "@dynatrace-sdk/user-preferences";
import { StackedVerticalBarList } from "./StackedVerticalBarList";
import { formatUsd, localDateKey } from "../../lib/format";
import type { RetainDailyTrendRow } from "../../types/overview";

export interface RetainTrendChartProps {
  rows: RetainDailyTrendRow[];
  loading: boolean;
}

const OTHER_LABEL = "Other";
// Real per-bucket breakdown (this tenant): the top few buckets dominate real volume by
// orders of magnitude over the rest (confirmed live — top 3 buckets: 32.3M/28.5M/14.5M
// GiB vs. everything else under 400K GiB). Showing the top 4 buckets by their own real
// total volume across the window, plus a real "Other" aggregate for the remainder,
// keeps the stacked chart legible while still being honest about what's grouped —
// matches the app's own 5-color token palette exactly (4 named + 1 "Other"), no
// arbitrary color repeats or an unreadable 10+-segment stack.
const MAX_NAMED_BUCKETS = 4;

// Real fix, per direct user feedback: the earlier single-total version lost the
// per-bucket trend entirely. Restored via a real stacked bar (StackedVerticalBarList,
// same visual language as the sibling app's real VerticalBarList), with a taller chart
// (260px vs. the single-series 120px default) so individual bucket segments stay
// legible.
export function RetainTrendChart({ rows, loading }: RetainTrendChartProps) {
  const { data, segmentOrder } = useMemo(() => {
    // Real ISO timestamps land at multiple distinct sub-day values per real calendar
    // day (confirmed in the single-total version's own debugging) — grouped on the
    // real calendar date, not the raw timestamp string.
    //
    // Phase 9b, Bug fix: a raw `row.day.slice(0, 10)` grouped by the UTC calendar date,
    // not the REAL account-timezone calendar date TimeframeSelector itself resolves a
    // "day" selection against (confirmed via the installed Strato source — it calls
    // this same getTimezone()). For any non-UTC account timezone, one real local day's
    // hourly points can straddle two UTC dates, splitting into two bars instead of one
    // (confirmed via a real Node-level test: 7 real hourly points across one
    // Australia/Sydney day produced 2 raw-UTC keys vs. 1 real local-date key).
    const timeZone = getTimezone();

    // Real bug fix, found via a real user report + confirmed live: Retain events are
    // hourly SNAPSHOTS, never deltas (the single most safety-critical rule in this
    // app — see api/overviewRetainDailyTrend.function.ts). The backend's own
    // makeTimeseries can legitimately return MORE THAN ONE datapoint per real
    // calendar day per bucket (confirmed live: up to 24 real hourly rows for a
    // single-day timeframe selection, and up to 4 rows per (day, bucket) even at the
    // default 30-day view). The previous version of this component SUMMED every row
    // sharing a date key — for a single-day selection, that inflated cost by a
    // confirmed real ~24x (naive-summed vs. the same-timeframe Total Retain
    // Cost tile's own source). Fixed by taking the MAX
    // per (day, bucket) instead of summing — the correct aggregation for a snapshot
    // metric, and a no-op change for the already-correct 1-row-per-day case.
    const totalCostByBucket = new Map<string, number>();
    const byDayBucket = new Map<string, Map<string, number>>();

    for (const row of rows) {
      const dateKey = localDateKey(row.day, timeZone);
      const dayMap = byDayBucket.get(dateKey) ?? new Map<string, number>();
      dayMap.set(row.bucketName, Math.max(dayMap.get(row.bucketName) ?? 0, row.estimatedCostUsd));
      byDayBucket.set(dateKey, dayMap);
    }
    for (const dayMap of byDayBucket.values()) {
      for (const [bucketName, cost] of dayMap.entries()) {
        totalCostByBucket.set(bucketName, (totalCostByBucket.get(bucketName) ?? 0) + cost);
      }
    }

    const namedBuckets = Array.from(totalCostByBucket.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_NAMED_BUCKETS)
      .map(([bucketName]) => bucketName);
    const namedBucketSet = new Set(namedBuckets);
    const hasOther = Array.from(totalCostByBucket.keys()).some((name) => !namedBucketSet.has(name));
    const order = hasOther ? [...namedBuckets, OTHER_LABEL] : namedBuckets;

    const sortedDays = Array.from(byDayBucket.keys()).sort();
    const dayTotals = sortedDays.map((day) => {
      const dayMap = byDayBucket.get(day)!;
      return Array.from(dayMap.values()).reduce((sum, v) => sum + v, 0);
    });
    const avgOfOtherDays =
      sortedDays.length > 1
        ? dayTotals.slice(0, -1).reduce((sum, v) => sum + v, 0) / (sortedDays.length - 1)
        : dayTotals[0] ?? 0;
    const lastIdx = sortedDays.length - 1;

    const chartData = sortedDays.map((day, idx) => {
      const dayMap = byDayBucket.get(day)!;
      const segments = namedBuckets.map((bucketName) => ({
        label: bucketName,
        value: dayMap.get(bucketName) ?? 0,
      }));
      if (hasOther) {
        const otherValue = Array.from(dayMap.entries())
          .filter(([bucketName]) => !namedBucketSet.has(bucketName))
          .reduce((sum, [, v]) => sum + v, 0);
        segments.push({ label: OTHER_LABEL, value: otherValue });
      }
      return {
        category: day.slice(5),
        segments,
        partial: idx === lastIdx && dayTotals[idx] < avgOfOtherDays * 0.6,
      };
    });

    return { data: chartData, segmentOrder: order };
  }, [rows]);

  if (loading) {
    return <Paragraph>Loading…</Paragraph>;
  }

  if (data.length === 0) {
    return <Paragraph>Daily billing data not available for the current timeframe.</Paragraph>;
  }

  return (
    <StackedVerticalBarList
      data={data}
      segmentOrder={segmentOrder}
      valueFormatter={formatUsd}
      height={260}
    />
  );
}
