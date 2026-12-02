import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import { clubbedAssetLabel } from "../../lib/assetLabels";
import { displayedExecutions } from "../../lib/zeroFindingReason";
import type { AssetWorkspaceRow } from "../../types/assetWorkspace";

export type AssetWorkspaceRowWithId = AssetWorkspaceRow & { id: string };

// Matches the Recommendations tab's own tables (e.g. TrueDuplicateTable.tsx) — same
// default page size, per explicit user request for visual consistency across the two
// related tabs.
const PAGE_SIZE = 5;

export interface AssetWorkspaceTableProps {
  rows: AssetWorkspaceRow[];
  loading: boolean;
  /** Phase 27d, Part B2: true while the real cost census hasn't loaded yet (the fast,
   * finding-only data is being shown). Distinct from `loading` — the table itself has
   * real rows and is interactive; only the two cost columns are still pending. Neither
   * `$0` nor `—` is used here, since both already mean something specific in this app
   * (near-zero-billed, and "not measurable for this asset type" respectively). */
  costLoading?: boolean;
  /** Phase 27e, Part A/B — real, live-confirmed root cause: for any asset type the real
   * cost census also measures (Dashboard, Notebook, Query API / Integration), the
   * census independently contributes MORE real users and a real total execution count
   * on top of what the finding-scoped fast path alone sees (live-confirmed: one real
   * row's Affected Users went 6 -> 89, Executions 826 -> 12,662 purely because the
   * census's own broader real measurement arrived — not a bug in either number, but two
   * genuinely different real populations: finding-matched activity only, vs. total real
   * activity for that identity). Showing the fast, finding-scoped count for these two
   * columns during load would show a real number the user would then watch silently
   * change by an order of magnitude — so while `costLoading` is true AND this asset
   * type has census coverage, Affected Users and Executions show the SAME loading
   * indicator as the cost columns, not a real-but-incomplete number. Asset types with no
   * census coverage (Davis Anomaly Detector, Workflow) never diverge this way — their
   * fast-path counts are already final — so this only applies when both are true. */
  hasCensusCoverage?: boolean;
  activeRowId: string | null;
  onActiveRowChange: (row: AssetWorkspaceRowWithId | null) => void;
}

const COST_LOADING_TEXT = "Loading…";

