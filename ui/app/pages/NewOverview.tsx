import React, { useEffect, useMemo, useState } from "react";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { ToggleButtonGroup } from "@dynatrace/strato-components/forms";
import { Surface } from "@dynatrace/strato-components/layouts";
import { useCachedAppFunction, type CachedAppFunctionResult } from "../lib/appFunctionCache";
import { kpiUnitCosts, overviewKpis, queryTrendRows, type BucketChip, type TrendCostType, type TrendDataType } from "../lib/overviewModel";
import { rateCurrencyLabel, ratesCurrencyLabel } from "../lib/rateCardFormat";
import { OverviewKpiCards, type KpiUnitCostChanges } from "../components/newOverview/OverviewKpiCards";
import { useTrendPlanning } from "../lib/useTrendPlanning";
import { baselineUnitChanges } from "../lib/trendPlanning";
import { unitCostChange } from "../lib/trendCompare";
import { OverviewTrendPanel } from "../components/newOverview/OverviewTrendPanel";
import { SpendSpikeDetails } from "../components/newOverview/SpendSpikeDetails";
import { OverviewTopBucketsPanel } from "../components/newOverview/OverviewTopBucketsPanel";
import { OverviewTopAppsPanel } from "../components/newOverview/OverviewTopAppsPanel";
import { OverviewTopUsersPanel } from "../components/newOverview/OverviewTopUsersPanel";
import { OverviewLicensingPanel } from "../components/newOverview/OverviewLicensingPanel";
import type { BucketStorageSnapshot } from "../lib/bucketStorage";
import type { BucketScanResult } from "../lib/bucketQueryScan";
import type {
  BucketCostResponse,
  CostByUserRow,
  IngestQueryByDataTypeRow,
  QueryDailyTrendRow,
  RetainByDataTypeRow,
  TrendByBucketResponse,
} from "../types/overview";
import type { BilledServiceAppBreakdownRow } from "../types/attribution";
import type { AssetWorkspaceSummaryResult } from "../types/assetWorkspace";
import type { ResolvedRateCard } from "../types/rateCard";
import "./NewOverview.css";

type SubTab = "trend" | "buckets" | "licensing" | "apps" | "users";

export interface NewOverviewProps {
  /** Explicit absolute ISO window from the app timeframe (MASTER #19). */
  timeframe: { from: string; to: string };
  /** The app-level shared asset census (App.tsx), for the Dashboards / Notebooks documents. */
  summaryResult: CachedAppFunctionResult<AssetWorkspaceSummaryResult>;
  /** R5 follow-up: the census is requested only once Top apps is first opened. */
  onTopAppsOpened: () => void;
  onOpenQueries: () => void;
  onOpenQueriesForUser: (userEmail: string) => void;
  /** R7: Top apps "Queries →" (the row's Attribution label). */
  onOpenQueriesForApp: (attribution: string) => void;
}

function periodText(from: string, to: string): string {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  if (!Number.isFinite(days) || days <= 1) return "24 hours";
  return `${days} days`;
}

/**
 * R5 — the new Overview (mockup Overview board; U15–U21): KPI row + sub-tabs Trend · Top
 * buckets · Bucket licensing · Top apps · Top 10 users, each a bounded panel. Every call but
 * the census and the licensing storage/scan calls starts at once on mount with the explicit
 * window (the census when Top apps first opens, the licensing calls when Bucket licensing
 * first opens) and is
 * read through the session cache, so a tab or sub-tab switch, a toggle or a chip never
 * sends a request.
 */
