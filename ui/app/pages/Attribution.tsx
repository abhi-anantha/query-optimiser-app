import React, { useState } from "react";
import { useCachedAppFunction, type CachedAppFunctionResult } from "../lib/appFunctionCache";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong } from "@dynatrace/strato-components/typography";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { Switch } from "@dynatrace/strato-components/forms";
import { NullContextBreakdownTable } from "../components/attribution/NullContextBreakdownTable";
import { ServiceAppBreakdownTable } from "../components/attribution/ServiceAppBreakdownTable";
import { BilledServiceAppBreakdownTable } from "../components/attribution/BilledServiceAppBreakdownTable";
import { BuiltInViewBreakdownTable } from "../components/attribution/BuiltInViewBreakdownTable";
import { ScanVolumeTable } from "../components/overview/ScanVolumeTable";
import { AssetWorkspaceTable } from "../components/assetWorkspace/AssetWorkspaceTable";
import type { AssetWorkspaceRowWithId } from "../components/assetWorkspace/AssetWorkspaceTable";
import { AssetWorkspaceDetailPanel } from "../components/assetWorkspace/AssetWorkspaceDetailPanel";
import { DetailWorkspace } from "../components/shared/DetailWorkspace";
import type {
  BilledServiceAppBreakdownRow,
  BuiltInViewBreakdownRow,
  NullContextBreakdownRow,
  ServiceAppBreakdownRow,
} from "../types/attribution";
import type { ScanVolumeByTableRow } from "../types/overview";
import type { AssetWorkspaceSummaryResult } from "../types/assetWorkspace";

// Phase 26c follow-up: same real asset-type label Asset Workspace's own
// classifyAssetType (api/assetWorkspaceSummary.function.ts) produces — matched here to
// filter down to just that section, not re-implemented.
const QUERY_API_INTEGRATION_ASSET_TYPE = "Query API / Integration";

// eslint-disable-next-line noSecrets/no-secrets -- App Function name, not a secret
const SERVICE_APP_BREAKDOWN_FUNCTION_NAME = "attributionServiceAppBreakdown";
// eslint-disable-next-line noSecrets/no-secrets -- App Function name, not a secret
const BILLED_SERVICE_APP_BREAKDOWN_FUNCTION_NAME = "attributionBilledServiceAppBreakdown";

export interface AttributionProps {
  /** Live value from the app-level TimeframeSelector, same wiring as the Overview tab
   * (Bug #2 fix pattern) — App Functions have no implicit timeframe otherwise. */
  timeframe: { from: string; to: string };
  /** Q20 P5 — the app-level shared `assetWorkspaceSummary` fetch (App.tsx), the same
   * result Asset Workspace and Quadrant read, instead of a separate call from here. */
  summaryResult: CachedAppFunctionResult<AssetWorkspaceSummaryResult>;
}

