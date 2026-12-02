import React, { useState } from "react";
import { Grid, Surface } from "@dynatrace/strato-components/layouts";
import { SingleValue } from "@dynatrace/strato-components/charts";
import { formatUsd } from "../../lib/format";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { InfoTooltip } from "../InfoTooltip";

export interface SummaryCardsProps {
  totalQueryCostUsd: number;
  totalIngestCostUsd: number;
  totalRetainCostUsd: number;
  loading: boolean;
  /** Real bug fix: these tiles previously hardcoded "(30d)" regardless of the actual
   * selected timeframe — confirmed wrong via a real user screenshot showing a
   * single-day selection with every tile still reading "(30d)". Computed from the
   * real timeframe via formatPeriodLabel (e.g. "24h", "7d", "30d"). */
  periodLabel: string;
  /** Phase 9, Steps 1-3: opens the matching per-bucket sliding panel. The "Total Cost"
   * tile has no click handler — it isn't a single cost type, so no dedicated panel was
   * requested for it. */
  onClickQuery?: () => void;
  onClickIngest?: () => void;
  onClickRetain?: () => void;
}

// SingleValue measures its own box via ResizeObserver (confirmed in the installed
// component code) and defaults width/height to "100%" — with no explicit height on
// this Surface (or the parent Grid), that resolves to a 0px-tall box, so SingleValue
// renders nothing. An explicit height on the wrapper fixes it.
//
// UI Design Standards §1.5: a tile-level InfoTooltip caveat, previously missing from
// this app entirely. SingleValue's own `label` prop only accepts a plain string (no
// ReactNode), so the tooltip can't live inside SingleValue itself — it's overlaid in
// the tile's corner instead, which needs `position: relative` on the Surface.
function Card({
  children,
  onClick,
  tooltip,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  tooltip?: string;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Surface
      padding={16}
      elevation="raised"
      height={112}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: "relative",
        ...(onClick ? { cursor: "pointer", outline: hovered ? `2px solid ${Colors.Border.Neutral.Subdued}` : undefined } : {}),
      }}
    >
      {tooltip && (
        <div style={{ position: "absolute", top: 8, right: 8 }}>
          <InfoTooltip text={tooltip} />
        </div>
      )}
      {children}
    </Surface>
  );
}

const NOT_A_PROJECTION_TEXT = "Actual summed cost for the selected period — not a projection.";

// Phase 8d Step 2: RWIQ Opportunity replaced with a Total Cost card — the flag-only
// RWIQ signal is not removed from the app, just demoted off this top-line summary row.
// It already has a full, dedicated section on the Recommendations/Governance tab
// (built in Phase 6/7), which remains the real place a user investigates it;
// duplicating it as a 4th Overview card was less useful as a headline metric than the
// combined real cost total.
export function SummaryCards({
  totalQueryCostUsd,
  totalIngestCostUsd,
  totalRetainCostUsd,
  loading,
  periodLabel,
  onClickQuery,
  onClickIngest,
  onClickRetain,
}: SummaryCardsProps) {
  const totalCostUsd = totalQueryCostUsd + totalIngestCostUsd + totalRetainCostUsd;

  return (
    <Grid gridTemplateColumns="repeat(4, 1fr)" gap={16}>
      <Card onClick={onClickQuery} tooltip={NOT_A_PROJECTION_TEXT}>
        <SingleValue
          label={`Total Query Cost (${periodLabel})`}
          data={totalQueryCostUsd}
          formatter={formatUsd}
          loading={loading}
        />
      </Card>
      <Card onClick={onClickIngest} tooltip={NOT_A_PROJECTION_TEXT}>
        <SingleValue
          label={`Total Ingest Cost (${periodLabel})`}
          data={totalIngestCostUsd}
          formatter={formatUsd}
          loading={loading}
        />
      </Card>
      <Card onClick={onClickRetain} tooltip={NOT_A_PROJECTION_TEXT}>
        <SingleValue
          label={`Total Retain Cost (${periodLabel})`}
          data={totalRetainCostUsd}
          formatter={formatUsd}
          loading={loading}
        />
      </Card>
      <Card tooltip="Sum of Query + Ingest + Retain cost for the selected period — not a projection.">
        <SingleValue
          label={`Total Cost (${periodLabel})`}
          data={totalCostUsd}
          formatter={formatUsd}
          loading={loading}
        />
      </Card>
    </Grid>
  );
}
