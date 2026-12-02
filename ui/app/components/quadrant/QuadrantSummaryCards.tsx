import React from "react";
import { Grid, Surface, Flex } from "@dynatrace/strato-components/layouts";
import { Text } from "@dynatrace/strato-components/typography";
import { ProgressBar } from "@dynatrace/strato-components/content";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { formatUsd } from "../../lib/format";
import { QUADRANT_COLORS, QUADRANT_LABEL } from "./QuadrantMap";
// The kpi variant (new view's Prioritise) uses the NewOverview.css KPI classes.
import "../../pages/NewOverview.css";
import type { QuadrantLabel, QuadrantMetadata } from "../../types/assetWorkspace";

// Quadrant Build Plan Q13, Step 3 — four cards. With all asset types they show Q12's
// own returned `quadrant.counts` unchanged; with an asset-type filter (Q19-0b) the
// caller passes per-quadrant sums of that type's rows, each keeping its
// backend-assigned quadrant (labels never recomputed). Count AND cost shown
// together deliberately — a quadrant can hold a minority of assets and still hold
// the majority of real cost.
//
// Quadrant Build Plan Q13c, Step 5 — supersedes Q13b's 2×2 layout: one row, four
// SMALL cards, map order (Plan & Fund · Act Now · Deprioritise · Quick Win) — the
// plot is now the dominant element on the tab, not the cards. Colour (`QUADRANT_
// COLORS`, exported from QuadrantMap.tsx — one shared source) unchanged.
const CARD_ORDER: QuadrantLabel[] = ["plan_and_fund", "act_now", "deprioritise", "quick_win"];

export interface QuadrantSummaryCardsProps {
  counts: QuadrantMetadata["counts"];
  /** "kpi" = the Trend Analysis KPI card look (OverviewKpiCards), used on Prioritise. */
  variant?: "default" | "kpi";
}

// The kpi variant reuses OverviewKpiCards' exact markup and the
// NewOverview.css classes (grid, card, value, split) so the sizes match by construction.
const KPI_SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };

export function QuadrantSummaryCards({ counts, variant = "default" }: QuadrantSummaryCardsProps) {
  if (variant === "kpi") {
    const totalCost = CARD_ORDER.reduce((sum, q) => sum + counts[q].costUsd, 0);
    return (
      <div className="new-overview__kpis">
        {CARD_ORDER.map((quadrant) => {
          const label = QUADRANT_LABEL[quadrant];
          const { count, costUsd } = counts[quadrant];
          const share = totalCost > 0 ? (costUsd / totalCost) * 100 : 0;
          return (
            <Surface
              key={quadrant}
              elevation="raised"
              padding={8}
              className="new-overview__kpi"
              style={{ borderLeft: `3px solid ${QUADRANT_COLORS[quadrant]}` }}
            >
              <Flex flexDirection="column" gap={2}>
                <Flex justifyContent="space-between" gap={8}>
                  <Text textStyle="small" style={KPI_SUBDUED}>
                    {label} · {count} {count === 1 ? "asset" : "assets"}
                  </Text>
                  <Text textStyle="small" style={KPI_SUBDUED}>{`${share.toFixed(0)}%`}</Text>
                </Flex>
                <Text className="new-overview__kpi-value">{formatUsd(costUsd)}</Text>
                <ProgressBar
                  value={Math.min(100, share)}
                  max={100}
                  density="condensed"
                  color="neutral"
                  aria-label={`${label} share of mapped cost`}
                />
              </Flex>
            </Surface>
          );
        })}
      </div>
    );
  }
  return (
    <Grid gridTemplateColumns="repeat(4, 1fr)" gap={8}>
      {CARD_ORDER.map((quadrant) => (
        <Surface
          key={quadrant}
          padding={8}
          elevation="raised"
          style={{ borderLeft: `3px solid ${QUADRANT_COLORS[quadrant]}` }}
        >
          <Flex flexDirection="column" gap={2}>
            <Text>{QUADRANT_LABEL[quadrant]}</Text>
            <Text>
              {counts[quadrant].count} · {formatUsd(counts[quadrant].costUsd)}
            </Text>
          </Flex>
        </Surface>
      ))}
    </Grid>
  );
}