export const Attribution = ({ timeframe, summaryResult: assetWorkspace }: AttributionProps) => {
  const [showCostBySource, setShowCostBySource] = useState(false);
  const nullContext = useCachedAppFunction<NullContextBreakdownRow[]>({
    name: "attributionNullContextBreakdown",
    data: timeframe,
  });
  const serviceApp = useCachedAppFunction<ServiceAppBreakdownRow[]>({
    name: SERVICE_APP_BREAKDOWN_FUNCTION_NAME,
    data: timeframe,
  });
  const billedServiceApp = useCachedAppFunction<BilledServiceAppBreakdownRow[]>({
    name: BILLED_SERVICE_APP_BREAKDOWN_FUNCTION_NAME,
    data: timeframe,
  });
  // Quadrant Build Plan Q4c (2026-09-23), Part C1 — additive detail alongside
  // billedServiceApp above, never replacing it: the real built-in-tool-view slugs
  // (e.g. "logs-events") that billedServiceApp folds into their parent app context.
  const builtInView = useCachedAppFunction<BuiltInViewBreakdownRow[]>({
    name: "attributionBuiltInViewBreakdown",
    data: timeframe,
  });
  // Requested directly by the user: moved from Rate Card Validation to sit under
  // "Actual Billed Cost by Service and App" — reuses the existing, already-validated
  // backend function and table component verbatim, no new query logic.
  const scanVolume = useCachedAppFunction<ScanVolumeByTableRow[]>({
    // eslint-disable-next-line noSecrets/no-secrets -- App Function name, not a secret
    name: "overviewScanVolumeByTable",
    data: timeframe,
  });
  // Phase 26c follow-up: reuses Asset Workspace's own existing backend function and
  // table/detail-panel components verbatim (same pattern as scanVolume's own "moved
  // from Rate Card Validation" precedent above) — no new query logic, no duplicated
  // classification. Filtered client-side to the one real asset-type section requested.
  // Phase 27d: assetWorkspaceSummary now returns an AssetWorkspaceSummaryResult wrapper
  // (rows + real failure metadata) rather than a bare array — see
  // ui/app/pages/AssetWorkspace.tsx's own comment for why. Q20 P5: that result is now
  // the app-level shared fetch passed in as `summaryResult` (see AttributionProps).
  const [activeQueryApiRow, setActiveQueryApiRow] = useState<AssetWorkspaceRowWithId | null>(null);

  const rows = nullContext.data ?? [];
  const serviceAppRows = serviceApp.data ?? [];
  const billedServiceAppRows = billedServiceApp.data ?? [];
  const builtInViewRows = builtInView.data ?? [];
  const queryApiIntegrationRows = (assetWorkspace.data?.rows ?? []).filter(
    (row) => row.assetType === QUERY_API_INTEGRATION_ASSET_TYPE
  );

  // Q19-L — fills the shell's bounded tab panel: the sections scroll in the left column
  // and the Query API / Integration details pane sits beside them while a row is
  // selected (shared/DetailWorkspace — see AssetWorkspace.tsx for why this no longer
  // needs the old always-rendered `PageLayout.Details` + `collapsed` workaround).
  return (
    <DetailWorkspace
      onClose={() => setActiveQueryApiRow(null)}
      detail={
        activeQueryApiRow && (
          <AssetWorkspaceDetailPanel row={activeQueryApiRow} onClose={() => setActiveQueryApiRow(null)} />
        )
      }
    >
      <Flex flexDirection="column" gap={24}>
        {(nullContext.error ?? serviceApp.error ?? billedServiceApp.error ?? builtInView.error ?? scanVolume.error ?? assetWorkspace.error) && (
          <MessageContainer variant="critical">
            <MessageContainer.Title>Failed to load Attribution data</MessageContainer.Title>
            <MessageContainer.Description>
              {
                (nullContext.error ?? serviceApp.error ?? billedServiceApp.error ?? builtInView.error ?? scanVolume.error ?? assetWorkspace.error)
                  ?.message
              }
            </MessageContainer.Description>
          </MessageContainer>
        )}

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>Actual Billed Cost by Service and App</Heading>
          <Paragraph>
            Actual Query billing events, classified directly from the service/app context
            already present on each billing event — no join to execution metadata is
            needed or performed. Billed Cost applies the live Query rate card to actual
            billed volume, so this has no top-N event sampling limit. This is the real,
            authoritative cost breakdown on this tab — the two "Estimated" sections below
            derive their numbers a different way (execution count and scanned volume, not
            real billing events) and are shown for cross-checking, not as the primary
            figure. Activity from a built-in Dynatrace view (e.g. Logs & Events) is
            grouped here under its parent app; see the more detailed breakdown by
            individual view directly below.
          </Paragraph>
          <BilledServiceAppBreakdownTable
            rows={billedServiceAppRows}
            loading={billedServiceApp.isLoading}
          />
        </Flex>

        <Flex flexDirection="column" gap={8}>
          <Heading level={4}>Built-in View Detail</Heading>
          <Paragraph>
            The same real activity above, broken down by the specific built-in view a
            person browsed (e.g. Logs & Events) rather than only its parent app — additive
            detail, not a replacement for the table above.
          </Paragraph>
          {builtInViewRows.length === 0 && !builtInView.isLoading ? (
            <Paragraph>No real built-in-view activity currently has measured cost.</Paragraph>
          ) : (
            <BuiltInViewBreakdownTable rows={builtInViewRows} loading={builtInView.isLoading} />
          )}
        </Flex>

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>Scan Volume by Table</Heading>
          <ScanVolumeTable rows={scanVolume.data ?? []} loading={scanVolume.isLoading} />
        </Flex>

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>Query API / Integration</Heading>
          <Paragraph>
            Real per-integration rows from the Asset Workspace tab's own aggregation, every
            dashboard/notebook/detector/workflow-driven query excluded, so this is
            genuinely API/tool-driven activity only: the <code>dtctl</code> CLI, MCP
            clients, IDE plugins, and any other real integration identity found in this
            tenant's data, plus an honestly-labeled "Unattributed query activity" remainder
            where no integration identity could be recovered. Browsing a built-in Dynatrace
            app or view is excluded here too — see "Actual Billed Cost by Service and App"
            above for that activity instead. See the Asset Workspace tab for the same
            table with its full detail panel and the other 4 asset types.
          </Paragraph>
          {queryApiIntegrationRows.length === 0 && !assetWorkspace.isLoading ? (
            <Paragraph>No real Query API / Integration assets currently have cost or findings.</Paragraph>
          ) : (
            <AssetWorkspaceTable
              rows={queryApiIntegrationRows}
              loading={assetWorkspace.isLoading}
              activeRowId={activeQueryApiRow?.id ?? null}
              onActiveRowChange={setActiveQueryApiRow}
            />
          )}
        </Flex>

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>Cost by Service and App (Estimated)</Heading>
          <Paragraph>
            Not actual billed cost — an estimate derived from each query execution's own
            scanned volume (the same execution count and scanned-bytes figures shown on
            the Query Inventory tab), multiplied by the live Query rate card, and grouped
            by known Dynatrace application or service. See "Actual Billed Cost by Service
            and App" above for the real, billing-event-based figure. Notebook, Dashboard,
            Workflow, Anomaly Detector, and MCP are shown separately. Other named
            Dynatrace applications and services use their real context name with only the{" "}
            <code>dt.</code> or <code>dynatrace.</code> prefix removed. Metrics queries
            correctly contribute $0 under the Dynatrace billing model.
          </Paragraph>
          <ServiceAppBreakdownTable rows={serviceAppRows} loading={serviceApp.isLoading} />
        </Flex>

        <Flex flexDirection="column" gap={8}>
          {/* Phase 9, Step 11: rebuilt from an execution-count/scanned-bytes breakdown
              into a real cost breakdown — real user feedback that the prior framing was
              "very unclear." Rows with $0 estimated cost are excluded backend-side.
              Real bug fix: a row is no longer forced into an opaque "(unattributed)"
              bucket just because it has no known service/automation context — it now
              falls back to the real user who ran it (a standard field on every
              tenant's data, not specific to this one), and only falls back further to
              "(unattributed)" if neither is available. */}
          <Switch value={showCostBySource} onChange={setShowCostBySource}>
            Show detailed Cost by Source
          </Switch>
          {showCostBySource && (
            <>
              <Heading level={3}>Cost by Source (Estimated)</Heading>
              <Paragraph>
                Not actual billed cost — the same execution-count and scanned-volume-based
                estimate as "Cost by Service and App" above, broken down by individual
                source instead of grouped by app. Query executions with no{" "}
                <code>client.application_context</code> are grouped here by the best real
                identity available: a known automation/service context (
                <code>client.internal_service_context</code>) where set, otherwise the
                real user who ran the query, otherwise "(unattributed)". The{" "}
                <Strong>Query Pool</Strong> column shows how the query reached Grail, including API,
                Dashboards, and Automation. Sources with $0 estimated cost are not shown.
              </Paragraph>
              <NullContextBreakdownTable rows={rows} loading={nullContext.isLoading} />
            </>
          )}
        </Flex>
      </Flex>
    </DetailWorkspace>
  );
};
