import React, { useMemo } from "react";
import { Grid, Surface, Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Text } from "@dynatrace/strato-components/typography";
import { Accordion } from "@dynatrace/strato-components/content";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatUsd } from "../../lib/format";
import { shortLabel } from "./QuadrantMap";
import { assetDisplayLabel, type DocumentLabels } from "../../lib/privateAssetLabel";
import type { DisclosedCostReason, DisclosedCostRow, QuadrantMetadata } from "../../types/assetWorkspace";
import type { AssetWorkspaceRowWithId } from "../assetWorkspace/AssetWorkspaceTable";

// Quadrant Build Plan Q13, Step 4 — one card per real excluded bucket the API returns.
// Customer-facing copy only (no internal field names, phase numbers, or build
// history) — each card's own count/amount come directly from the response; never
// added to the plotted total (architecture §4: two cost measures never merge).
// Quadrant Build Plan Q13b, D8 — `noCostMeasured` is STRUCTURALLY always $0 (never a
// real measurement at all, since `hasActualCost` is false by construction in
// api/assetWorkspaceSummary.function.ts — not a coincidental zero on this particular
// window). The other buckets ARE real measured amounts.
//
// Q20-B (D2) — the "Anomaly detectors and workflows" and "can't be attributed" cards are
// gone (those assets are plotted now), and every billed line that is not plotted is
// listed with its amount: zero-finding (or incomplete-cost) assets plus the document
// residuals. Mapped + this list = the window's billed query cost.
//
// Free assets (2026-10-26): assets with no billed query cost are no longer in the
// response's rows (the API returns them as `freeAssets`), so the former "Assets with no
// billed query cost" card is gone; one line points to the Free Assets tab instead.
const DISCLOSURE_COPY: {
  key: keyof QuadrantMetadata["excluded"];
  title: string;
}[] = [
  { key: "zeroFindingCostOnly", title: "Assets with cost but no current recommendation" },
  { key: "costIncomplete", title: "Assets whose cost is still being confirmed" },
];

const REASON_LABEL: Record<DisclosedCostReason, string> = {
  zero_finding: "Cost, no current recommendation",
  cost_incomplete: "Cost still being confirmed",
  no_cost: "No cost data yet",
  document_residual: "Not linked to a single document",
};

function disclosedLabel(row: DisclosedCostRow, documentLabels?: DocumentLabels): string {
  if (row.reason === "document_residual") return `${row.assetType}s · other billed activity`;
  return assetDisplayLabel(row, shortLabel(row), documentLabels);
}

export interface QuadrantDisclosuresProps {
  excluded: QuadrantMetadata["excluded"];
  coverage: QuadrantMetadata["coverage"];
  /** Q21 — every asset row of the response, keyed by the same id as a disclosed row
   * (`documentId`, else "not-attributable:" + sourceContext). With `onSelectRow`, the
   * list's rows become interactive: clicking an asset's row passes that asset's full
   * row, so the page can open the details panel for it. Document-residual lines are not
   * assets and are rendered as plain text, never as interactive rows. */
  assetRows?: AssetWorkspaceRowWithId[];
  activeRowId?: string | null;
  onSelectRow?: (row: AssetWorkspaceRowWithId | null) => void;
  /** Document labels (new view only): "Private Dashboard 80e5cbcb…" or "<name> Dashboard"
   * in the Asset column. Absent (classic): unchanged. */
  documentLabels?: DocumentLabels;
}

