import React, { useEffect, useMemo, useRef, useState } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef, DataTableColumnSort } from "@dynatrace/strato-components/tables";
import { Button } from "@dynatrace/strato-components/buttons";
import { Tooltip } from "@dynatrace/strato-components/overlays";
import { DownloadIcon } from "@dynatrace/strato-icons";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { formatUsd } from "../../lib/format";
import type { QueryItem } from "../../lib/queriesModel";
import type { QuerySaving } from "../../lib/querySavings";
import { assetDisplayLabel, assetDisplayTitle, type DocumentLabels } from "../../lib/privateAssetLabel";
import { downloadCsv, fileNameTime, toCsv } from "../../lib/csvExport";
import { TYPE } from "../../lib/typography";

// R7b-2 — the Queries tab's one table: every billed query in scope (api/queriesBilled).
// Every column has an accessor (sorting reads it); Query and Asset add a `cell` over that
// same accessor value only to draw the one-line monospace preview with its hover title, and
// the asset name (document link) above its type badge.
// Round 3 (2026-11-02): the CSV is our own export (lib/csvExport.ts), not Strato's built-in
// DataTable download: the filtered rows (`rows`) in the table's current sort order, every
// row (not one page), with the columns of EXPORT_HEADER whatever columns are shown. Same
// button (download icon, "Download table data") at the same place (top right, above the
// header; DataTable.TableActions, as the toolbar sat there), but it downloads at once
// instead of opening the All / Page / Selected menu.

const PAGE_SIZE = 25;
const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
const DEFAULT_SORT: DataTableColumnSort[] = [{ id: "billedCost", desc: true }];
const DOWNLOAD_LABEL = "Download table data";
const EXPORT_HEADER = [
  "Query",
  "Asset",
  "Asset ID",
  "Asset type",
  "Table",
  "User",
  "Executions",
  "Billed GiB",
  "Billed cost",
  "Estimated saving",
] as const;
const NO_TEXT = "No query text (execution not found)";

/** Billed GiB, unitless (the header names the unit): two decimals, three below 1 GiB so a
 * small row does not read as 0. */
export function formatBilledGiB(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: value < 1 ? 3 : 2 });
}

/** The query column's value: the 200-character preview, "…" when the API cut it. */
function queryPreview(row: QueryItem): string {
  if (row.queryText === null) return "";
  return row.queryTextTruncated ? `${row.queryText}…` : row.queryText;
}

// A custom cell sits in a flex row aligned to the top, with no inline padding: center it
// and give it the default cells' 12px padding (L32).
const CELL_ROOT_STYLE: React.CSSProperties = {
  alignSelf: "center",
  boxSizing: "border-box",
  width: "100%",
  minWidth: 0,
  padding: "0 12px",
};

