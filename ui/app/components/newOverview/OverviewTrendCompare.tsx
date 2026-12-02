import React, { useMemo } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Paragraph, Text } from "@dynatrace/strato-components/typography";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { formatSignedPercent, formatSignedUsd, formatUsd } from "../../lib/format";
import type { TrendCostType, TrendDataType } from "../../lib/overviewModel";
import { MIN_COMPARE_DAYS, type HalfMover, type HalvesComparison } from "../../lib/trendCompare";
import { TYPE } from "../../lib/typography";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };
const VALUE: React.CSSProperties = { ...TYPE.heading4 };

/** Cost up is bad (critical), cost down is good (success), no change keeps the default colour. */
function changeColor(changeUsd: number): string | undefined {
  if (changeUsd > 0) return Colors.Theme.Critical["70"];
  if (changeUsd < 0) return Colors.Theme.Success["70"];
  return undefined;
}

function columnsFor(costType: TrendCostType, unit: string, external: boolean): DataTableColumnDef<HalfMover>[] {
  return [
    { id: "name", header: costType === "Query" ? "App" : "Bucket", accessor: "name", width: "1.6fr" },
    {
      id: "firstUsd",
      header: external ? "Baseline" : "First half",
      accessor: (row) => formatUsd(row.firstUsd),
      sortType: "number",
      sortAccessor: (row) => row.firstUsd,
      alignment: "right",
      width: "1fr",
    },
    {
      id: "secondUsd",
      header: external ? "Selected" : "Second half",
      accessor: (row) => formatUsd(row.secondUsd),
      sortType: "number",
      sortAccessor: (row) => row.secondUsd,
      alignment: "right",
      width: "1fr",
    },
    {
      id: "changeUsd",
      header: "Change",
      accessor: (row) => formatSignedUsd(row.changeUsd),
      sortType: "number",
      sortAccessor: (row) => row.changeUsd,
      cell: ({ rowData }) => (
        <span style={{ color: changeColor(rowData.changeUsd) }}>{formatSignedUsd(rowData.changeUsd)}</span>
      ),
      alignment: "right",
      width: "1fr",
    },
    {
      id: "qtyChangePercent",
      header: "Volume",
      accessor: (row) => (row.qtyChangePercent === null ? "—" : `${formatSignedPercent(row.qtyChangePercent)} ${unit}`),
      sortType: "number",
      sortAccessor: (row) => row.qtyChangePercent ?? Number.NEGATIVE_INFINITY,
      alignment: "right",
      width: "1fr",
    },
  ];
}

const SummaryBlock = ({ label, value, color }: { label: string; value: string; color?: string }) => (
  <Flex flexDirection="column" gap={4}>
    <Text textStyle="small" style={SUBDUED}>
      {label}
    </Text>
    <Text style={color ? { ...VALUE, color } : VALUE}>{value}</Text>
  </Flex>
);

export interface OverviewTrendCompareProps {
  comparison: HalvesComparison | null;
  external?: boolean;
  message?: string;
  loading: boolean;
  dataType: TrendDataType;
  costType: TrendCostType;
}

/** Trend "Compare halves": the first half of the window against the second half, from the daily
 * rows the Trend sub-tab already loaded (logic in lib/trendCompare, no request). */
export function OverviewTrendCompare({ comparison, loading, dataType, costType, external = false, message }: OverviewTrendCompareProps) {
  const unit = comparison?.unit ?? "GiB";
  const columns = useMemo(() => columnsFor(costType, unit, external), [costType, unit, external]);
  if (message) return <Paragraph>{message}</Paragraph>;
  if (loading) return <Paragraph>Loading…</Paragraph>;
  if (!comparison) {
    return (
      <Paragraph>
        {external ? `No ${dataType} ${costType} activity to compare in these periods.` : `Nothing to compare: ${dataType} ${costType} needs at least ${MIN_COMPARE_DAYS} whole days of cost in the selected timeframe.`}
      </Paragraph>
    );
  }

  const changeText = `${formatSignedUsd(comparison.changeUsd)}${
    comparison.changePercent !== null ? ` (${formatSignedPercent(comparison.changePercent)})` : ""
  }`;
  const note = external ? "Totals and changes use each complete requested range, including any partial boundary days. Ranges of different lengths can have different totals even at the same daily rate." : `Compares the first and second half of the selected timeframe from the daily rows already loaded.${
    comparison.droppedPartialDay ? " The last day is a partial day and is left out." : ""
  }${comparison.droppedMiddleDay ? " With an odd number of days the middle day is left out so the halves match." : ""}`;

  return (
    <Flex flexDirection="column" gap={12}>
      <Flex gap={32} flexWrap="wrap">
        <SummaryBlock
          label={`${external ? "Baseline" : "First half"} · ${comparison.firstFrom} to ${comparison.firstTo}`}
          value={formatUsd(comparison.firstTotalUsd)}
        />
        <SummaryBlock
          label={`${external ? "Selected" : "Second half"} · ${comparison.secondFrom} to ${comparison.secondTo}`}
          value={formatUsd(comparison.secondTotalUsd)}
        />
        <SummaryBlock label="Change" value={changeText} color={changeColor(comparison.changeUsd)} />
      </Flex>
      <DataTable
        data={comparison.movers}
        columns={columns}
        sortable
        fullWidth
        variant={{ rowDensity: "condensed" }}
        rowId={(row) => row.name}
      />
      <Text textStyle="small" style={SUBDUED}>
        {note}
      </Text>
    </Flex>
  );
}
