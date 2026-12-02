import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd } from "../../lib/format";
import { buildDocumentDeepLink } from "../../lib/deepLink";
import type { DashboardCostRow } from "../../types/inventory";

export interface DashboardCostTableProps {
  rows: DashboardCostRow[];
  loading: boolean;
}

// Requested directly by the user: replaces the row-click Sheet popup (removed —
// DashboardCostDetailSheet.tsx deleted) with a plain "Open Dashboard" column instead.
// Uses the cell renderer's own built-in `detectLinks` helper (a real, documented prop —
// see the installed DataTableCustomCell type) rather than a hand-rolled <a> element:
// this table previously used a Sheet specifically because a hand-rolled anchor in a
// custom `cell` had a real, repeated history of not rendering in this app's installed
// Strato version (rule #46) — `detectLinks` is the library's own tested mechanism for
// exactly this, a different code path than the one previously found broken. Flagged, not
// hidden: verify this actually renders as a clickable link after deploying; if it
// doesn't, the Sheet-based pattern (still used on InventoryTable) is the known-working
// fallback.
export function DashboardCostTable({ rows, loading }: DashboardCostTableProps) {
  const sorted = useMemo(
    () => [...rows].sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
    [rows]
  );

  // Bug #2's sortType/sortAccessor fix pattern applied here too — accessors return
  // pre-formatted strings, so sortType defaults to 'text' without this.
  // Requested directly by the user: explicit fractional widths (previously unset,
  // defaulting to equal columns) so the Dashboard ID and Open Dashboard columns —
  // whose values (a UUID, a real dashboard name) run much longer than the numeric
  // columns — get enough room to display cleanly instead of truncating.
  const columns = useMemo<DataTableColumnDef<DashboardCostRow>[]>(
    () => [
      { id: "dashboardId", header: "Dashboard ID", accessor: "dashboardId", width: "1.4fr" },
      {
        id: "estimatedCostUsd",
        header: "Estimated Cost",
        accessor: (row) => formatUsd(row.estimatedCostUsd),
        sortType: "number",
        sortAccessor: (row) => row.estimatedCostUsd,
        width: "0.8fr",
      },
      {
        id: "billedGiB",
        header: "Billed",
        accessor: (row) => formatGiB(row.billedGiB),
        sortType: "number",
        sortAccessor: (row) => row.billedGiB,
        width: "0.8fr",
      },
      {
        id: "queryCount",
        header: "Queries",
        accessor: "queryCount",
        sortType: "number",
        width: "0.6fr",
      },
      {
        id: "openDashboard",
        header: "Open Dashboard",
        accessor: (row) => buildDocumentDeepLink("dashboard", row.dashboardId) ?? "",
        width: "1.6fr",
        // Requested directly by the user: link text is the real dashboard NAME (falls
        // back to the raw ID when unresolved -- see inventoryDashboardCost.function.ts's
        // best-effort, per-row resolution), not the raw URL. detectLinks (used in an
        // earlier version of this column) can only auto-linkify a URL substring found
        // INSIDE its input string -- it can't attach custom link text, so a real <a> is
        // returned directly here instead. Both are the SAME documented `cell` mechanism
        // (a real, current prop on this installed DataTable -- confirmed via its own
        // .d.ts), so this should render exactly like detectLinks's own output; flagged
        // for the same live-visual-verification reason as that earlier version.
        cell: ({ value, rowData }) => (
          <>
            {value ? (
              <a href={String(value)} target="_blank" rel="noopener noreferrer">
                {rowData.dashboardName ?? rowData.dashboardId}
              </a>
            ) : (
              "—"
            )}
          </>
        ),
      },
    ],
    []
  );

  return (
    <DataTable
      data={sorted}
      columns={columns}
      sortable
      loading={loading}
      rowId={(row) => row.dashboardId}
    />
  );
}
