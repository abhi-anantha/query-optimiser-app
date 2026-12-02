import React, { useMemo } from "react";
import { Paragraph } from "@dynatrace/strato-components/typography";
import { TokenBarList } from "./TokenBarList";
import { formatUsd } from "../../lib/format";
import type { IngestQueryByDataTypeRow } from "../../types/overview";

export interface CostByQueryDataTypeChartProps {
  rows: IngestQueryByDataTypeRow[];
  loading: boolean;
  onItemClick?: (dataType: string) => void;
}

// Phase 9, Step 5: a NEW chart, distinct from the removed "Cost by Data Type" chart
// (Step 6) — this shows QUERY-type cost ONLY, broken down by data type. No new backend
// aggregation was needed: the Ingest-vs-Query cost function already returns
// {dataType, costType, totalBilledGiB, estimatedCostUsd, count} for both "Query" and
// "Ingest & Process" cost types (the same data Overview.tsx already fetches for the
// removed grouped bar chart) — this just filters the existing rows client-side to
// `costType === "Query"`, in the same real TokenBarList style as Cost by User.
export function CostByQueryDataTypeChart({
  rows,
  loading,
  onItemClick,
}: CostByQueryDataTypeChartProps) {
  const data = useMemo(
    () =>
      rows
        .filter((row) => row.costType === "Query")
        .map((row) => ({ category: row.dataType, value: row.estimatedCostUsd }))
        .sort((a, b) => b.value - a.value),
    [rows]
  );

  if (loading) {
    return <Paragraph>Loading…</Paragraph>;
  }

  return (
    <TokenBarList
      data={data}
      scaleMode="max"
      valueFormatter={formatUsd}
      onItemClick={onItemClick ? (item) => onItemClick(item.category) : undefined}
    />
  );
}