// Quadrant Build Plan Q13c, Step 7 — renamed from "Not shown on the map", and a
// zero-count bucket now shows "None" rather than a real-looking "0, $0.00" (which
// reads as if $0 were a measured figure).
export function CostOutsideMapBody({
  excluded,
  coverage,
  assetRows,
  activeRowId,
  onSelectRow,
  documentLabels,
}: QuadrantDisclosuresProps) {
  const assetById = useMemo(() => new Map((assetRows ?? []).map((row) => [row.id, row])), [assetRows]);
  // Q21 — DataTable row interactivity is table-wide, so the aggregate document-residual
  // lines (not an asset; nothing to open) are listed as plain text under the asset
  // table instead of as rows in it. Together they are still every disclosed line.
  const assetLines = useMemo(
    () => coverage.disclosedRows.filter((row) => row.reason !== "document_residual"),
    [coverage.disclosedRows]
  );
  const residualLines = useMemo(
    () => coverage.disclosedRows.filter((row) => row.reason === "document_residual"),
    [coverage.disclosedRows]
  );
  const columns = useMemo<DataTableColumnDef<DisclosedCostRow>[]>(
    () => [
      { id: "asset", header: "Asset", accessor: (row) => disclosedLabel(row, documentLabels), width: 280, minWidth: 160 },
      { id: "type", header: "Type", accessor: (row) => row.assetType, width: 170 },
      { id: "reason", header: "Why not plotted", accessor: (row) => REASON_LABEL[row.reason], width: 230 },
      {
        id: "cost",
        header: "Billed cost",
        accessor: (row) => formatUsd(row.costUsd),
        sortType: "number",
        sortAccessor: (row) => row.costUsd,
        width: 130,
        alignment: "right",
      },
    ],
    // Rebuilt only when a new private id or name arrives (useDocumentAccess keeps the identity).
    [documentLabels]
  );

  return (
    <Flex flexDirection="column" gap={8}>
      <Text>
        {coverage.status === "ok"
          ? `Billed query cost that isn't plotted, and why: ${formatUsd(coverage.mappedUsd)} mapped + ${formatUsd(
              coverage.disclosedUsd
            )} listed below = ${formatUsd(coverage.billedTotalUsd)} billed.`
          : "Billed query cost that isn't plotted, and why. The billed total for this window could not be loaded."}
      </Text>
      <Grid gridTemplateColumns={`repeat(${DISCLOSURE_COPY.length}, 1fr)`} gap={12}>
        {DISCLOSURE_COPY.map(({ key, title }) => {
          const bucket = excluded[key];
          const amount = bucket.count === 0 ? "None" : formatUsd(bucket.costUsd);
          return (
            <Surface key={key} padding={12} elevation="raised">
              <Flex flexDirection="column" gap={4}>
                <Text>{title}</Text>
                <Heading level={5}>{bucket.count}</Heading>
                <Text>{amount}</Text>
              </Flex>
            </Surface>
          );
        })}
      </Grid>
      {assetLines.length > 0 && (
        <DataTable
          data={assetLines}
          columns={columns}
          sortable
          rowId={(row) => row.id}
          defaultSortBy={[{ id: "cost", desc: true }]}
          // Wrap the reason rather than truncate it, so it is always fully readable.
          lineWrap={{ reason: true }}
          // Same interactive-row settings as the Asset Workspace tables
          // (autoActivate: false — see AssetWorkspaceTable.tsx).
          {...(onSelectRow
            ? {
                interactiveRows: { autoActivate: false },
                activeRow: activeRowId ?? null,
                onActiveRowChange: (id: string | null) => onSelectRow(id ? assetById.get(id) ?? null : null),
              }
            : {})}
        >
          <DataTable.Pagination defaultPageSize={10} />
        </DataTable>
      )}
      {residualLines.map((row) => (
        <Text key={row.id}>
          {disclosedLabel(row)} · {REASON_LABEL[row.reason]} · {formatUsd(row.costUsd)}
        </Text>
      ))}
    </Flex>
  );
}

export function QuadrantDisclosures({
  excluded,
  coverage,
  assetRows,
  activeRowId,
  onSelectRow,
  documentLabels,
}: QuadrantDisclosuresProps) {
  return (
    <Accordion>
      <Accordion.Section id="quadrant-cost-outside-map">
        <Accordion.SectionLabel>Cost outside this map · {formatUsd(coverage.disclosedUsd)} not plotted</Accordion.SectionLabel>
        <Accordion.SectionContent>
          <CostOutsideMapBody
            excluded={excluded}
            coverage={coverage}
            assetRows={assetRows}
            activeRowId={activeRowId}
            onSelectRow={onSelectRow}
            documentLabels={documentLabels}
          />
        </Accordion.SectionContent>
      </Accordion.Section>
    </Accordion>
  );
}
