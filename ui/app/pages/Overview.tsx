import React, { useMemo, useState } from "react";
import { useCachedAppFunction } from "../lib/appFunctionCache";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong } from "@dynatrace/strato-components/typography";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { SummaryCards } from "../components/overview/SummaryCards";
import { CostByBucketSheet } from "../components/overview/CostByBucketSheet";
import { CostByUserChart } from "../components/overview/CostByUserChart";
import { CostByQueryDataTypeChart } from "../components/overview/CostByQueryDataTypeChart";
import { IngestTrendChart } from "../components/overview/IngestTrendChart";
import { RetainTrendChart } from "../components/overview/RetainTrendChart";
import { DashboardCostTable } from "../components/inventory/DashboardCostTable";
import { formatPeriodLabel } from "../lib/format";
import type {
  CostByBucketRow,
  CostByUserRow,
  IngestDailyTrendRow,
  IngestQueryByDataTypeRow,
  RetainByDataTypeRow,
  RetainDailyTrendRow,
} from "../types/overview";
import type { DashboardCostRow } from "../types/inventory";

// eslint-disable-next-line noSecrets/no-secrets -- App Function names, not secrets
const INGEST_QUERY_FUNCTION_NAME = "overviewIngestQueryByDataType";

// Phase 9, Step 7: real mapping from Overview's billing `dataType` classification
// (Logs/Traces/Events/Metrics/Other — derived from event.type prefixes) to Query
// Inventory's real `table` filter value (dt.system.query_executions.table — confirmed
// live via overviewScanVolumeByTable: logs/spans/events/user.events/bizevents/
// user.sessions/dt.system.events/metrics/smartscape.*). These are NOT the same
// vocabulary. Logs->logs and Metrics->metrics are clean 1:1. Traces->spans is a real,
// standard Dynatrace billing-to-Grail-table correspondence (Traces billing events
// consistently correspond to the spans table throughout this app's own already-
// established event.type strings, e.g. "Traces - Query"). "Events" is a REAL, GENUINE
// AMBIGUITY — the billing classification does not distinguish which of events/
// bizevents/user.events/dt.system.events it corresponds to, and "Other" has no single
// real table at all. Rather than silently guess a table value that could show the
// WRONG data with false confidence, clicking "Events" or "Other" switches tabs WITHOUT
// applying a table filter (stated here explicitly, per rule #52 — not silently decided).
const DATA_TYPE_TO_TABLE: Record<string, string | undefined> = {
  Logs: "logs",
  Metrics: "metrics",
  Traces: "spans",
};

export interface OverviewProps {
  /** Live value from the app-level TimeframeSelector — passed through to every backend
   * function's App Function payload (Bug #2 fix, Step 3) so changing the timeframe
   * actually changes the data, instead of every query being pinned to a hardcoded 30d. */
  timeframe: { from: string; to: string };
  /** Phase 9, Step 0/7: switches to Query Inventory with a pre-applied filter. */
  onNavigateToInventoryWithFilter: (field: "user" | "table", value: string) => void;
}

type OpenSheet = "Query" | "Ingest & Process" | "Retain" | null;

