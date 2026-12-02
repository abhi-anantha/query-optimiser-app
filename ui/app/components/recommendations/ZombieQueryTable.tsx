import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd, maskEmail } from "../../lib/format";
import type { ZombieQueryRow } from "../../types/recommendations";

const PAGE_SIZE = 5;

function truncate(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength)}…` : singleLine;
}

export type ZombieQueryRowWithId = ZombieQueryRow & { id: string };

export interface ZombieQueryTableProps {
  rows: ZombieQueryRow[];
  loading: boolean;
  activeRowId: string | null;
  onActiveRowChange: (row: ZombieQueryRowWithId | null) => void;
}

// Phase 7a enrichment: added a real document id/cost column (parsed/computed
// backend-side). Most rows are genuinely ad-hoc automation with no document — that is
// the expected shape for a "single-owner automation" finding, not a bug.
//
// Phase 7d: the dedicated Document ID column is back (see below), built as a plain-
// accessor clone of the Estimated Cost column, which is the shape confirmed to render
// across every round on this page. See build plan Phase 7d notes for the full history.
export function ZombieQueryTable({
  rows,
  loading,
  activeRowId,
  onActiveRowChange,
}: ZombieQueryTableProps) {
  // Sorted by real cost — a query running 1.4M times is only worth acting on if it's
  // actually costing something (Phase 7a Step 2).
  const sortedWithId = useMemo(
    () =>
      [...rows]
        .sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd)
        .map((row) => ({ ...row, id: row.sampleQueryId })),
    [rows]
  );

  const columns = useMemo<DataTableColumnDef<(typeof sortedWithId)[number]>[]>(
    () => [
      { id: "userEmail", header: "User", accessor: (row) => maskEmail(row.userEmail) },
      {
        // Phase 7d: reverted to the plain App Context value only — the doc-id text
        // appended here in Phase 7c is removed now that a dedicated Document ID column
        // exists below (avoids showing the same value twice).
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
        id: "estimatedCostUsd",
        header: "Estimated Cost",
        // Phase 27: the backend now ranks/selects this finding's top 30 by real cost and
        // excludes empirically near-zero-billed tables (Metrics, and Davis's own
        // problem-polling activity — api/lib/billableTable.ts) from that ranking
        // entirely, so a $0 shown here is a genuine zero-scan row, not that exemption.
        accessor: (row) => formatUsd(row.estimatedCostUsd),
        sortType: "number",
        sortAccessor: (row) => row.estimatedCostUsd,
      },
      {
        // Phase 7d: dedicated document column, deliberately built as a structural
        // clone of the "estimatedCostUsd" column immediately above (same declaration
        // shape: id/header/plain-string accessor, no custom `cell`) — the accessor
        // pattern that has proven to render in every round on this page, unlike the
        // custom-`cell` document column from Phases 7a-7c. Real key `documentId`,
        // confirmed against the live payload. Most rows are genuinely ad-hoc automation
        // with no document — shown as "—", not a fabricated value.
        id: "documentId",
        header: "Document ID",
        accessor: (row) => row.documentId || "—",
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
