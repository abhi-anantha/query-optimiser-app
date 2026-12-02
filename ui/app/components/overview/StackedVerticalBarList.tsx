import React from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Text } from "@dynatrace/strato-components/typography";
import Colors from "@dynatrace/strato-design-tokens/colors";

// Wide enough for a Strato small-text total such as "$1,234.56"; longer ranges scroll.
const BAR_MIN_WIDTH_PX = 56;

// Stacked variant of the sibling Anomaly Detector Optimiser app's real
// `VerticalBarList` pattern (see VerticalBarList.tsx) — same visual language (colored
// bars, value above, category below), extended to show a per-day breakdown by segment
// (e.g. one segment per Retain bucket) instead of a single total, per real user
// feedback that the single-total version lost the per-bucket trend. Reuses the exact
// same 5-token color rotation as `TokenBarList`, so a segment's color is consistent
// with how the same category would be colored elsewhere in this app.
const SEGMENT_COLORS = [
  Colors.Background.Container.Primary.Accent,
  Colors.Background.Container.Success.Accent,
  Colors.Background.Container.Warning.Accent,
  Colors.Background.Container.Critical.Accent,
  Colors.Background.Container.Neutral.Accent,
] as const;

export interface StackedBarSegment {
  label: string;
  value: number;
}

export interface StackedVerticalBarListDatum {
  category: string;
  /** UTC date of a time-series bar, when supplied. */
  day?: string;
  spikeLabel?: string;
  segments: StackedBarSegment[];
  partial?: boolean;
}

export interface StackedVerticalBarListProps {
  data: StackedVerticalBarListDatum[];
  /** Fixed, stable segment-label order — determines both stacking order (bottom to
   * top) and color assignment, so the same real category always gets the same real
   * color across every bar, regardless of its rank on any single day. */
  segmentOrder: string[];
  valueFormatter?: (value: number) => string;
  /** Chart height in px — taller than the single-series default so individual
   * segments stay legible with several real categories stacked per bar. */
  height?: number;
}

export function StackedVerticalBarList({
  data,
  segmentOrder,
  valueFormatter = (v) => v.toFixed(1),
  height = 260,
}: StackedVerticalBarListProps) {
  const totals = data.map((d) => d.segments.reduce((sum, s) => sum + Math.max(0, s.value), 0));
  const maxTotal = Math.max(0.001, ...totals);

  return (
    <Flex flexDirection="column" gap={8}>
      <Flex gap={16} flexWrap="wrap">
        {segmentOrder.map((label, idx) => (
          <Flex key={label} alignItems="center" gap={4}>
            <div
              style={{
                width: 10,
                height: 10,
                borderRadius: 2,
                backgroundColor: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
              }}
            />
            <Text textStyle="small">{label}</Text>
          </Flex>
        ))}
      </Flex>
      <div style={{ overflowX: "auto", paddingTop: 4 }}>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 2, minWidth: data.length * (BAR_MIN_WIDTH_PX + 2) }}>
          {data.map((item, dayIdx) => {
            const total = totals[dayIdx];
            const barH = Math.max(2, Math.round((total / maxTotal) * height));
            const segmentsByLabel = new Map(item.segments.map((s) => [s.label, Math.max(0, s.value)]));
            return (
              <div
                key={dayIdx}
                style={{
                  flex: "1 1 0",
                  minWidth: BAR_MIN_WIDTH_PX,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 2,
                }}
              >
                <Text textStyle="small" style={{ whiteSpace: "nowrap" }}>
                  {item.spikeLabel && <span role="img" aria-label={item.spikeLabel} title={item.spikeLabel}
                    style={{ color: Colors.Theme.Critical["70"] }}>▲ </span>}
                  {valueFormatter(total)}
                </Text>
                <div
                  style={{
                    width: "100%",
                    height: barH,
                    borderRadius: "3px 3px 0 0",
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: "column-reverse",
                    opacity: item.partial ? 0.45 : 1,
                  }}
                >
                  {segmentOrder.map((label, segIdx) => {
                    const value = segmentsByLabel.get(label) ?? 0;
                    const segH = total > 0 ? (value / total) * barH : 0;
                    if (segH <= 0) return null;
                    return (
                      <div
                        key={label}
                        style={{
                          width: "100%",
                          height: segH,
                          backgroundColor: item.partial
                            ? Colors.Background.Container.Neutral.Accent
                            : SEGMENT_COLORS[segIdx % SEGMENT_COLORS.length],
                        }}
                      />
                    );
                  })}
                </div>
                <Text textStyle="small" style={{ whiteSpace: "nowrap", opacity: 0.7 }}>{item.category}</Text>
              </div>
            );
          })}
        </div>
      </div>
    </Flex>
  );
}
