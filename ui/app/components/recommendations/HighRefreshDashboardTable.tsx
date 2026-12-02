import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { maskEmail } from "../../lib/format";
import type { HighRefreshDashboardRow } from "../../types/recommendations";

const PAGE_SIZE = 5;

function truncate(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength)}…` : singleLine;
}

export type HighRefreshDashboardRowWithId = HighRefreshDashboardRow & { id: string };

export interface HighRefreshDashboardTableProps {
  rows: HighRefreshDashboardRow[];
  loading: boolean;
  activeRowId: string | null;
  onActiveRowChange: (row: HighRefreshDashboardRowWithId | null) => void;
}

// distinctUsers here is already flattened/deduplicated by the backend (Phase 6 fix for
// the real Master Notebook nested-collectDistinct bug) — userCount is a real distinct
// user count, not a window-group count. documentId was added in Phase 7a via takeFirst
// (not collectDistinct) at both summarize levels, deliberately avoiding the same
// nested-array trap for the new field — confirmed live that all 30 rows carry a real
// document id, as expected for a dashboard-scoped finding.
//
// Phase 7d: the dedicated Document ID column is back (see below), built as a plain-
// accessor clone of the "Total Executions" column, which is the shape confirmed to
// render across every round on this page. See build plan Phase 7d notes for the full
// history (Phases 7a-7c's custom-`cell` document column never rendered; the plain-text
// fallback folded into this table's DQL column in 7c is now reverted).
//
// High-Refresh Dashboard regrouping phase — one row per real DASHBOARD now (the
// backend groups by documentId and nests every one of that dashboard's own flagged
// queries under `queries`), not one row per flagged query. The "Dashboard Query (DQL)"
// column is replaced with "Flagged Queries" (a count); the removed per-row query text
// is still fully available, per query, in the detail panel once a dashboard row is
// opened (see RecommendationsGovernance.tsx's own "highRefresh" case).
export function HighRefreshDashboardTable({
  rows,
  loading,
  activeRowId,
  onActiveRowChange,
}: HighRefreshDashboardTableProps) {
  const sortedWithId = useMemo(
    () =>
      [...rows]
        .sort((a, b) => b.totalExecutions - a.totalExecutions)
        .map((row, index) => ({ ...row, id: row.documentId || `__no_document_id__${index}` })),
    [rows]
  );

  const columns = useMemo<DataTableColumnDef<(typeof sortedWithId)[number]>[]>(
    () => [
      {
        // Phase 7d: dedicated document column, deliberately built as a structural
        // clone of the "totalExecutions" column immediately below (same declaration
        // shape: id/header/plain-string accessor, no custom `cell`) — the accessor
        // pattern that has proven to render in every round on this page, unlike the
        // custom-`cell` document column from Phases 7a-7c. Real key `documentId`,
        // confirmed against the live payload — all 30 rows carry a real value here
        // (dashboard-scoped finding).
        id: "documentId",
        header: "Document ID",
        accessor: (row) => row.documentId || "—",
      },
      {
        id: "queryCount",
        header: "Flagged Queries",
        accessor: (row) => row.queries.length.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.queries.length,
      },
      {
        id: "totalExecutions",
        header: "Total Executions",
        accessor: (row) => row.totalExecutions.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.totalExecutions,
      },
      {
        id: "windowsFlagged",
        header: "30-min Windows ≥25 Execs",
        accessor: "windowsFlagged",
        sortType: "number",
      },
      {
        id: "userCount",
        header: "Distinct Users",
        accessor: "userCount",
        sortType: "number",
      },
      {
        // Requested directly by the user: distinguishes one catastrophic burst from a
        // sustained pattern of moderate ones (both can produce the same totalExecutions).
        id: "burstDensity",
        header: "Avg Execs / Flagged Window",
        accessor: (row) => row.burstDensity.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.burstDensity,
      },
      {
        id: "distinctUsers",
        header: "Users",
        accessor: (row) => truncate(row.distinctUsers.map(maskEmail).join(", "), 70) || "—",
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
