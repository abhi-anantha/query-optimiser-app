import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import type { ServiceAppBreakdownRow } from "../../types/attribution";

const GiB = 1_073_741_824;

// Matches the Recommendations tab's own pagination pattern (all 6 tables there use the
// same PAGE_SIZE = 5 + <DataTable.Pagination> child), applied here per explicit request.
const PAGE_SIZE = 5;

const columns: DataTableColumnDef<ServiceAppBreakdownRow>[] = [
  { id: "attribution", header: "Service or App", accessor: "attribution" },
  {
    id: "executionCount",
    header: "Executions",
    accessor: (row) => row.executionCount.toLocaleString("en-US"),
    sortType: "number",
    sortAccessor: (row) => row.executionCount,
  },
  {
    id: "totalScannedOnDemandBytes",
    header: "Scanned (on-demand)",
    accessor: (row) => formatGiB(row.totalScannedOnDemandBytes / GiB),
    sortType: "number",
    sortAccessor: (row) => row.totalScannedOnDemandBytes,
  },
  {
    id: "estimatedCostUsd",
    header: "Estimated Cost",
    accessor: (row) => formatUsd(row.estimatedCostUsd),
    sortType: "number",
    sortAccessor: (row) => row.estimatedCostUsd,
  },
  { id: "sampleContext", header: "Example Context", accessor: (row) => row.sampleContext ?? "-" },
];

export interface ServiceAppBreakdownTableProps {
  rows: ServiceAppBreakdownRow[];
  loading: boolean;
}

export function ServiceAppBreakdownTable({ rows, loading }: ServiceAppBreakdownTableProps) {
  const sorted = useMemo(
    () => [...rows].sort((left, right) => right.estimatedCostUsd - left.estimatedCostUsd),
    [rows]
  );

  return (
    <DataTable data={sorted} columns={columns} sortable loading={loading} defaultLineWrap>
      <DataTable.Pagination defaultPageSize={PAGE_SIZE} />
    </DataTable>
  );
}