export const NewOverview = ({
  timeframe,
  summaryResult,
  onTopAppsOpened,
  onOpenQueries,
  onOpenQueriesForUser,
  onOpenQueriesForApp,
}: NewOverviewProps) => {
  const ingestQuery = useCachedAppFunction<IngestQueryByDataTypeRow[]>({
    // eslint-disable-next-line noSecrets/no-secrets -- App Function name, not a secret
    name: "overviewIngestQueryByDataType",
    data: timeframe,
  });
  const retain = useCachedAppFunction<RetainByDataTypeRow[]>({ name: "overviewRetainByDataType", data: timeframe });
  const trend = useCachedAppFunction<TrendByBucketResponse>({ name: "overviewTrendByBucket", data: timeframe });
  const bucketCost = useCachedAppFunction<BucketCostResponse>({ name: "overviewBucketCost", data: timeframe });
  const billedApps = useCachedAppFunction<BilledServiceAppBreakdownRow[]>({
    // eslint-disable-next-line noSecrets/no-secrets -- App Function name, not a secret
    name: "attributionBilledServiceAppBreakdown",
    data: timeframe,
  });
  const costByUser = useCachedAppFunction<CostByUserRow[]>({ name: "overviewCostByUser", data: timeframe });
  // Same cached key as the app shell's banner read: no second request.
  const rateCard = useCachedAppFunction<ResolvedRateCard>({ name: "getRateCard", data: {} });

  const [subTab, setSubTab] = useState<SubTab>("trend");
  const [trendDataType, setTrendDataType] = useState<TrendDataType>("Logs");
  const [trendCostType, setTrendCostType] = useState<TrendCostType>("Ingest & Process");
  // The Query series is its own request. It is made with the rest of the Overview load because the Query
  // card's "vs first half" line needs it; the Trend Query view then reads it from the session cache.
  const queryTrend = useCachedAppFunction<QueryDailyTrendRow[]>({ name: "overviewQueryDailyTrend", data: timeframe });
  // Bucket licensing: storage snapshot and scan volume, requested only once that sub-tab is open.
  const bucketStorage = useCachedAppFunction<BucketStorageSnapshot>(
    { name: "bucketStorage", data: {} },
    { enabled: subTab === "licensing" }
  );
  const bucketScans = useCachedAppFunction<BucketScanResult>(
    { name: "bucketQueryScan", data: timeframe },
    { enabled: subTab === "licensing" }
  );
  const queryTrendAsRows = useMemo(() => queryTrendRows(queryTrend.data ?? []), [queryTrend.data]);
  const dailyRows = useMemo(() => trend.data && queryTrend.data ? [...trend.data.rows, ...queryTrendAsRows] : undefined,
    [trend.data, queryTrend.data, queryTrendAsRows]);
  const planning = useTrendPlanning(timeframe, dailyRows, trend.isError || queryTrend.isError);
  const trendIsQuery = trendCostType === "Query";
  const [bucketChip, setBucketChip] = useState<BucketChip>("All");

  // The census (App.tsx) is not part of the Overview load: it starts when Top apps opens.
  useEffect(() => {
    if (subTab === "apps") onTopAppsOpened();
  }, [subTab, onTopAppsOpened]);

  const kpis = useMemo(
    () => overviewKpis(ingestQuery.data ?? [], retain.data ?? []),
    [ingestQuery.data, retain.data]
  );
  const unitCosts = useMemo(() => kpiUnitCosts(ingestQuery.data ?? [], retain.data ?? []), [ingestQuery.data, retain.data]);
  // Change in each unit cost, second half vs first half of the window, from rows already loaded. Ingest & Process
  // and Retain come from the trend response; Query only once its daily series has been loaded (Trend > Query).
  const unitCostChanges = useMemo<KpiUnitCostChanges>(() => {
    if (planning.baseline.mode !== "halves") {
      return baselineUnitChanges(planning.baseline.rows ?? [], unitCosts);
    }
    const rows = trend.data?.rows ?? [];
    return {
      query: queryTrend.data ? unitCostChange(queryTrendAsRows, "Query") : null,
      ingest: unitCostChange(rows, "Ingest & Process"),
      retain: unitCostChange(rows, "Retain"),
    };
  }, [trend.data, queryTrend.data, queryTrendAsRows, planning.baseline.mode, planning.baseline.rows, unitCosts]);
  const kpiLoading = ingestQuery.isLoading || retain.isLoading;

  // Bug #7 (as in R4): the rates' currency, shown where the mockup shows a unit.
  const currencyLabel = useMemo(() => {
    const card = rateCard.data;
    if (!card) return rateCurrencyLabel(null, undefined);
    const all = Object.values(card.rates ?? {}).flatMap((byCapability) => Object.values(byCapability ?? {}));
    return ratesCurrencyLabel(card, all) ?? rateCurrencyLabel(card, undefined);
  }, [rateCard.data]);

  const firstError =
    // The Query series only feeds a card line unless the Trend Query view is open, so its failure alone is not a page error.
    ingestQuery.error ?? retain.error ?? trend.error ?? (subTab === "trend" && trendIsQuery ? queryTrend.error : undefined) ?? bucketCost.error ?? billedApps.error ?? costByUser.error;
  const period = periodText(timeframe.from, timeframe.to);

  return (
    <div className="new-overview">
      {firstError && (
        <MessageContainer variant="critical">
          <MessageContainer.Title>Failed to load Overview data</MessageContainer.Title>
          <MessageContainer.Description>{firstError.message}</MessageContainer.Description>
        </MessageContainer>
      )}
      <OverviewKpiCards kpis={kpis} unitCosts={unitCosts} unitCostChanges={unitCostChanges} comparisonLabel={planning.label}
        baselineTotals={ingestQuery.data && retain.data ? planning.totals : undefined} periodText={period} loading={kpiLoading} />
      <div className="new-overview__subtabs">
        <ToggleButtonGroup value={subTab} onChange={(v) => setSubTab(v as SubTab)} aria-label="Overview sections">
          <ToggleButtonGroup.Item value="trend">Trend</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="buckets">Top buckets</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="licensing">Bucket strategy</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="apps">Top apps</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="users">Top 10 users</ToggleButtonGroup.Item>
        </ToggleButtonGroup>
      </div>
      <Surface elevation="raised" padding={12} className="new-overview__panel">
        {subTab === "trend" && (
          <OverviewTrendPanel
            baseline={planning.baseline}
            timeframe={timeframe}
            rows={trendIsQuery ? queryTrendAsRows : trend.data?.rows ?? []}
            loading={trendIsQuery ? queryTrend.isLoading || (!queryTrend.data && !queryTrend.error) : trend.isLoading}
            currencyLabel={currencyLabel}
            dataType={trendDataType}
            onDataTypeChange={setTrendDataType}
            costType={trendCostType}
            onCostTypeChange={setTrendCostType}
          />
        )}
        {subTab === "trend" && (trendIsQuery ? queryTrend.data : trend.data) && (
          <SpendSpikeDetails currencyLabel={currencyLabel} rows={trendIsQuery ? queryTrendAsRows : trend.data?.rows ?? []} from={timeframe.from} to={timeframe.to} costType={trendCostType} dataType={trendDataType} />
        )}
        {subTab === "buckets" && (
          <OverviewTopBucketsPanel
            rows={bucketCost.data?.rows ?? []}
            loading={bucketCost.isLoading}
            chip={bucketChip}
            onChipChange={setBucketChip}
          />
        )}
        {subTab === "licensing" && (
          <OverviewLicensingPanel
            storage={bucketStorage}
            scans={bucketScans}
            rateCard={rateCard}
            billing={trend}
            timeframe={timeframe}
          />
        )}
        {subTab === "apps" && (
          <OverviewTopAppsPanel
            rows={billedApps.data ?? []}
            loading={billedApps.isLoading}
            queryTotalUsd={kpis.query.total}
            assetRows={summaryResult.data?.rows ?? []}
            // Also "loading" in the render before the gated request starts.
            assetsLoading={summaryResult.isLoading || (!summaryResult.data && !summaryResult.error)}
            onOpenQueries={onOpenQueriesForApp}
          />
        )}
        {subTab === "users" && (
          <OverviewTopUsersPanel
            rows={costByUser.data ?? []}
            loading={costByUser.isLoading}
            queryTotalUsd={kpis.query.total}
            periodText={period}
            onOpenQueries={onOpenQueries}
            onOpenUser={onOpenQueriesForUser}
          />
        )}
      </Surface>
    </div>
  );
};
