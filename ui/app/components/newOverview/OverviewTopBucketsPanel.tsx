import React, { useMemo, useState } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong, Text } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { Sheet } from "@dynatrace/strato-components/overlays";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { XmarkIcon } from "@dynatrace/strato-icons";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { formatUsd } from "../../lib/format";
import { BUCKET_CHIPS, bucketTableRows, type BucketChip, type BucketTableRow } from "../../lib/overviewModel";
import type { BucketCostRow } from "../../types/overview";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };
const TOP_N = 10;

const money = (value: number) => (value > 0 ? formatUsd(value) : "—");

// Accessor-only columns (MASTER "Definitive lesson"); Share is the built-in meterbar type.
const columns: DataTableColumnDef<BucketTableRow>[] = [
  { id: "bucketName", header: "Bucket", accessor: "bucketName", width: "2fr" },
  { id: "dataType", header: "Data type", accessor: "dataType", width: "1fr" },
  {
    id: "retentionDays",
    header: "Retention",
    accessor: (row) => (row.retentionDays != null ? `${row.retentionDays} d` : "—"),
    sortType: "number",
    sortAccessor: (row) => row.retentionDays ?? -1,
    alignment: "right",
    width: "0.8fr",
  },
  {
    id: "ingestCostUsd",
    header: "Ingest & Process",
    accessor: (row) => money(row.ingestCostUsd),
    sortType: "number",
    sortAccessor: (row) => row.ingestCostUsd,
    alignment: "right",
    width: "1.2fr",
  },
  {
    id: "retainCostUsd",
    header: "Retain",
    accessor: (row) => money(row.retainCostUsd),
    sortType: "number",
    sortAccessor: (row) => row.retainCostUsd,
    alignment: "right",
    width: "1fr",
  },
  {
    id: "totalCostUsd",
    header: "Total",
    accessor: (row) => formatUsd(row.totalCostUsd),
    sortType: "number",
    sortAccessor: (row) => row.totalCostUsd,
    alignment: "right",
    width: "1fr",
  },
  {
    id: "sharePercent",
    header: "Share",
    accessor: "sharePercent",
    columnType: "meterbar",
    config: {
      min: 0,
      max: "data-max",
      showValue: "right",
      formatter: (value: number) => `${value.toFixed(1)}%`,
    },
    width: "1.2fr",
  },
];

export interface OverviewTopBucketsPanelProps {
  rows: BucketCostRow[];
  loading: boolean;
  chip: BucketChip;
  onChipChange: (chip: BucketChip) => void;
}

/** R5 Top buckets (U15, U17): Ingest & Process + Retain per bucket from overviewBucketCost,
 * top 10, with data-type chips filtering in the browser; "All buckets" opens the full list.
 * Replaces the classic per-cost-type bucket sheet (closes bug #8 in the new view). */
export function OverviewTopBucketsPanel({ rows, loading, chip, onChipChange }: OverviewTopBucketsPanelProps) {
  const [showAll, setShowAll] = useState(false);
  const filtered = useMemo(() => bucketTableRows(rows, chip), [rows, chip]);
  const top = useMemo(() => filtered.slice(0, TOP_N), [filtered]);
  const sums = useMemo(
    () => ({
      ingest: filtered.reduce((s, r) => s + r.ingestCostUsd, 0),
      retain: filtered.reduce((s, r) => s + r.retainCostUsd, 0),
      total: filtered.reduce((s, r) => s + r.totalCostUsd, 0),
    }),
    [filtered]
  );

  return (
    <Flex flexDirection="column" gap={12} className="new-overview__panel-body">
      <Flex justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={12}>
        <Flex flexDirection="column" gap={4}>
          <Heading level={4}>Top buckets</Heading>
          <Text textStyle="small" style={SUBDUED}>
            Ingest &amp; Process + Retain per bucket, top 10. Query is billed per tenant, not per bucket (see Top
            apps)
          </Text>
        </Flex>
        <Flex gap={6} flexWrap="wrap" role="group" aria-label="Filter by data type">
          {BUCKET_CHIPS.map((c) => (
            <Button
              key={c}
              size="condensed"
              variant={c === chip ? "emphasized" : "default"}
              color={c === chip ? "primary" : "neutral"}
              aria-pressed={c === chip}
              onClick={() => onChipChange(c)}
            >
              {c}
            </Button>
          ))}
        </Flex>
      </Flex>
      <div className="new-overview__fill">
        <DataTable data={top} columns={columns} loading={loading} fullWidth variant={{ rowDensity: "condensed" }} />
      </div>
      <Flex justifyContent="space-between" alignItems="center" gap={12} className="new-overview__panel-footer">
        <Text textStyle="small" style={SUBDUED}>
          {`Showing ${top.length} of ${filtered.length} buckets`}
        </Text>
        <Button onClick={() => setShowAll(true)} disabled={loading || filtered.length === 0}>
          All buckets
        </Button>
      </Flex>

      <Sheet
        title={chip === "All" ? "All buckets" : `All buckets · ${chip}`}
        show={showAll}
        onDismiss={() => setShowAll(false)}
        actions={
          <Button aria-label="Close" onClick={() => setShowAll(false)}>
            <XmarkIcon />
          </Button>
        }
      >
        <Flex flexDirection="column" gap={12} padding={16}>
          <Paragraph>
            Every bucket with Ingest &amp; Process or Retain cost in the selected timeframe
            {chip === "All" ? "" : `, data type ${chip}`}. Share is of all buckets.
          </Paragraph>
          <DataTable data={filtered} columns={columns} sortable fullWidth variant={{ rowDensity: "condensed" }} />
          <Paragraph>
            Sum of rows: Ingest &amp; Process <Strong>{formatUsd(sums.ingest)}</Strong> · Retain{" "}
            <Strong>{formatUsd(sums.retain)}</Strong> · Total <Strong>{formatUsd(sums.total)}</Strong>
          </Paragraph>
        </Flex>
      </Sheet>
    </Flex>
  );
}
