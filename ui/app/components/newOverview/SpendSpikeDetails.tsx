import React, { useMemo } from "react";
import { Text } from "@dynatrace/strato-components/typography";
import type { TrendByBucketRow } from "../../types/overview";
import { dailySpikes } from "../../lib/spendMonitoring";
const amount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

interface Props {
  rows: TrendByBucketRow[];
  from: string;
  to: string;
  costType: string;
  dataType: string;
  currencyLabel: string;
}

export function SpendSpikeDetails({ rows, from, to, costType, dataType, currencyLabel }: Props) {
  const series = useMemo(() => dailySpikes(rows.filter(row =>
    row.costType === costType && row.dataType === dataType), from, to), [rows, from, to, costType, dataType]);
  const spikes = series.filter(row => row.spike);
  if (!spikes.length) return null;
  return (
    <details className="new-overview__spike-details">
      <summary>{spikes.length} daily cost {spikes.length === 1 ? "spike" : "spikes"} · {dataType} {costType} · {currencyLabel}</summary>
      <ul>{spikes.map(row => <li key={row.day}>{row.day} · {amount.format(row.total)} vs {amount.format(row.spike?.baseline ?? 0)} trailing average · largest increase: {row.spike?.driver}</li>)}</ul>
      <Text textStyle="small">Flags complete UTC days above twice the preceding seven-day average, with at least three observed days.</Text>
    </details>
  );
}
