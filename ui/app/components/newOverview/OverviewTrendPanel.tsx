import React, { useEffect, useMemo, useRef, useState } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Text } from "@dynatrace/strato-components/typography";
import { ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { dailySpikes } from "../../lib/spendMonitoring";
import { StackedVerticalBarList, type StackedVerticalBarListDatum } from "../overview/StackedVerticalBarList";
import { formatGiB, formatUsd } from "../../lib/format";
import { trendSeries, type TrendCostType, type TrendDataType } from "../../lib/overviewModel";
import { TrendBaselineControl, type BaselineControlProps } from "./TrendBaselineControl";
import { compareExternalWindows } from "../../lib/trendPlanning";
import type { Slice } from "../../lib/windowSlices";
import { compareHalves } from "../../lib/trendCompare";
import type { TrendByBucketRow } from "../../types/overview";
import { OverviewTrendCompare } from "./OverviewTrendCompare";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };
// StackedVerticalBarList draws bars of a fixed pixel height plus its legend, value and day
// labels (about 70px); the bars take the rest of the panel, at most the mockup's 300px.
const CHART_CHROME_PX = 76;
const MAX_BAR_PX = 300;
const MIN_BAR_PX = 40;

function useBarHeight(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(MAX_BAR_PX);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const available = Math.floor(entry.contentRect.height) - CHART_CHROME_PX;
      setHeight(Math.max(MIN_BAR_PX, Math.min(MAX_BAR_PX, available)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, height];
}

function trendNote(dataType: TrendDataType, costType: TrendCostType, includedGiB: number): string {
  if (costType === "Query") {
    return `Daily ${dataType} query cost per app: billed GiB × the ${dataType} Query rate, from the same billing events as the Query card. Apps are the Top apps rows. Events and other data types are not charted here, so the bars can add up to less than the Query card.`;
  }
  if (dataType === "Logs" && costType === "Ingest & Process") {
    return "Daily Logs ingest cost per bucket: billed GiB × the Logs Ingest & Process rate. Ingest with no bucket on its billing event is shown as UNKNOWN_BUCKET.";
  }
  if (dataType === "Logs") {
    return "Daily Logs retain cost per bucket: the hourly storage snapshots of the day ÷ 24 (GiB-day) × the Retain rate, the same method DPS bills.";
  }
  if (costType === "Ingest & Process") {
    return `Billable trace ingest only: OTLP, plus Full-Stack volume above the included allowance. ${formatGiB(includedGiB)} of Full-Stack trace volume in this window is included in host monitoring and not billed.`;
  }
  return "Daily Traces retain cost per bucket. Trace buckets kept no longer than the included retention period have no Retain cost.";
}

export interface OverviewTrendPanelProps {
  rows: TrendByBucketRow[];
  baseline: BaselineControlProps & { window: Slice | null; rows?: TrendByBucketRow[]; selectedRows?: TrendByBucketRow[]; loading: boolean; message?: string };
  timeframe: Slice;
  loading: boolean;
  /** Rate currency label (bug #7, as in R4). */
  currencyLabel: string;
  /** Toggle state lives in the Overview page so it survives a sub-tab switch. */
  dataType: TrendDataType;
  onDataTypeChange: (value: TrendDataType) => void;
  costType: TrendCostType;
  onCostTypeChange: (value: TrendCostType) => void;
}

/** R5 Trend (U15): stacked daily bars per bucket for one data type and cost type. One
 * overviewTrendByBucket response holds every type and cost type, so both toggles only
 * filter in the browser (no request per toggle). */
export function OverviewTrendPanel({
  rows, baseline, timeframe,
  loading,
  currencyLabel,
  dataType,
  onDataTypeChange: setDataType,
  costType,
  onCostTypeChange: setCostType,
}: OverviewTrendPanelProps) {
  const series = useMemo(() => trendSeries(rows, dataType, costType, formatUsd), [rows, dataType, costType]);
  const [chartRef, barHeight] = useBarHeight();
  const [view, setView] = useState<"daily" | "compare">("daily");
  const comparison = useMemo(() => {
    if (view !== "compare") return null;
    if (baseline.mode === "halves") return compareHalves(rows, dataType, costType);
    if (!baseline.rows || !baseline.selectedRows || !baseline.window) return null;
    return compareExternalWindows(baseline.rows, baseline.selectedRows, baseline.window, timeframe, dataType, costType);
  }, [view, rows, dataType, costType, timeframe, baseline.mode, baseline.rows, baseline.selectedRows, baseline.window]);
  const chartData = useMemo(() => {
    const spikes = new Map(dailySpikes(rows.filter(row => row.dataType === dataType && row.costType === costType), timeframe.from, timeframe.to)
      .filter(point => point.spike).map(point => [point.day, `Spend spike on ${point.day}. Largest increase: ${point.spike?.driver}. Trailing average: ${formatUsd(point.spike?.baseline ?? 0)}.`]));
    // The chart shows billed days of the selected timeframe only (as in 0.7.x); nothing past
    // the timeframe is estimated or drawn (#27).
    const data: StackedVerticalBarListDatum[] = series.data.map(item => ({ ...item, spikeLabel: item.day ? spikes.get(item.day) : undefined }));
    return data;
  }, [series.data, timeframe, rows, dataType, costType]);

  return (
    <Flex flexDirection="column" gap={12} className="new-overview__panel-body">
      <Flex justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={12}>
        <Flex flexDirection="column" gap={4}>
          <Heading level={4}>
            {view === "compare"
              ? costType === "Query" ? "Change by app" : "Change by bucket"
              : costType === "Query" ? "Daily trend by app" : "Daily trend by bucket"}
          </Heading>
          <Text textStyle="small" style={SUBDUED}>
            {view === "compare"
              ? `${dataType} · ${costType} · ${baseline.mode === "halves" ? "first half vs second half" : "selected period vs baseline"} · ${currencyLabel}`
              : `${dataType} · ${costType} · top 4 ${costType === "Query" ? "apps" : "buckets"} + other · ${currencyLabel} per day`}
          </Text>
        </Flex>
        <Flex gap={8} flexWrap="wrap">
          <ToggleButtonGroup value={view} onChange={(v) => setView(v as "daily" | "compare")} aria-label="View">
            <ToggleButtonGroup.Item value="daily">Daily</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="compare">Compare</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
          <ToggleButtonGroup value={dataType} onChange={(v) => setDataType(v as TrendDataType)} aria-label="Data type">
            <ToggleButtonGroup.Item value="Logs">Logs</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="Traces">Traces</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
          <ToggleButtonGroup value={costType} onChange={(v) => setCostType(v as TrendCostType)} aria-label="Cost type">
            <ToggleButtonGroup.Item value="Ingest & Process">Ingest &amp; Process</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="Retain">Retain</ToggleButtonGroup.Item>
            <ToggleButtonGroup.Item value="Query">Query</ToggleButtonGroup.Item>
          </ToggleButtonGroup>
        </Flex>
      </Flex>
      {view === "compare" && <TrendBaselineControl {...baseline} />}
      <div ref={chartRef} className="new-overview__fill">
        {view === "compare" ? (
          <OverviewTrendCompare comparison={comparison} external={baseline.mode !== "halves"} message={baseline.message} loading={loading || baseline.loading} dataType={dataType} costType={costType} />
        ) : loading ? (
          <Paragraph>Loading…</Paragraph>
        ) : series.segmentOrder.length === 0 ? (
          <Paragraph>{`No ${dataType} ${costType} cost in the selected timeframe.`}</Paragraph>
        ) : (
          <StackedVerticalBarList
            data={chartData}
            segmentOrder={series.segmentOrder}
            valueFormatter={formatUsd}
            height={barHeight}
          />
        )}
      </div>
      {view === "daily" && (
        <Text textStyle="small" style={SUBDUED}>
          {`${trendNote(dataType, costType, series.includedGiB)} Window total ${formatUsd(series.totalUsd)}. A dimmed last bar is a partial day.`}
        </Text>
      )}
    </Flex>
  );
}
