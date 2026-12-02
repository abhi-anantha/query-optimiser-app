import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import type { TrueDuplicateRow } from "../../types/recommendations";

const PAGE_SIZE = 5;

function truncate(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength)}…` : singleLine;
}

export type TrueDuplicateRowWithId = TrueDuplicateRow & { id: string };

export interface TrueDuplicateTableProps {
  rows: TrueDuplicateRow[];
  loading: boolean;
  activeRowId: string | null;
  onActiveRowChange: (row: TrueDuplicateRowWithId | null) => void;
}

// The docIdCount vs userCount distinction is the single most important governance rule
// in this build: multiple USERS running the same normalized query is fine (a shared
// utility asset) — it's only a real duplicate when multiple DOCUMENTS independently
// contain it. Made visually explicit here via a color-coded Finding chip plus the two
// counts shown side by side as their own columns, rather than folded into one number.
export function TrueDuplicateTable({
  rows,
  loading,
  activeRowId,
  onActiveRowChange,
}: TrueDuplicateTableProps) {
  // Sorted by real cost, not raw execution count — the whole point of the cost column
  // (Phase 7a enrichment) is to rule out cheap/free duplicates (timeseries/metrics
  // queries are real $0 here, per the confirmed billing rule) in favor of costly ones.
  const sortedWithId = useMemo(
    () =>
      [...rows]
        .sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd)
        .map((row, index) => ({ ...row, id: `${row.normalizedQuery}-${index}` })),
    [rows]
  );

  const columns = useMemo<DataTableColumnDef<(typeof sortedWithId)[number]>[]>(
    () => [
      {
        // Q20-D: a plain accessor (was a custom-`cell` Chip, which — like every
        // `cell`-based column on this page, see the Phase 7d note below — never rendered,
        // so the True Duplicate / Shared Asset OK distinction was not visible at all).
        id: "findingType",
        header: "Finding",
        accessor: (row) => (row.findingType === "TRUE_DUPLICATE" ? "True Duplicate" : "Shared Asset OK"),
      },
      {
        // Phase 7d: restored to a plain accessor, exactly as it was before the Phase
        // 7c fallback appended doc-id text via a custom `cell`. That change was a real
        // regression — see the Phase 7d note on the pattern across every column on this
        // page: every `accessor`-based column has rendered in every round; every
        // `cell`-based (custom-JSX) column has not. The document IDs now have their own
        // dedicated column below, built the same accessor-based way.
        id: "normalizedQuery",
        header: "Normalized Query",
        accessor: (row) => truncate(row.normalizedQuery, 90),
      },
      {
        // Requested directly by the user: a real App Context column, placed right
        // after Normalized Query.
        id: "applicationContext",
        header: "App Context",
        accessor: (row) => row.applicationContext || "—",
      },
      {
        id: "userCount",
        header: "Users",
        accessor: "userCount",
        sortType: "number",
      },
      {
        id: "docIdCount",
        header: "Documents",
        // The deciding field. Q20-D: a plain accessor (the former bold custom `cell`
        // never rendered — same Phase 7d pattern as the Finding column above).
        accessor: (row) => row.docIdCount.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.docIdCount,
      },
      {
        id: "execCount",
        header: "Executions",
        accessor: (row) => row.execCount.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.execCount,
      },
      {
        id: "table",
        header: "Table",
        accessor: (row) => row.table || "—",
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
        // Metrics/timeseries queries are billed as "Included in Ingest & Process" — a
        // real $0 here is correct, not a missing value (Technical Gotchas).
        accessor: (row) => formatUsd(row.estimatedCostUsd),
        sortType: "number",
        sortAccessor: (row) => row.estimatedCostUsd,
      },
      {
        // Phase 7d: dedicated document column, deliberately built as a structural
        // clone of the "estimatedCostUsd" column immediately above (same declaration
        // shape: id/header/plain-string accessor, no custom `cell`) — the accessor
        // pattern that has proven to render in every round on this page, unlike the
        // custom-`cell` document columns from Phases 7a-7c which never did. A True
        // Duplicate can span multiple documents, so this column lists all of them as a
        // single comma-joined string (real key `distinctDocIds`, confirmed against the
        // live payload). Plain text, not deep-linked — the `<a>`/`.map()` pattern was
        // part of what didn't render before and isn't reused here.
        id: "documentIds",
        header: "Document IDs",
        // Q20-D2: sorted, so the same row lists its documents in the same order every run.
        accessor: (row) => [...row.distinctDocIds].sort().join(", ") || "—",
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
