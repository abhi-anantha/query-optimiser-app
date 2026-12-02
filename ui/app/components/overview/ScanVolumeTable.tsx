import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB } from "../../lib/format";
import type { ScanVolumeByTableRow } from "../../types/overview";

export interface ScanVolumeTableProps {
  rows: ScanVolumeByTableRow[];
  loading: boolean;
}

const GiB = 1_073_741_824;

// Same Bug #2 sort pattern found elsewhere in this app: sortType defaults to 'text',
// and these accessors return pre-formatted strings, so sort was lexicographic not
// numeric — found here while building Phase 5, fixed the same way.
const columns: DataTableColumnDef<ScanVolumeByTableRow>[] = [
  {
    id: "table",
    header: "Table",
    accessor: (row) => row.table || "(unlabeled)",
  },
  {
    id: "execCount",
    header: "Executions",
    accessor: (row) => row.execCount.toLocaleString(),
    sortType: "number",
    sortAccessor: (row) => row.execCount,
  },
  {
    id: "totalScannedOnDemandBytes",
    header: "Scanned (on-demand)",
    accessor: (row) => formatGiB(row.totalScannedOnDemandBytes / GiB),
    sortType: "number",
    sortAccessor: (row) => row.totalScannedOnDemandBytes,
  },
];

export function ScanVolumeTable({ rows, loading }: ScanVolumeTableProps) {
  const sorted = useMemo(
    () => [...rows].sort((a, b) => b.totalScannedOnDemandBytes - a.totalScannedOnDemandBytes),
    [rows]
  );

  return <DataTable data={sorted} columns={columns} sortable loading={loading} />;
}
