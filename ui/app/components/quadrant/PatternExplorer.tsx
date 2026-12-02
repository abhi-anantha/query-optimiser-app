import React, { useMemo } from "react";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatUsd } from "../../lib/format";
import { assetDisplayLabel } from "../../lib/privateAssetLabel";
import type { DocumentLabels } from "../../lib/privateAssetLabel";
import { FINDING_TYPE_LABEL, shortLabel } from "./QuadrantMap";
import type { FindingTypeKey } from "./QuadrantMap";
import { QuadrantTag } from "./QuadrantTag";
import type { AssetWorkspaceRowWithId } from "../assetWorkspace/AssetWorkspaceTable";

// Overview's Pattern Explorer: one row per asset that matches at least one finding
// pattern, with how many of the five patterns it matches. Explore lists billed queries;
// this lists the assets to fix, so the busiest ones (most patterns, most cost) rise to
// the top. Selecting a row opens the asset's details, whose Findings tab names the
// patterns. Effort is the number of distinct queries to change, as on the map.

const PATTERN_KEYS = Object.keys(FINDING_TYPE_LABEL) as FindingTypeKey[];

/** How many of the five finding patterns the asset matches. */
export function patternCount(row: Pick<AssetWorkspaceRowWithId, "byType">): number {
  return PATTERN_KEYS.filter((key) => row.byType[key] > 0).length;
}

/** The names of the patterns the asset matches, in display order. */
export function patternNames(row: Pick<AssetWorkspaceRowWithId, "byType">): string {
  return PATTERN_KEYS.filter((key) => row.byType[key] > 0)
    .map((key) => FINDING_TYPE_LABEL[key])
    .join(", ");
}

export interface PatternExplorerProps {
  /** Every asset row; the ones matching no pattern are left out. */
  rows: AssetWorkspaceRowWithId[];
  activeRowId: string | null;
  onActiveRowChange: (row: AssetWorkspaceRowWithId | null) => void;
  documentLabels?: DocumentLabels;
  fullHeight?: boolean;
}

export function PatternExplorer({ rows, activeRowId, onActiveRowChange, documentLabels, fullHeight }: PatternExplorerProps) {
  const data = useMemo(() => rows.filter((row) => patternCount(row) > 0), [rows]);
  const columns = useMemo<DataTableColumnDef<AssetWorkspaceRowWithId>[]>(
    () => [
      {
        id: "asset",
        header: "Asset",
        accessor: (row) => assetDisplayLabel(row, shortLabel(row), documentLabels),
        width: "2fr",
        minWidth: 160,
      },
      { id: "type", header: "Type", accessor: (row) => row.assetType, width: "1fr", minWidth: 110 },
      {
        id: "quadrant",
        header: "Quadrant",
        accessor: (row) => row.quadrant ?? "",
        sortAccessor: (row) => ["act_now", "quick_win", "plan_and_fund", "deprioritise"].indexOf(row.quadrant ?? "") + 1 || 99,
        cell: ({ rowData }) => <QuadrantTag quadrant={rowData.quadrant} />,
        width: 130,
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
        id: "savings", header: "Est. saving", accessor: (row) => formatUsd(row.estimatedSavingsUsd ?? 0),
        sortAccessor: (row) => row.estimatedSavingsUsd ?? 0, sortType: "number", alignment: "right", width: 110,
      },
      {
        id: "patterns",
        header: "Patterns",
        accessor: (row) => `${patternCount(row)} of ${PATTERN_KEYS.length}`,
        sortType: "number",
        sortAccessor: (row) => patternCount(row),
        width: 120,
        alignment: "right",
      },
      {
        id: "effort",
        header: "Effort",
        accessor: (row) => row.effortPatternCount.toLocaleString("en-US"),
        sortType: "number",
        sortAccessor: (row) => row.effortPatternCount,
        width: 80,
        alignment: "right",
      },
    ],
    [documentLabels]
  );

  return (
    <DataTable
      data={data}
      columns={columns}
      sortable
      fullHeight={fullHeight}
      defaultSortBy={[{ id: "patterns", desc: true }, { id: "cost", desc: true }]}
      rowId={(row) => row.id}
      interactiveRows={{ autoActivate: false }}
      activeRow={activeRowId}
      onActiveRowChange={(id) => onActiveRowChange(data.find((row) => row.id === id) ?? null)}
    />
  );
}
