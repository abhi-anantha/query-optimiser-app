import React, { useState } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Text, Strong } from "@dynatrace/strato-components/typography";
import Colors from "@dynatrace/strato-design-tokens/colors";

// Real port of the sibling Anomaly Detector Optimiser app's `TokenBarList`
// (ui/app/App.tsx, verified via direct source read — rule #51/#54: the user's real
// screenshot showed this exact colorful horizontal progress-bar-list style, which
// Strato's own official `TopList` chart component does NOT visually reproduce — a
// prior round substituted `TopList` as a "better, official" choice, which was wrong
// per the real visual comparison). Colors imported from the `/colors` subpath, not the
// package root, per this project's own `no-restricted-imports` eslint rule (the
// sibling app imports the root package, which this project's config forbids).
const TOKEN_CHART_COLORS = [
  Colors.Background.Container.Primary.Accent,
  Colors.Background.Container.Success.Accent,
  Colors.Background.Container.Warning.Accent,
  Colors.Background.Container.Critical.Accent,
  Colors.Background.Container.Neutral.Accent,
] as const;

export interface TokenBarListDatum {
  /** Displayed label — may be a masked version of the real identity (e.g. a masked
   * user email, requested directly by the user) that differs from `id` below. */
  category: string;
  value: number;
  /** The real, unmasked identity to use for click-through/filtering (e.g. the real
   * user email Query Inventory's filter needs to match against). Falls back to
   * `category` when omitted, for callers with no separate real identity to carry. */
  id?: string;
}

export interface TokenBarListProps {
  data: TokenBarListDatum[];
  /** 'max': each bar's width is relative to the largest value (ranking view).
   * 'total': each bar's width is its share of the sum of all values (breakdown view). */
  scaleMode?: "max" | "total";
  showPercent?: boolean;
  valueFormatter?: (value: number) => string;
  /** Phase 9, Step 7: click-through into Query Inventory with a pre-applied filter.
   * Deliberately subtle hover affordance (a background highlight, not link-colored
   * text) per UI Design Standards.md §1.5 — "doesn't look like a set of broken blue
   * hyperlinks." */
  onItemClick?: (item: TokenBarListDatum) => void;
}

export function TokenBarList({
  data,
  scaleMode = "max",
  showPercent = false,
  valueFormatter = (value) => value.toLocaleString("en-US"),
  onItemClick,
}: TokenBarListProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const safeValues = data.map((item) => (Number.isFinite(item.value) ? Math.max(0, item.value) : 0));
  const maxValue = Math.max(0, ...safeValues);
  const totalValue = safeValues.reduce((sum, value) => sum + value, 0);
  const denominator = scaleMode === "total" ? totalValue : maxValue;

  return (
    <Flex flexDirection="column" gap={12}>
      {data.map((item, index) => {
        const value = Number.isFinite(item.value) ? Math.max(0, item.value) : 0;
        const barPercent = denominator > 0 ? (value / denominator) * 100 : 0;
        const sharePercent = totalValue > 0 ? (value / totalValue) * 100 : 0;
        const widthPercent = Math.max(0, Math.min(100, barPercent));

        return (
          <Flex
            key={`${item.category}-${index}`}
            flexDirection="column"
            gap={4}
            onClick={onItemClick ? () => onItemClick({ ...item, category: item.id ?? item.category }) : undefined}
            onMouseEnter={onItemClick ? () => setHoveredIndex(index) : undefined}
            onMouseLeave={onItemClick ? () => setHoveredIndex(null) : undefined}
            style={
              onItemClick
                ? {
                    cursor: "pointer",
                    borderRadius: 6,
                    padding: "4px 6px",
                    margin: "0 -6px",
                    backgroundColor:
                      hoveredIndex === index
                        ? Colors.Background.Container.Neutral.Default
                        : "transparent",
                  }
                : undefined
            }
          >
            <Flex alignItems="center" justifyContent="space-between" gap={8}>
              <div
                title={item.category}
                style={{
                  minWidth: 0,
                  flex: "1 1 auto",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                <Text>{item.category}</Text>
              </div>
              <Flex alignItems="center" gap={8}>
                {showPercent ? <Text>{`${sharePercent.toFixed(1)}%`}</Text> : null}
                <Strong>{valueFormatter(value)}</Strong>
              </Flex>
            </Flex>
            <div
              style={{
                width: "100%",
                height: 12,
                borderRadius: 999,
                overflow: "hidden",
                backgroundColor: Colors.Background.Container.Neutral.Emphasized,
              }}
              aria-hidden="true"
            >
              <div
                style={{
                  width: `${widthPercent}%`,
                  height: "100%",
                  borderRadius: 999,
                  backgroundColor: TOKEN_CHART_COLORS[index % TOKEN_CHART_COLORS.length],
                }}
              />
            </div>
          </Flex>
        );
      })}
    </Flex>
  );
}
