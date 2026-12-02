import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatSharePercent, maskEmail } from "../../lib/format";
import type { LogToMetricCandidateRow } from "../../types/recommendations";

const PAGE_SIZE = 5;

function truncate(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength)}…` : singleLine;
}

export type LogToMetricCandidateRowWithId = LogToMetricCandidateRow & { id: string };

export interface LogToMetricCandidateTableProps {
  rows: LogToMetricCandidateRow[];
  loading: boolean;
  activeRowId: string | null;
  onActiveRowChange: (row: LogToMetricCandidateRowWithId | null) => void;
}

// Logs+Spans-scoped by construction. App Context and Document (Phase 7a enrichment) are
// for reference — most rows here are ad-hoc/automation with no document, which is
// expected, not a bug (shown as "—" rather than a fabricated link).
//
// Real bug fixed here: the "Document" column previously used a custom `cell` renderer
// to build a real <a href> inline — confirmed live it never actually rendered (the raw
// document id sat inside a plain <div>, no <a> anywhere near it in the real page HTML),
// matching rule #46's own established finding for this app's installed Strato version.
// Reverted to a plain accessor (same proven-safe shape as every other column here); the
// real, working hyperlink now lives in this row's detail panel instead (opened via row
// click — see RecommendationDetailPanel.tsx).
export function LogToMetricCandidateTable({
  rows,
  loading,
  activeRowId,
  onActiveRowChange,
}: LogToMetricCandidateTableProps) {
  const sortedWithId = useMemo(
    () =>
      [...rows]
        .sort((a, b) => b.totalScannedOnDemandGiB - a.totalScannedOnDemandGiB)
        .map((row, index) => ({ ...row, id: `${row.queryText}-${index}` })),
    [rows]
  );

  const columns = useMemo<DataTableColumnDef<(typeof sortedWithId)[number]>[]>(
    () => [
      { id: "table", header: "Table", accessor: "table" },
      { id: "userEmail", header: "User", accessor: (row) => maskEmail(row.userEmail) },
      {
        id: "applicationContext",
        header: "App Context",
        accessor: (row) => row.applicationContext || "—",
      },
      {
        id: "documentId",
        header: "Document",
        accessor: (row) => row.documentId || "—",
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
        // Phase 20: a real ratio (this pattern's scan volume ÷ the tenant's total
        // logs+spans scan volume, same real timeframe) — makes each pattern
        // self-contextualising on any tenant size without the app guessing at scale.
        id: "scanSharePercent",
        header: "% of Total Scan Volume",
        accessor: (row) => formatSharePercent(row.scanSharePercent),
        sortType: "number",
        sortAccessor: (row) => row.scanSharePercent,
      },
      {
        // Phase 23, Part D: bounded width so this unbounded-length text column cannot
        // push "% of Total Scan Volume" (already positioned before it, per this same
        // Part's instruction) past the horizontal fold on a real, typical viewport —
        // this table has 8 columns with no other width constraint. Matches the same
        // real fix applied to Query Inventory's own DQL column (InventoryTable.tsx).
        id: "queryText",
        header: "DQL",
        accessor: (row) => truncate(row.queryText, 90),
        maxWidth: 320,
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