export const Overview = ({ timeframe, onNavigateToInventoryWithFilter }: OverviewProps) => {
  const ingestQuery = useCachedAppFunction<IngestQueryByDataTypeRow[]>({
    name: INGEST_QUERY_FUNCTION_NAME,
    data: timeframe,
  });
  const retain = useCachedAppFunction<RetainByDataTypeRow[]>({
    name: "overviewRetainByDataType",
    data: timeframe,
  });
  const bucket = useCachedAppFunction<CostByBucketRow[]>({
    name: "overviewCostByBucket",
    data: timeframe,
  });
  const costByUser = useCachedAppFunction<CostByUserRow[]>({
    name: "overviewCostByUser",
    data: timeframe,
  });
  const retainTrend = useCachedAppFunction<RetainDailyTrendRow[]>({
    name: "overviewRetainDailyTrend",
    data: timeframe,
  });
  // Phase 9, Step 6.
  const ingestTrend = useCachedAppFunction<IngestDailyTrendRow[]>({
    name: "overviewIngestDailyTrend",
    data: timeframe,
  });
  // Requested directly by the user: moved here from Query Inventory, to sit at the very
  // bottom of this tab instead.
  const dashboardCost = useCachedAppFunction<DashboardCostRow[]>({
    name: "inventoryDashboardCost",
    data: timeframe,
  });

  const ingestQueryRows = useMemo(() => ingestQuery.data ?? [], [ingestQuery.data]);
  const retainRows = useMemo(() => retain.data ?? [], [retain.data]);
  const bucketRows = bucket.data ?? [];
  const costByUserRows = costByUser.data ?? [];
  const retainTrendRows = retainTrend.data ?? [];
  const ingestTrendRows = ingestTrend.data ?? [];
  const dashboardCostRows = dashboardCost.data ?? [];

  const isLoading =
    ingestQuery.isLoading ||
    retain.isLoading ||
    bucket.isLoading ||
    costByUser.isLoading ||
    retainTrend.isLoading ||
    ingestTrend.isLoading ||
    dashboardCost.isLoading;

  const firstError =
    ingestQuery.error ??
    retain.error ??
    bucket.error ??
    costByUser.error ??
    retainTrend.error ??
    ingestTrend.error ??
    dashboardCost.error;

  const totals = useMemo(() => {
    const totalQueryCostUsd = ingestQueryRows
      .filter((row) => row.costType === "Query")
      .reduce((sum, row) => sum + row.estimatedCostUsd, 0);
    const totalIngestCostUsd = ingestQueryRows
      .filter((row) => row.costType === "Ingest & Process")
      .reduce((sum, row) => sum + row.estimatedCostUsd, 0);
    const totalRetainCostUsd = retainRows.reduce((sum, row) => sum + row.estimatedCostUsd, 0);
    return { totalQueryCostUsd, totalIngestCostUsd, totalRetainCostUsd };
  }, [ingestQueryRows, retainRows]);

  // Executive framing (architecture doc's confirmed strongest finding): Query cost as a
  // percentage of (Ingest+Retain) combined for Logs, computed from this tenant's own real
  // Phase 1 numbers — not the validation tenants' figures.
  const logsFraming = useMemo(() => {
    const logsQuery = ingestQueryRows.find(
      (row) => row.dataType === "Logs" && row.costType === "Query"
    )?.estimatedCostUsd;
    const logsIngest = ingestQueryRows.find(
      (row) => row.dataType === "Logs" && row.costType === "Ingest & Process"
    )?.estimatedCostUsd;
    const logsRetain = retainRows.find((row) => row.dataType === "Logs")?.estimatedCostUsd;
    if (logsQuery == null || logsIngest == null || logsRetain == null) return null;
    const combined = logsIngest + logsRetain;
    if (combined === 0) return null;
    return (logsQuery / combined) * 100;
  }, [ingestQueryRows, retainRows]);

  const periodLabel = useMemo(
    () => formatPeriodLabel(timeframe.from, timeframe.to),
    [timeframe.from, timeframe.to]
  );

  // Phase 9, Steps 1-3: which sliding panel (if any) is open.
  const [openSheet, setOpenSheet] = useState<OpenSheet>(null);
  const sheetTileTotal =
    openSheet === "Query"
      ? totals.totalQueryCostUsd
      : openSheet === "Ingest & Process"
        ? totals.totalIngestCostUsd
        : openSheet === "Retain"
          ? totals.totalRetainCostUsd
          : 0;

  return (
    <Flex flexDirection="column" gap={24} padding={16}>
      {firstError && (
        <MessageContainer variant="critical">
          <MessageContainer.Title>Failed to load Overview data</MessageContainer.Title>
          <MessageContainer.Description>{firstError.message}</MessageContainer.Description>
        </MessageContainer>
      )}

      <SummaryCards
        totalQueryCostUsd={totals.totalQueryCostUsd}
        totalIngestCostUsd={totals.totalIngestCostUsd}
        totalRetainCostUsd={totals.totalRetainCostUsd}
        loading={isLoading}
        periodLabel={periodLabel}
        onClickQuery={() => setOpenSheet("Query")}
        onClickIngest={() => setOpenSheet("Ingest & Process")}
        onClickRetain={() => setOpenSheet("Retain")}
      />

      {logsFraming != null && (
        <Paragraph>
          For Logs, Query cost is <Strong>{logsFraming.toFixed(1)}%</Strong> of combined
          Ingest+Retain cost this period —{" "}
          {logsFraming > 50
            ? "Query is the dominant cost line, not Ingest or Retain."
            : "on this tenant, Ingest+Retain together outweigh Query for Logs — Query being the dominant cost line is common but not universal across tenants."}
        </Paragraph>
      )}

      {/* Phase 9, Step 6: replaces the removed "Cost by Data Type" grouped bar chart.
          Real fix (real user report): both trend charts now show real cost (matching
          the summary tiles above), not GiB volume — headings renamed to match, the
          same labeling-honesty standard as the Phase 9d "(30d)" fix. */}
      <Flex flexDirection="column" gap={8}>
        <Heading level={3}>Ingest Daily Cost Trend by Bucket</Heading>
        <IngestTrendChart rows={ingestTrendRows} loading={isLoading} />
      </Flex>

      {/* Phase 9c follow-up: moved directly below Ingest Trend (was previously
          separated from it by the Cost by User / Cost by Query Data Type row) so the
          two daily-cost trend charts sit adjacent to each other. */}
      <Flex flexDirection="column" gap={8}>
        <Heading level={3}>Retain Daily Cost Trend</Heading>
        <RetainTrendChart rows={retainTrendRows} loading={isLoading} />
      </Flex>

      {/* Phase 9, Step 4: "Cost by Bucket (Top 10)" table removed — its information is
          now available per-cost-type via the 3 sliding panels above. */}

      {/* Phase 9, Step 5: Cost by User and Cost by Query Data Type, side by side. */}
      <Flex gap={24} flexWrap="wrap">
        <Flex flexDirection="column" gap={8} style={{ flex: "1 1 320px", minWidth: 280 }}>
          <Heading level={3}>Cost by User (Top 5)</Heading>
          <CostByUserChart
            rows={costByUserRows}
            loading={isLoading}
            onItemClick={(userEmail) => onNavigateToInventoryWithFilter("user", userEmail)}
          />
        </Flex>
        <Flex flexDirection="column" gap={8} style={{ flex: "1 1 320px", minWidth: 280 }}>
          <Heading level={3}>Cost by Query Data Type</Heading>
          <CostByQueryDataTypeChart
            rows={ingestQueryRows}
            loading={isLoading}
            onItemClick={(dataType) => {
              const table = DATA_TYPE_TO_TABLE[dataType];
              if (table) {
                onNavigateToInventoryWithFilter("table", table);
              }
              // "Events"/"Other": no real, unambiguous table mapping — see
              // DATA_TYPE_TO_TABLE's comment. Intentionally a silent no-op rather than
              // applying a guessed, potentially-wrong filter.
            }}
          />
        </Flex>
      </Flex>

      <Flex flexDirection="column" gap={8}>
        <Heading level={3}>Cost by Dashboard (Top 10)</Heading>
        <DashboardCostTable rows={dashboardCostRows} loading={isLoading} />
      </Flex>

      <CostByBucketSheet
        show={openSheet != null}
        onDismiss={() => setOpenSheet(null)}
        title={
          openSheet === "Query"
            ? "Total Query Cost — by Bucket"
            : openSheet === "Ingest & Process"
              ? "Total Ingest Cost — by Bucket"
              : "Total Retain Cost — by Bucket"
        }
        costType={openSheet ?? ""}
        rows={bucketRows}
        tileTotalUsd={sheetTileTotal}
      />
    </Flex>
  );
};
