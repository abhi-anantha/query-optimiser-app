import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import type { BilledServiceAppBreakdownRow } from "../../types/attribution";

// Matches the Recommendations tab's own pagination pattern (all 6 tables there use the
// same PAGE_SIZE = 5 + <DataTable.Pagination> child), applied here per explicit request.
const PAGE_SIZE = 5;

const columns: DataTableColumnDef<BilledServiceAppBreakdownRow>[] = [
  { id: "attribution", header: "Service or App", accessor: "attribution" },
  {
    id: "queryCount",
    header: "Queries",
    accessor: (row) => row.queryCount.toLocaleString("en-US"),
    sortType: "number",
    sortAccessor: (row) => row.queryCount,
  },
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
  { id: "sampleContext", header: "Example Context", accessor: (row) => row.sampleContext ?? "-" },
];

export interface BilledServiceAppBreakdownTableProps {
  rows: BilledServiceAppBreakdownRow[];
  loading: boolean;
}

export function BilledServiceAppBreakdownTable({
  rows,
  loading,
}: BilledServiceAppBreakdownTableProps) {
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
