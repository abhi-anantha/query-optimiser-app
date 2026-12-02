import React from "react";
import { Flex, Surface } from "@dynatrace/strato-components/layouts";
import { Text } from "@dynatrace/strato-components/typography";
import { ProgressBar } from "@dynatrace/strato-components/content";
import { Skeleton } from "@dynatrace/strato-components/content";
import Colors from "@dynatrace/strato-design-tokens/colors";
import type { SpendKey, SpendTotals } from "../../lib/trendPlanning";
import { formatSignedUsd, formatUnitUsd, formatUsd } from "../../lib/format";
import { sharePercent, type KpiUnitCosts, type OverviewKpis, type TypeSplit } from "../../lib/overviewModel";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };

/** The one-line split (O10 option 3, for example "Logs $5,000 · … · Other $0.50"):
 * whole dollars from $1,000 up so the line fits the card; cents below. */
function formatSplitUsd(value: number): string {
  return Math.abs(value) >= 1000 ? `$${Math.round(value).toLocaleString("en-US")}` : formatUsd(value);
}

interface KpiCardProps {
  label: string;
  split: TypeSplit;
  comparisonLabel: string;
  baselineUsd?: number;
  /** Share of Grail spend; omitted for the Grail spend card itself (mockup). */
  share?: { percent: number; color: "primary" | "warning" | "success" };
  /** Estimated USD per billed unit; omitted for the Grail spend card. */
  unitCost?: { value: number | null; unit: string; change: number | null };
  loading: boolean;
}

/** Change in each unit cost from the first half to the second half of the window, in percent (null = not available). */
export interface KpiUnitCostChanges {
  query: number | null;
  ingest: number | null;
  retain: number | null;
}

/** "▲ 2% vs first half" (cost per unit went up: critical), "▼ 4% vs first half" (down: success), or "flat". */
function UnitCostChange({ change, label }: { change: number; label: string }) {
  const digits = Math.abs(change) < 10 ? 1 : 0;
  const size = Math.abs(change).toFixed(digits);
  const flat = Number(size) === 0;
  const color = flat ? undefined : change > 0 ? Colors.Theme.Critical["70"] : Colors.Theme.Success["70"];
  return (
    <Text textStyle="small" className="new-overview__kpi-split" style={color ? { color } : SUBDUED}>
      {flat ? `Unit cost flat vs ${label}` : `Unit cost ${change > 0 ? "▲" : "▼"} ${size}% vs ${label}`}
    </Text>
  );
}

function KpiCard({ label, split, share, unitCost, loading, comparisonLabel, baselineUsd }: KpiCardProps) {
  return (
    <Surface elevation="raised" padding={12} className="new-overview__kpi">
      <Flex flexDirection="column" gap={2}>
        <Flex justifyContent="space-between" gap={8}>
          <Text textStyle="small" style={SUBDUED}>
            {label}
          </Text>
          {share && !loading && <Text textStyle="small" style={SUBDUED}>{`${share.percent.toFixed(0)}%`}</Text>}
        </Flex>
        {loading ? (
          <Skeleton width={140} height={28} />
        ) : (
          <Text className="new-overview__kpi-value">{formatUsd(split.total)}</Text>
        )}
        {!loading && baselineUsd !== undefined && <Text textStyle="small">
          {formatSignedUsd(split.total - baselineUsd)} vs {comparisonLabel}
        </Text>}
        {share && (
          <ProgressBar
            value={loading ? 0 : Math.min(100, share.percent)}
            max={100}
            density="condensed"
            color={share.color}
            aria-label={`${label} share of Grail spend`}
          />
        )}
        {/* O10 option 3: the Logs / Traces / Events + other split on one line. */}
        <Text textStyle="small" style={SUBDUED} className="new-overview__kpi-split">
          {loading
            ? "Logs … · Traces … · Other …"
            : `Logs ${formatSplitUsd(split.logs)} · Traces ${formatSplitUsd(split.traces)} · Other ${formatSplitUsd(split.eventsOther)}`}
        </Text>
        {unitCost && (loading || unitCost.value !== null) && (
          <Text textStyle="small" style={SUBDUED} className="new-overview__kpi-split">
            {loading || unitCost.value === null
              ? `… / ${unitCost.unit}`
              : `${formatUnitUsd(unitCost.value)} / ${unitCost.unit}`}
          </Text>
        )}
        {unitCost && !loading && unitCost.value !== null && unitCost.change !== null && (
          <UnitCostChange change={unitCost.change} label={comparisonLabel} />
        )}
      </Flex>
    </Surface>
  );
}

export interface OverviewKpiCardsProps {
  kpis: OverviewKpis;
  unitCosts: KpiUnitCosts;
  unitCostChanges: KpiUnitCostChanges;
  comparisonLabel: string;
  baselineTotals?: SpendTotals;
  /** "14 days", from the selected timeframe. */
  periodText: string;
  loading: boolean;
}

/** R5 KPI row (mockup Overview board; U18): Grail spend, Query, Ingest & Process, Retain,
 * each split Logs / Traces / Other (Events + other) on one line. Metrics ingest is under "Other".
 * Query, Ingest & Process and Retain also show an estimated cost per billed unit. */
export function OverviewKpiCards({ kpis, unitCosts, unitCostChanges, periodText, loading, comparisonLabel, baselineTotals }: OverviewKpiCardsProps) {
  const grail = kpis.grail.total;
  const planning = (key: SpendKey) => ({ comparisonLabel, baselineUsd: baselineTotals?.[key] });
  return (
    <div className="new-overview__kpis">
      <KpiCard {...planning("grail")} label={`Grail spend · ${periodText}`} split={kpis.grail} loading={loading} />
      <KpiCard
        {...planning("query")}
        label="Query"
        split={kpis.query}
        share={{ percent: sharePercent(kpis.query.total, grail), color: "primary" }}
        unitCost={{ value: unitCosts.query, unit: "GiB scanned", change: unitCostChanges.query }}
        loading={loading}
      />
      <KpiCard
        {...planning("ingest")}
        label="Ingest & Process"
        split={kpis.ingest}
        share={{ percent: sharePercent(kpis.ingest.total, grail), color: "warning" }}
        unitCost={{ value: unitCosts.ingest, unit: "GiB ingested", change: unitCostChanges.ingest }}
        loading={loading}
      />
      <KpiCard
        {...planning("retain")}
        label="Retain"
        split={kpis.retain}
        share={{ percent: sharePercent(kpis.retain.total, grail), color: "success" }}
        unitCost={{ value: unitCosts.retain, unit: "GiB-day", change: unitCostChanges.retain }}
        loading={loading}
      />
    </div>
  );
}
