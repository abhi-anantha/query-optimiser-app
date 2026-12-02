import React, { useMemo } from "react";
import { Paragraph } from "@dynatrace/strato-components/typography";
import { TokenBarList } from "./TokenBarList";
import { formatUsd, maskEmail } from "../../lib/format";
import type { CostByUserRow } from "../../types/overview";

export interface CostByUserChartProps {
  rows: CostByUserRow[];
  loading: boolean;
  /** Phase 9, Step 7: click-through into Query Inventory filtered to this user. */
  onItemClick?: (userEmail: string) => void;
}

// Restyled to the sibling Anomaly Detector Optimiser app's real colorful bar-list
// style, per the user's real screenshot (rule #54) — `TokenBarList` is a real port of
// the sibling's own hand-rolled component, not Strato's official `TopList` (which,
// despite offering a `colorPaletteMode="multi-color"` prop, does not visually match the
// requested pattern — corrected after a real side-by-side screenshot comparison).
// `scaleMode="max"` matches the sibling's own "Cost by Owner" usage (a ranking view,
// each bar relative to the largest value) — this section is the same kind of view.
// `estimatedCostUsd` is a real backend field reading the live, editable rate card
// (Phase 8d fix), not a hardcoded rate.
// Phase 9b, Step B3: capped at 5 (was 10) — the backend (overviewCostByUser.function.ts)
// now itself returns only the real top 5 by cost, so this slice is a defensive no-op,
// not the real enforcement point; kept for clarity/safety if the backend limit ever
// changes independently.
const TOP_N = 5;

export function CostByUserChart({ rows, loading, onItemClick }: CostByUserChartProps) {
  const topRows = useMemo(
    () =>
      [...rows]
        .map((row) => ({ category: maskEmail(row.userEmail), value: row.estimatedCostUsd, id: row.userEmail }))
        .sort((a, b) => b.value - a.value)
        .slice(0, TOP_N),
    [rows]
  );

  if (loading) {
    return <Paragraph>Loading…</Paragraph>;
  }

  return (
    <TokenBarList
      data={topRows}
      scaleMode="max"
      valueFormatter={formatUsd}
      onItemClick={onItemClick ? (item) => onItemClick(item.category) : undefined}
    />
  );
}
