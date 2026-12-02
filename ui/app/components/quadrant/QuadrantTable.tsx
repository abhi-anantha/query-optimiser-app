import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatUsd } from "../../lib/format";
import { QUADRANT_LABEL, shortLabel } from "./QuadrantMap";
import type { AssetWorkspaceRowWithId } from "../assetWorkspace/AssetWorkspaceTable";
import type { QuadrantLabel } from "../../types/assetWorkspace";

// Quadrant Build Plan Q13b, D12 — a dedicated table for this tab, replacing the
// reused AssetWorkspaceTable (which showed Asset Workspace's own columns, including
// a visibly cut-off "Recommendation-Associated Cost" header that doesn't belong on
// this tab at all). Columns: Asset, Quadrant, Cost, Queries to change, Users —
// accessor-based only (rule #46).
//
// Quadrant Build Plan Q13c, Step 8 — Readiness column removed (hidden everywhere on
// this tab per the user's explicit decision; the backend field itself is untouched
// and still returned, for possible later use — see this phase's own architecture
// note for why: on the reference window most Act Now assets were "Blocked", which
// read as "act now, but you can't" — the quadrant position should drive the action
// on its own).
//
// Q13e, Step 3 — the "#" column (Q13c's top-5 rank, 1-5) is removed entirely, per
// the user's explicit decision to drop rank tags everywhere on this tab. `rankById`
// is gone from this file; it was used nowhere else in the app (confirmed by a
// repo-wide grep before removing it).
//
// Q13e, Step 4 — explicit per-column pixel widths (not `'content'`/`'auto'`
// auto-sizing) so the layout is deterministic and guaranteed not to overflow a
// 1440px viewport, rather than depending on how wide any one real label happens to
// be on a given window. Asset is widest (typical labels fit on one line; a long
// integration name truncates with an ellipsis instead of wrapping — `lineWrap` is
// no longer forced on for this table, so the installed DataTable's own default
// no-wrap/ellipsis cell style applies, confirmed by reading its cell CSS directly).
// Quadrant is sized to its longest real value ("Deprioritise"). Cost/Queries to
// change/Users are narrow and right-aligned via the column def's own `alignment`
// prop (confirmed present on `DataTableAlignmentColumnDef` in the installed types)
// — no custom cell renderer needed for either width or alignment.
//
// Disclosed limitation, not silently assumed to work: a native "show the full name
// on hover" tooltip for a truncated Asset label could NOT be confirmed available
// through this installed DataTable version's accessor-only column API — no `title`
// attribute or built-in tooltip-on-overflow mechanism was found in its own cell-
// rendering source (`DataTableDefaultCell.js`/`DataTableCell.js`), and rule #46
// forbids a custom `cell` renderer that could add one. Truncation-with-ellipsis is
// real and confirmed; the on-hover full name is not.
//
// D10's "same colour in three places" (Q13b) is satisfied for the map and the
// summary cards (both import the same QUADRANT_COLORS from QuadrantMap.tsx) but NOT
// literally coloured here: this codebase's own established rule (#46) is that a
// custom `cell` renderer silently fails to render in the installed DataTable
// version, and no built-in "coloured badge" column type exists to use instead
// (confirmed — no colorAccessor/Badge/Tag column type found in the installed
// @dynatrace/strato-components/tables types). The SAME text label
// (`QUADRANT_LABEL`, imported from QuadrantMap.tsx rather than a second copy) is
// used here instead, so at minimum the wording is identical everywhere — disclosed
// as a real, known limitation rather than silently left unaddressed.

const QUADRANT_SORT_PRIORITY: Record<QuadrantLabel, number> = {
  act_now: 0,
  plan_and_fund: 1,
  quick_win: 2,
  deprioritise: 3,
};

export interface QuadrantTableProps {
  rows: AssetWorkspaceRowWithId[];
  activeRowId: string | null;
  onActiveRowChange: (row: AssetWorkspaceRowWithId | null) => void;
  /** Passed to DataTable `fullHeight` (fill the container; rows scroll inside). */
  fullHeight?: boolean;
}

export function QuadrantTable({ rows, activeRowId, onActiveRowChange, fullHeight }: QuadrantTableProps) {
  const columns = useMemo<DataTableColumnDef<AssetWorkspaceRowWithId>[]>(
    () => [
      {
        id: "asset",
        header: "Asset",
        accessor: (row) => shortLabel(row),
        width: 280,
        minWidth: 160,
      },
      {
        id: "quadrant",
        header: "Quadrant",
        accessor: (row) => (row.quadrant ? QUADRANT_LABEL[row.quadrant] : "—"),
        sortAccessor: (row) => (row.quadrant ? QUADRANT_SORT_PRIORITY[row.quadrant] : 99),
        width: 110,
      },
      {
        id: "cost",
        header: "Cost",
        accessor: (row) => formatUsd(row.actualAssetCostUsd),
        sortType: "number",
        sortAccessor: (row) => row.actualAssetCostUsd,
        width: 100,
        alignment: "right",
      },
      {
        id: "effort",
        header: "Queries to change",
        accessor: (row) => row.effortPatternCount.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.effortPatternCount,
        width: 90,
        alignment: "right",
      },
      {
        id: "users",
        header: "Users",
        accessor: (row) => row.affectedUsers.length.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.affectedUsers.length,
        width: 70,
        alignment: "right",
      },
    ],
    []
  );

  return (
    <DataTable
      data={rows}
      columns={columns}
      sortable
      fullHeight={fullHeight}
      // D12 — default sort: quadrant (Act Now first), then cost descending within it.
      defaultSortBy={[{ id: "quadrant", desc: false }, { id: "cost", desc: true }]}
      rowId={(row) => row.id}
      interactiveRows={{ autoActivate: false }}
      activeRow={activeRowId}
      onActiveRowChange={(id) => {
        onActiveRowChange(rows.find((row) => row.id === id) ?? null);
      }}
    >
      {/* D13 — a real default (10 is in DataTable's own documented pageSizeOptions
          list) instead of an unselected "Select an option" state. The reused
          AssetWorkspaceTable's PAGE_SIZE=5 is NOT in that default list, which is very
          likely the real cause of the reported defect — avoided here deliberately. */}
      <DataTable.Pagination defaultPageSize={10} />
    </DataTable>
  );
}
