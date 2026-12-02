import React, { useMemo } from "react";
import { Paragraph } from "@dynatrace/strato-components/typography";
import { getTimezone } from "@dynatrace-sdk/user-preferences";
import { StackedVerticalBarList } from "./StackedVerticalBarList";
import { formatUsd, localDateKey } from "../../lib/format";
import type { IngestDailyTrendRow } from "../../types/overview";

export interface IngestTrendChartProps {
  rows: IngestDailyTrendRow[];
  loading: boolean;
}

const OTHER_LABEL = "Other";
const MAX_NAMED_BUCKETS = 4;

// Phase 9, Step 6: direct structural clone of RetainTrendChart.tsx (per the phase's own
// "do not design this from scratch" instruction) — same real-account-timezone
// calendar-date grouping (localDateKey, Phase 9b fix), same top-4-buckets + "Other"
// segmentation, same fixed global segment order/color, same partial-last-day dimming,
// same StackedVerticalBarList rendering. Unlike RetainTrendChart's own real fix (a
// same-day SUM bug for a snapshot metric), Ingest events are independent per-period
// DELTAS (see api/overviewIngestDailyTrend.function.ts) — summing multiple same-day
// hourly rows here is the CORRECT aggregation, not a bug; deliberately kept as SUM.
export function IngestTrendChart({ rows, loading }: IngestTrendChartProps) {
  const { data, segmentOrder } = useMemo(() => {
    // Phase 9b, Bug fix: real calendar date resolved in the account's real timezone
    // (getTimezone()), not a raw UTC slice — see RetainTrendChart.tsx (this chart's own
    // clone template) for the full real investigation/proof.
    const timeZone = getTimezone();
    const totalCostByBucket = new Map<string, number>();
    const byDayBucket = new Map<string, Map<string, number>>();

    for (const row of rows) {
      const dateKey = localDateKey(row.day, timeZone);
      totalCostByBucket.set(
        row.bucketName,
        (totalCostByBucket.get(row.bucketName) ?? 0) + row.estimatedCostUsd
      );
      const dayMap = byDayBucket.get(dateKey) ?? new Map<string, number>();
      dayMap.set(row.bucketName, (dayMap.get(row.bucketName) ?? 0) + row.estimatedCostUsd);
      byDayBucket.set(dateKey, dayMap);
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
