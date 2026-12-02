import React, { useMemo } from "react";
import { Surface } from "@dynatrace/strato-components/layouts";
import { SingleValue } from "@dynatrace/strato-components/charts";
import { formatPeriodLabel, formatUsd } from "../../lib/format";
import type { TopQueryIdRow } from "../../types/inventory";

export interface InventorySummaryCardProps {
  rows: TopQueryIdRow[];
  loading: boolean;
  /** Real bug fix (same class as SummaryCards.tsx): this label hardcoded "(30d)"
   * regardless of the actual selected timeframe. */
  timeframe: { from: string; to: string };
}

// Phase 8d real gap found and fixed: `estimatedCostUsd` is now a real backend field
// (api/inventoryTopQueryIds.function.ts) reading the live, editable rate card —
// previously computed here with a hardcoded $0.0035/GiB constant, bypassing Phase 8c's
// rate-card override entirely (a real gap missed by that phase's api/-only grep).
export function InventorySummaryCard({ rows, loading, timeframe }: InventorySummaryCardProps) {
  const totalCostUsd = useMemo(() => rows.reduce((sum, row) => sum + row.estimatedCostUsd, 0), [rows]);
  const periodLabel = useMemo(
    () => formatPeriodLabel(timeframe.from, timeframe.to),
    [timeframe.from, timeframe.to]
  );

  // Bug #5 fix (Phase 5a, Step 4): real finding via direct code comparison, not the
  // "error banner" hypothesis in the prompt — this Surface never received the Bug #2
  // fix (explicit height) applied to SummaryCards.tsx's identical Card wrapper.
  // SingleValue measures its box via ResizeObserver and defaults height to "100%";
  // with no ancestor height, it collapses to 0px and renders nothing — the same real
  // cause as Bug #2 item 1, just an instance that was missed on the Query Inventory
  // tab. This is almost certainly what rendered as an empty box in the DOM.
  return (
    <Surface padding={16} elevation="raised" height={112}>
      <SingleValue
        label={`Cost across the top ${rows.length || "N"} costliest queries (${periodLabel})`}
        data={totalCostUsd}
        formatter={formatUsd}
        loading={loading}
      />
    </Surface>
  );
}
