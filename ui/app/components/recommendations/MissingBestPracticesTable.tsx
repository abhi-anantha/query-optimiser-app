import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, maskEmail } from "../../lib/format";
import type { MissingBestPracticesRow } from "../../types/recommendations";

const PAGE_SIZE = 5;

function truncate(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength)}…` : singleLine;
}

export type MissingBestPracticesRowWithId = MissingBestPracticesRow & { id: string };

export interface MissingBestPracticesTableProps {
  rows: MissingBestPracticesRow[];
  loading: boolean;
  activeRowId: string | null;
  onActiveRowChange: (row: MissingBestPracticesRowWithId | null) => void;
}

// Logs-scoped by construction (table == "logs" in the backend query) — no document id
// in this query's shape, so no deep-link column or field in its detail panel.
export function MissingBestPracticesTable({
  rows,
  loading,
  activeRowId,
  onActiveRowChange,
}: MissingBestPracticesTableProps) {
  // Phase 25: sorted by avgGiBPerExecution (real per-execution scanned volume) — the
  // same ranking signal the backend query itself now sorts/limits by, since cumulative
  // totalScannedOnDemandGiB is not comparable across app contexts of very different
  // execution frequency.
  const sortedWithId = useMemo(
    () =>
      [...rows]
        .sort((a, b) => b.avgGiBPerExecution - a.avgGiBPerExecution)
        .map((row, index) => ({ ...row, id: `${row.queryText}-${index}` })),
    [rows]
  );

  const columns = useMemo<DataTableColumnDef<(typeof sortedWithId)[number]>[]>(
    () => [
      { id: "userEmail", header: "User", accessor: (row) => maskEmail(row.userEmail) },
      {
        id: "applicationContext",
        header: "App Context",
        accessor: (row) => row.applicationContext || "—",
      },
      {
        id: "execCount",
        header: "Executions",
        accessor: (row) => row.execCount.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.execCount,
      },
      {
        id: "totalScannedOnDemandGiB",
        header: "Scanned (on-demand)",
        accessor: (row) => formatGiB(row.totalScannedOnDemandGiB),
        sortType: "number",
        sortAccessor: (row) => row.totalScannedOnDemandGiB,
      },
      {
        // Phase 25: the real ranking basis — see this table's own sort above.
        id: "avgGiBPerExecution",
        header: "Avg Scanned / Execution",
        accessor: (row) => formatGiB(row.avgGiBPerExecution),
        sortType: "number",
        sortAccessor: (row) => row.avgGiBPerExecution,
      },
      {
        id: "sampleFlags",
        header: "Flags Matched",
        accessor: "sampleFlags",
        sortType: "number",
      },
      {
        // Requested directly by the user: the table previously only showed the raw
        // count ("Flags Matched"), with no way to tell which specific checks failed.
        id: "flaggedChecks",
        header: "Which Checks Failed",
        accessor: (row) => row.flaggedChecks.join("; ") || "—",
      },
      {
        id: "queryText",
        header: "DQL",
        accessor: (row) => truncate(row.queryText, 90),
      },
    ],
    []
  );

  return (
    <DataTable
      data={sortedWithId}
      columns={columns}
      sortable
      loading={loading}
      rowId={(row) => row.id}
      interactiveRows={{ autoActivate: false }}
      activeRow={activeRowId}
      onActiveRowChange={(id) => {
        onActiveRowChange(sortedWithId.find((row) => row.id === id) ?? null);
      }}
      defaultLineWrap
    >
      <DataTable.Pagination defaultPageSize={PAGE_SIZE} />
    </DataTable>
  );
}