// Same accessor-only column pattern as every other table in this app (rule #46 — a
// custom `cell` renderer has a real, repeated history of silently failing to render in
// this app's installed Strato version). Phase 21: this component is now rendered once
// PER real asset type (AssetWorkspace.tsx splits the rows before passing them in), so
// Phase 18's "pin not-attributable rows to the bottom" concern no longer applies here —
// each instance's rows are already one uniform type and arrive pre-sorted by cost
// descending from the backend; no `defaultSortBy` override needed. `sortable` still
// lets the user explicitly re-sort by any column.
//
// Phase 23, Part C1 (explicit user decision): removed 3 columns from every list table —
// "Asset Type" (redundant: each table instance already sits under its own type
// heading in AssetWorkspace.tsx), "Affected Tiles" (a dashboard-specific concept that
// doesn't belong in a common list schema — real tile evidence is still shown in the
// Dashboard detail panel, just not in the primary list), and "Status" (the zero-finding
// message is now what SEPARATES the primary/secondary sections themselves — see
// AssetWorkspace.tsx's own split — so restating it as a text column here was verbose
// and redundant). This also means `assetType` is no longer needed as a prop.
//
// Phase 22 (Part C2 — honest cost labels): "Actual Asset Cost" (real, from
// api/lib/documentCostCensus.ts's billing-event measurement; "—" when hasActualCost is
// false, i.e. for the 3 non-document asset types, per Part C3's "label honestly rather
// than pretend it's equivalent" rule) and "Recommendation-Associated Cost" (the old
// finding-summed figure, kept and relabeled, never presented under the "Actual" heading
// since a query can appear in >1 finding type and inflate it) remain two separate
// columns, never combined.
export function AssetWorkspaceTable({
  rows,
  loading,
  costLoading,
  hasCensusCoverage,
  activeRowId,
  onActiveRowChange,
}: AssetWorkspaceTableProps) {
  const valuesPending = Boolean(costLoading && hasCensusCoverage);
  const rowsWithId = useMemo<AssetWorkspaceRowWithId[]>(
    () => rows.map((row) => ({ ...row, id: row.documentId || `not-attributable:${row.sourceContext}` })),
    [rows]
  );

  const columns = useMemo<DataTableColumnDef<AssetWorkspaceRowWithId>[]>(
    () => [
      {
        id: "documentId",
        header: "Asset ID",
        // Phase 26c, Part B2: a "Query API / Integration" row now shows its own real,
        // resolved identity (e.g. "dtctl CLI", "Unattributed query activity") rather
        // than the generic "(aggregate — not a single document)" label every such row
        // used to share regardless of what it actually was — Davis Anomaly Detector and
        // Workflow are each still a single, self-evident row from assetType alone, so
        // their raw sourceContext (an internal field name) isn't repeated in the label.
        // Q20-B (D1): the clubbed Davis / Workflows assets and the unattributed Query
        // API remainder show their short names, the same as on the Quadrant.
        accessor: (row) =>
          row.isNotAttributable
            ? clubbedAssetLabel(row.sourceContext) ??
              (row.assetType === "Query API / Integration"
                ? `${row.assetType}: ${row.sourceContext}`
                : `${row.assetType} (aggregate — not a single document)`)
            : row.documentId,
      },
      {
        id: "recommendationCount",
        header: "Recommendation Count",
        accessor: (row) => row.recommendationCount.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.recommendationCount,
      },
      {
        id: "affectedUsers",
        header: "Affected Users",
        // Phase 27e: the real census-measured user count is only ever >= the
        // finding-scoped one (see this component's own hasCensusCoverage comment) — show
        // the loading indicator rather than the smaller real interim number.
        accessor: (row) => (valuesPending ? COST_LOADING_TEXT : row.affectedUsers.length.toLocaleString("en-US")),
        sortType: "number",
        sortAccessor: (row) => row.affectedUsers.length,
      },
      {
        id: "executions",
        header: "Executions",
        // Real, billing-event-measured execution count when available (document-backed
        // assets); falls back to the finding-associated sum otherwise — still a single,
        // real activity count, never a blend of both for the same row. Phase 27e: shown
        // as the loading indicator while pending, for the same real reason as Affected
        // Users above — the value this column will show can jump by an order of
        // magnitude once hasActualCost flips true.
        accessor: (row) =>
          valuesPending ? COST_LOADING_TEXT : displayedExecutions(row).toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => displayedExecutions(row),
      },
      {
        id: "billedGiB",
        header: "Billed GiB",
        accessor: (row) => (costLoading ? COST_LOADING_TEXT : row.hasActualCost ? formatGiB(row.actualBilledGiB) : "—"),
        sortType: "number",
        sortAccessor: (row) => (row.hasActualCost ? row.actualBilledGiB : -1),
      },
      {
        id: "actualAssetCost",
        header: "Actual Asset Cost",
        // Phase 27d, Part C4: costIncomplete rows get a real, individually-identifiable
        // "(Incomplete)" suffix — a plain accessor-safe string, not a custom cell (rule
        // #46) — so a real but partial figure is never presented as if it were complete.
        accessor: (row) =>
          costLoading
            ? COST_LOADING_TEXT
            : row.hasActualCost
              ? `${formatUsd(row.actualAssetCostUsd)}${row.costIncomplete ? " (Incomplete)" : ""}`
              : "—",
        sortType: "number",
        sortAccessor: (row) => (row.hasActualCost ? row.actualAssetCostUsd : -1),
      },
      {
        id: "recommendationAssociatedCost",
        header: "Recommendation-Associated Cost",
        accessor: (row) => formatUsd(row.recommendationAssociatedCostUsd),
        sortType: "number",
        sortAccessor: (row) => row.recommendationAssociatedCostUsd,
      },
    ],
    [costLoading, valuesPending]
  );

  return (
    <DataTable
      data={rowsWithId}
      columns={columns}
      sortable
      loading={loading}
      rowId={(row) => row.id}
      // Bug #5's hard-won lesson (re-confirmed here per Phase 17's explicit ask):
      // autoActivate:false is required or a row can silently re-open its own detail
      // panel right after being dismissed.
      interactiveRows={{ autoActivate: false }}
      activeRow={activeRowId}
      onActiveRowChange={(id) => {
        onActiveRowChange(rowsWithId.find((row) => row.id === id) ?? null);
      }}
      defaultLineWrap
    >
      <DataTable.Pagination defaultPageSize={PAGE_SIZE} />
    </DataTable>
  );
}
