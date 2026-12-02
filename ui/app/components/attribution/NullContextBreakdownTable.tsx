import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import type { AttributionSourceKind, NullContextBreakdownRow } from "../../types/attribution";

export interface NullContextBreakdownTableProps {
  rows: NullContextBreakdownRow[];
  loading: boolean;
}

const GiB = 1_073_741_824;

// Matches the Recommendations tab's own pagination pattern (all 6 tables there use the
// same PAGE_SIZE = 5 + <DataTable.Pagination> child), applied here per explicit request.
const PAGE_SIZE = 5;

// Real bug fix: the resolved source can now genuinely be a real user (not just a
// service/automation identifier) — this label makes that explicit per row, rather
// than leaving the reader to guess from the string's shape (a service context looks
// like "dt.davis.anomaly-detector"; a user is a real email address). Plain text via
// `accessor`, not a custom `cell` badge/chip — rule #46: custom cell-rendered columns
// have a real, confirmed history of silently failing to render in this app's
// installed Strato version; accessor-only columns are the proven-safe pattern.
const SOURCE_KIND_LABELS: Record<AttributionSourceKind, string> = {
  service: "Service",
  user: "User",
  unattributed: "Unattributed",
};

// Bug #2 sort pattern applied consistently: sortType defaults to 'text', and these
// accessors return pre-formatted strings, so sortAccessor supplies the raw value.
// Phase 9, Step 11: cost column added as the LAST column, per the explicit request.
const columns: DataTableColumnDef<NullContextBreakdownRow>[] = [
  {
    id: "resolvedSource",
    header: "Source",
    accessor: "resolvedSource",
  },
  {
    id: "sourceKind",
    header: "Type",
    accessor: (row) => SOURCE_KIND_LABELS[row.sourceKind],
  },
  {
    id: "count",
    header: "Executions",
    accessor: (row) => row.count.toLocaleString(),
    sortType: "number",
    sortAccessor: (row) => row.count,
  },
  {
    id: "totalScannedOnDemandBytes",
    header: "Scanned (on-demand)",
    accessor: (row) => formatGiB(row.totalScannedOnDemandBytes / GiB),
    sortType: "number",
    sortAccessor: (row) => row.totalScannedOnDemandBytes,
  },
  {
    id: "sampleSource",
    header: "Sample client.source",
    accessor: (row) => row.sampleSource ?? "—",
  },
  // Real feature fix: client.source is genuinely null for API-pool executions (no
  // real value to recover); query_pool is a different, always-populated real field
  // that identifies HOW the query reached Grail even then — see
  // api/attributionNullContextBreakdown.function.ts's own real investigation.
  {
    id: "sampleQueryPool",
    header: "Query Pool",
    accessor: (row) => row.sampleQueryPool ?? "—",
  },
  {
    id: "estimatedCostUsd",
    header: "Estimated Cost",
    accessor: (row) => formatUsd(row.estimatedCostUsd),
    sortType: "number",
    sortAccessor: (row) => row.estimatedCostUsd,
  },
];

export function NullContextBreakdownTable({ rows, loading }: NullContextBreakdownTableProps) {
  // Phase 9, Step 11: default sort now by cost descending (was by count) — cost is the
  // new headline of this rebuilt section, matching "Cost by Automation Source".
  const sorted = useMemo(
    () => [...rows].sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
    [rows]
  );

  return (
    <DataTable data={sorted} columns={columns} sortable loading={loading} defaultLineWrap>
      <DataTable.Pagination defaultPageSize={PAGE_SIZE} />
    </DataTable>
  );
}
