import React, { useMemo } from "react";
import { Sheet } from "@dynatrace/strato-components/overlays";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Paragraph, Strong } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { XmarkIcon } from "@dynatrace/strato-icons";
import { formatGiB, formatUsd } from "../../lib/format";
import type { CostByBucketRow } from "../../types/overview";

// Phase 9, Steps 1-3: one reusable sliding panel, parameterized by cost type, replacing
// the removed combined "Cost by Bucket (Top 10)" table (Step 4). Real per-cost-type
// filtering is done client-side (`rows` is the FULL overviewCostByBucket result set,
// already limit-100 backend-side per that function's own updated comment) — client-side
// here because the same already-fetched dataset powers all 3 panels; a 3rd server round
// trip per panel would be real, avoidable duplicate work for data Overview.tsx already
// has in memory.
const UNATTRIBUTED_LABEL = "Unattributed";

const columns: DataTableColumnDef<CostByBucketRow>[] = [
  { id: "bucketName", header: "Bucket", accessor: (row) => row.bucketName || UNATTRIBUTED_LABEL },
  {
    id: "totalBilledGiB",
    header: "Billed",
    accessor: (row) => formatGiB(row.totalBilledGiB),
    sortType: "number",
    sortAccessor: (row) => row.totalBilledGiB,
  },
  {
    id: "estimatedCostUsd",
    header: "Estimated Cost",
    accessor: (row) => formatUsd(row.estimatedCostUsd),
    sortType: "number",
    sortAccessor: (row) => row.estimatedCostUsd,
  },
];

export interface CostByBucketSheetProps {
  show: boolean;
  onDismiss: () => void;
  title: string;
  costType: string;
  rows: CostByBucketRow[];
  /** The matching summary tile's own total — used for the real arithmetic
   * cross-check (Steps 1-3's own explicit requirement). */
  tileTotalUsd: number;
}

export function CostByBucketSheet({
  show,
  onDismiss,
  title,
  costType,
  rows,
  tileTotalUsd,
}: CostByBucketSheetProps) {
  const filtered = useMemo(
    () =>
      rows
        .filter((row) => row.costType === costType)
        .sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
    [rows, costType]
  );

  const sheetTotalUsd = useMemo(
    () => filtered.reduce((sum, row) => sum + row.estimatedCostUsd, 0),
    [filtered]
  );

  // Real arithmetic cross-check (Steps 1-3): the two totals are computed from two
  // independent backend functions (overviewCostByBucket vs. the tile's own source —
  // overviewIngestQueryByDataType/overviewRetainByDataType), so a tiny gap from
  // real-time data drift between the two live queries is expected and tolerated (same
  // near-simultaneous tolerance already established elsewhere in this app), not treated
  // as a bug — but a LARGE gap is a real signal worth surfacing, not hiding.
  const diffUsd = Math.abs(sheetTotalUsd - tileTotalUsd);
  const diffPercent = tileTotalUsd !== 0 ? (diffUsd / tileTotalUsd) * 100 : 0;

  return (
    <Sheet
      title={title}
      show={show}
      onDismiss={onDismiss}
      actions={
        <Button aria-label="Close" onClick={() => onDismiss()}>
          <XmarkIcon />
        </Button>
      }
    >
      <Flex flexDirection="column" gap={12} padding={16}>
        <Paragraph>
          Per-bucket breakdown of {title.toLowerCase()}, for the currently selected
          timeframe.
        </Paragraph>
        <DataTable data={filtered} columns={columns} sortable fullWidth />
        <Paragraph>
          Sum of rows above: <Strong>{formatUsd(sheetTotalUsd)}</Strong> — tile total:{" "}
          <Strong>{formatUsd(tileTotalUsd)}</Strong>
          {diffPercent > 1 ? (
            <>
              {" "}
              (differs by {diffPercent.toFixed(1)}% — larger than the usual near-simultaneous
              data-drift tolerance between two independent live queries; if this persists
              across a refresh, treat it as a real discrepancy, not drift)
            </>
          ) : (
            <> (matches, within normal near-simultaneous data drift)</>
          )}
        </Paragraph>
      </Flex>
    </Sheet>
  );
}
