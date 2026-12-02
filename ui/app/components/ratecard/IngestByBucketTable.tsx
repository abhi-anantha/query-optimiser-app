import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import type { IngestByBucketRow } from "../../types/rateCard";

export interface IngestByBucketTableProps {
  rows: IngestByBucketRow[];
  loading: boolean;
}

// Same real column pattern (accessor + sortAccessor, rule #46) as RetainByBucketTable.tsx.
const columns: DataTableColumnDef<IngestByBucketRow>[] = [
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
    header: "Ingest Cost (current window)",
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

export function IngestByBucketTable({ rows, loading }: IngestByBucketTableProps) {
  const sorted = useMemo(
    () => [...rows].sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
    [rows]
  );

  return <DataTable data={sorted} columns={columns} sortable loading={loading} />;
}
