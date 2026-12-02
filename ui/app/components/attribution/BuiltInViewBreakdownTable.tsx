import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import type { BuiltInViewBreakdownRow } from "../../types/attribution";

// Quadrant Build Plan Q4c (2026-09-23), Part C1 — accessor-only columns (rule #46), same
// pagination convention as the sibling BilledServiceAppBreakdownTable above it.
const PAGE_SIZE = 5;

const columns: DataTableColumnDef<BuiltInViewBreakdownRow>[] = [
  { id: "slug", header: "Built-in View", accessor: (row) => `Built-in view: ${row.slug}` },
  {
    id: "billedEventCount",
    header: "Billing Events",
    accessor: (row) => row.billedEventCount.toLocaleString("en-US"),
    sortType: "number",
    sortAccessor: (row) => row.billedEventCount,
  },
  {
    id: "totalBilledGiB",
    header: "Billed Query Volume",
    accessor: (row) => formatGiB(row.totalBilledGiB),
    sortType: "number",
    sortAccessor: (row) => row.totalBilledGiB,
  },
  {
    id: "estimatedBilledCostUsd",
    header: "Billed Cost",
    accessor: (row) => formatUsd(row.estimatedBilledCostUsd),
    sortType: "number",
    sortAccessor: (row) => row.estimatedBilledCostUsd,
  },
];

export interface BuiltInViewBreakdownTableProps {
  rows: BuiltInViewBreakdownRow[];
  loading: boolean;
}

export function BuiltInViewBreakdownTable({ rows, loading }: BuiltInViewBreakdownTableProps) {
  const sorted = useMemo(
    () => [...rows].sort((left, right) => right.estimatedBilledCostUsd - left.estimatedBilledCostUsd),
    [rows]
  );

  return (
    <DataTable data={sorted} columns={columns} sortable loading={loading} defaultLineWrap>
      <DataTable.Pagination defaultPageSize={PAGE_SIZE} />
    </DataTable>
  );
}