const QUERY_CELL_STYLE: React.CSSProperties = {
  ...CELL_ROOT_STYLE,
  display: "block",
  ...TYPE.codeSmall,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

const ELLIPSIS_STYLE: React.CSSProperties = {
  display: "block",
  minWidth: 0,
  maxWidth: "100%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

// Two lines inside the row: the name (Strato base text) over a small subdued badge (Strato small text).
const ASSET_NAME_STYLE: React.CSSProperties = ELLIPSIS_STYLE;
const BADGE_STYLE: React.CSSProperties = {
  alignSelf: "flex-start",
  padding: "0 4px",
  borderRadius: 3,
  border: `1px solid ${Colors.Border.Neutral.Default}`,
  ...TYPE.small,
  color: Colors.Text.Neutral.Subdued,
  whiteSpace: "nowrap",
};

type ColumnId = "query" | "asset" | "table" | "user" | "executions" | "billedGiB" | "billedCost" | "saving";

const MIN_WIDTH: Record<ColumnId, number> = {
  query: 190,
  asset: 170,
  table: 70,
  user: 120,
  // Header text plus the sort arrow fit unclipped.
  executions: 110,
  billedGiB: 100,
  billedCost: 130,
  saving: 115,
};

/** Hidden first when the width does not hold every column; Billed cost is never hidden. */
const HIDE_ORDER: ColumnId[] = ["table", "executions", "billedGiB", "saving"];

/** The column visibility for a table `width` px wide: Table and Executions are hidden while
 * the details panel is open, then Table, Executions and Billed GiB in that order while the
 * visible columns' minimum widths do not fit, so Billed cost always shows. */
function visibilityFor(width: number, panelOpen: boolean): Record<string, boolean> {
  const hidden = new Set<ColumnId>(panelOpen ? ["table", "executions"] : []);
  const required = () =>
    (Object.keys(MIN_WIDTH) as ColumnId[]).filter((id) => !hidden.has(id)).reduce((s, id) => s + MIN_WIDTH[id], 0);
  for (const id of HIDE_ORDER) {
    if (width <= 0 || required() <= width) break;
    hidden.add(id);
  }
  return Object.fromEntries(HIDE_ORDER.map((id) => [id, !hidden.has(id)]));
}

export interface QueriesTableProps {
  rows: QueryItem[];
  estimates?: Map<string, QuerySaving>;
  estimatesPending: boolean;
  requestEstimates: () => void;
  loading: boolean;
  activeRowId: string | null;
  onActiveRowChange: (row: QueryItem | null) => void;
  /** The details panel is open: Table and Executions are hidden (the CSV keeps every column). */
  panelOpen: boolean;
  /** Document labels: a private document shows "Private Dashboard 80e5cbcb…", an accessible
   * one with a name "<name> Dashboard"; the hover title has the full label and id. The Asset
   * sort key and the CSV Asset are the shown label (the CSV adds Asset ID); the facets
   * still match the asset id. */
  documentLabels?: DocumentLabels;
  /** The queriesBilled window, for the CSV file name. */
  exportWindow: { from: string; to: string };
}

type SortValue = string | number;
/** The sort value of each column (= its accessor / sortAccessor) and its Strato sort type. */
type SortKeys = Record<ColumnId, { value: (row: QueryItem) => SortValue; type: "text" | "number" }>;

/** Strato's own comparison (features/Sorting/compare-functions.js): "text" = lower-cased
 * plain compare; "number" = numeric compare. */
function compareValues(a: SortValue, b: SortValue, type: "text" | "number"): number {
  const x = type === "number" && typeof a === "number" ? a : String(a).toLowerCase();
  const y = type === "number" && typeof b === "number" ? b : String(b).toLowerCase();
  return x === y ? 0 : x > y ? 1 : -1;
}

/** `rows` in the table's order for `sortBy`, as Strato's sorted row model does: each sort
 * entry in turn (desc flips it), ties in their original order. */
function sortLikeTable(rows: QueryItem[], sortBy: DataTableColumnSort[], keys: SortKeys): QueryItem[] {
  const entries = sortBy.filter((e): e is DataTableColumnSort & { id: ColumnId } => e.id in keys);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const entry of entries) {
        const key = keys[entry.id];
        const result = compareValues(key.value(a.row), key.value(b.row), key.type);
        if (result !== 0) return entry.desc ? -result : result;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}

export function QueriesTable({
  rows,
  estimates,
  estimatesPending,
  requestEstimates,
  loading,
  activeRowId,
  onActiveRowChange,
  panelOpen,
  documentLabels,
  exportWindow,
}: QueriesTableProps) {
  // Round 3: controlled (and kept here for the table's lifetime, as Strato kept it before),
  // so the CSV can follow the same order.
  const [sortBy, setSortBy] = useState<DataTableColumnSort[]>(DEFAULT_SORT);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => setWidth(Math.floor(entries[0].contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // A couple of px for the grid's own border.
  const columnVisibility = useMemo(() => visibilityFor(width - 4, panelOpen), [width, panelOpen]);

  // Document labels: the sort keys and columns are rebuilt only when a new private id or
  // name arrives (useDocumentAccess keeps the object's identity otherwise), never with new
  // data, so the table keeps its state (installed Strato 3.13.2 DataTable): sorting is
  // controlled here (above); the page index is reset only by an effect on `data`
  // (DataTable.js) and Strato's own sorted row model has no auto-reset; the active row is
  // controlled here and cleared only on a `data` change (useRowInteractivity.js). The
  // columns must change so the Asset sort follows the new labels (the sorted row model is
  // memoised on the sort state and the core rows, which depend on data + columns).
  const sortKeys = useMemo<SortKeys>(
    () => ({
      query: { value: queryPreview, type: "text" },
      asset: { value: (row) => assetDisplayLabel(row, row.assetName, documentLabels), type: "text" },
      table: { value: (row) => row.table ?? "—", type: "text" },
      user: { value: (row) => row.user || "—", type: "text" },
      executions: { value: (row) => row.executions, type: "number" },
      billedGiB: { value: (row) => row.billedGiB, type: "number" },
        billedCost: { value: (row) => row.billedCost, type: "number" },
        saving: { value: (row) => estimates?.get(row.id)?.usd ?? -1, type: "number" },
    }),
    [documentLabels, estimates]
  );

  const exportCsv = () => {
    const ordered = sortLikeTable(rows, sortBy, sortKeys);
    const csv = toCsv(
      EXPORT_HEADER,
      ordered.map((row) => [
        queryPreview(row),
        sortKeys.asset.value(row),
        row.assetId,
        row.assetType,
        row.table ?? "",
        row.user,
        row.executions,
        row.billedGiB,
        row.billedCost,
        estimates?.get(row.id)?.usd ?? "",
      ])
    );
    downloadCsv(csv, `explore-billed-queries-${fileNameTime(exportWindow.from)}-${fileNameTime(exportWindow.to)}.csv`);
  };

  const columns = useMemo<DataTableColumnDef<QueryItem>[]>(() => {
    const assetName = (row: QueryItem) => String(sortKeys.asset.value(row));
    return [
      {
        id: "query",
        header: "Query",
        accessor: queryPreview,
        width: "3fr",
        minWidth: MIN_WIDTH.query,
        cell: ({ value }) => {
          const text = String(value ?? "");
          return text ? (
            <span title={text} style={QUERY_CELL_STYLE}>
              {text.replace(/\s+/g, " ")}
            </span>
          ) : (
            <span style={{ ...CELL_ROOT_STYLE, color: Colors.Text.Neutral.Subdued }}>{NO_TEXT}</span>
          );
        },
      },
      {
        id: "asset",
        header: "Asset",
        // The shown label (name, Private label or id): sorting follows it.
        accessor: assetName,
        width: "2fr",
        minWidth: MIN_WIDTH.asset,
        cell: ({ rowData }) => (
          <span
            style={{ ...CELL_ROOT_STYLE, display: "flex", flexDirection: "column", gap: 2 }}
            title={assetDisplayTitle(rowData, documentLabels) ?? `${rowData.assetName} (${rowData.assetType})`}
          >
            {rowData.deepLink ? (
              <a
                href={rowData.deepLink}
                target="_blank"
                rel="noopener noreferrer"
                style={ASSET_NAME_STYLE}
                onClick={(e) => e.stopPropagation()}
              >
                {assetName(rowData)}
              </a>
            ) : (
              <span style={ASSET_NAME_STYLE}>{assetName(rowData)}</span>
            )}
            <span style={BADGE_STYLE}>{rowData.assetType}</span>
          </span>
        ),
      },
      { id: "table", header: "Table", accessor: (row) => String(sortKeys.table.value(row)), width: "1fr", minWidth: MIN_WIDTH.table },
      { id: "user", header: "User", accessor: (row) => String(sortKeys.user.value(row)), width: "1.4fr", minWidth: MIN_WIDTH.user },
      {
        id: "executions",
        header: "Executions",
        accessor: (row) => row.executions.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.executions,
        alignment: "right",
        width: "0.8fr",
        minWidth: MIN_WIDTH.executions,
      },
      {
        id: "billedGiB",
        header: "Billed GiB",
        accessor: (row) => formatBilledGiB(row.billedGiB),
        sortType: "number",
        sortAccessor: (row) => row.billedGiB,
        alignment: "right",
        width: "0.8fr",
        minWidth: MIN_WIDTH.billedGiB,
      },
      {
        id: "saving", header: "Est. saving", accessor: (row) => { const s = estimates?.get(row.id); return s ? formatUsd(s.usd) : "—"; },
        sortAccessor: (row) => Number(sortKeys.saving.value(row)), sortType: "number", alignment: "right", minWidth: MIN_WIDTH.saving, width: "0.8fr",
        cell: ({ rowData, value }) => <span title={estimates?.get(rowData.id)?.explanation ?? "No estimate for this query in the displayed window."}>{String(value)}</span>,
      },
      {
        id: "billedCost",
        header: "Billed cost",
        accessor: (row) => formatUsd(row.billedCost),
        sortType: "number",
        sortAccessor: (row) => row.billedCost,
        alignment: "right",
        width: "0.8fr",
        minWidth: MIN_WIDTH.billedCost,
      },
    ];
  }, [sortKeys, documentLabels, estimates]);

  return (
    <div ref={wrapperRef} style={{ minWidth: 0 }}>
      <DataTable
        data={rows}
        columns={columns}
        sortable
        sortBy={sortBy}
        onSortByChange={setSortBy}
        columnVisibility={columnVisibility}
        loading={loading}
        rowId={(row) => row.id}
        // Bug #5: autoActivate:false, or closing the panel re-focuses the row and reopens it.
        interactiveRows={{ autoActivate: false }}
        activeRow={activeRowId}
        onActiveRowChange={(id) => onActiveRowChange(rows.find((row) => row.id === id) ?? null)}
      >
        {/* Round 3: own CSV export, at the place of the former toolbar download button. */}
        <DataTable.TableActions style={{ justifyContent: "flex-end" }}>
          {!estimates && <Button disabled={estimatesPending} onClick={requestEstimates}>{estimatesPending ? "Loading estimates…" : "Load saving estimates"}</Button>}
          <Tooltip text={DOWNLOAD_LABEL}>
            <Button variant="default" aria-label={DOWNLOAD_LABEL} onClick={exportCsv}>
              <Button.Prefix>
                <DownloadIcon />
              </Button.Prefix>
            </Button>
          </Tooltip>
        </DataTable.TableActions>
        <DataTable.Pagination defaultPageSize={PAGE_SIZE} pageSizeOptions={PAGE_SIZE_OPTIONS} />
      </DataTable>
    </div>
  );
}
