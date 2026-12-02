import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import type { RetainByBucketRow } from "../../types/rateCard";

export interface RetainByBucketTableProps {
  rows: RetainByBucketRow[];
  loading: boolean;
}

// Bug #11 fix (Phase 8d): restored, using the same real column pattern (accessor +
// sortAccessor, rule #46) as the already-validated Overview "Cost by Bucket" table —
// Retain cost/retention/table-type/billed details are real and shown again; the
// Snapshot Check (the one thing correctly removed in Phase 8b) is not.
const columns: DataTableColumnDef<RetainByBucketRow>[] = [
  { id: "bucketName", header: "Bucket Name", accessor: "bucketName" },
  { id: "tableType", header: "Table Type", accessor: (row) => row.tableType ?? "—" },
  {
    id: "retentionDays",
    header: "Retention Days",
    accessor: (row) => (row.retentionDays != null ? row.retentionDays.toLocaleString("en-US") : "—"),
    sortType: "number",
    sortAccessor: (row) => row.retentionDays ?? -1,
  },
  {
    id: "estimatedCostUsd",
    header: "Retain Cost (current window)",
    accessor: (row) => formatUsd(row.estimatedCostUsd),
    sortType: "number",
    sortAccessor: (row) => row.estimatedCostUsd,
  },
  {
    id: "totalBilledGiB",
    header: "Billed",
    accessor: (row) => formatGiB(row.totalBilledGiB),
    sortType: "number",
    sortAccessor: (row) => row.totalBilledGiB,
  },
];

export function RetainByBucketTable({ rows, loading }: RetainByBucketTableProps) {
  const sorted = useMemo(
    () => [...rows].sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
    [rows]
  );

  return <DataTable data={sorted} columns={columns} sortable loading={loading} />;
}
