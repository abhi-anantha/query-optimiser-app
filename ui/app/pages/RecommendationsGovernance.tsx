import React, { useMemo, useState } from "react";
import { useCachedAppFunction } from "../lib/appFunctionCache";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong } from "@dynatrace/strato-components/typography";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { TrueDuplicateTable } from "../components/recommendations/TrueDuplicateTable";
import type { TrueDuplicateRowWithId } from "../components/recommendations/TrueDuplicateTable";
import { ZombieQueryTable } from "../components/recommendations/ZombieQueryTable";
import type { ZombieQueryRowWithId } from "../components/recommendations/ZombieQueryTable";
import { HighRefreshDashboardTable } from "../components/recommendations/HighRefreshDashboardTable";
import type { HighRefreshDashboardRowWithId } from "../components/recommendations/HighRefreshDashboardTable";
import { MissingBestPracticesTable } from "../components/recommendations/MissingBestPracticesTable";
import type { MissingBestPracticesRowWithId } from "../components/recommendations/MissingBestPracticesTable";
import { LogToMetricCandidateTable } from "../components/recommendations/LogToMetricCandidateTable";
import type { LogToMetricCandidateRowWithId } from "../components/recommendations/LogToMetricCandidateTable";
import { LiveLogLicensingAdvisor, type LogBucketColumnPreferences } from "../components/recommendations/LiveLogLicensingAdvisor";
import { ScopeDisclosure } from "../components/recommendations/ScopeDisclosure";
import { RecommendationDetailPanel } from "../components/recommendations/RecommendationDetailPanel";
import type { DetailContent } from "../components/recommendations/RecommendationDetailPanel";
import { RealQueryDqlField } from "../components/shared/RealQueryDqlField";
import { DetailWorkspace } from "../components/shared/DetailWorkspace";
import { InfoTooltip } from "../components/InfoTooltip";
import { buildAnomalyOptimiserAppLink } from "../lib/deepLink";
import { formatGiB, formatSharePercent, formatUsd, maskEmail } from "../lib/format";
import type {
  HighRefreshDashboardRow,
  LogToMetricCandidateRow,
  MissingBestPracticesRow,
  TableCoverageResult,
  TrueDuplicateRow,
  ZombieQueryRow,
} from "../types/recommendations";

// Phase 24, Part C: plain-language explanations for metrics that expose internal
// mechanics without saying what they mean — grounded in the REAL implementing logic
// (recommendationsHighRefreshDashboard.function.ts / recommendationsLogToMetricCandidate
// .function.ts / recommendationsMissingBestPractices.function.ts), not invented. Surfaced
// via InfoTooltip — a component already proven to render in this app (Overview's
// SummaryCards.tsx) rather than a new, unproven mechanism (rule #46's own caution
// against introducing anything untested).
const MISSING_BEST_PRACTICES_EXPLANATION =
  "Flags a query once 2 or more of these fire together: Unbounded scan limit " +
  "(no scanLimitGBytes cap, or scanLimitGBytes:-1), No sampling ratio (reads every " +
  "matching record instead of a statistical subset), No bucket restriction (scans the " +
  "table's full retained volume instead of one bucket), No field selection (returns " +
  "every field instead of only the ones actually used). Any single flag alone is often " +
  "a legitimate choice — 2+ together is a real, avoidable cost pattern. Fix the SPECIFIC " +
  "flags listed for a given query, not a full rewrite. Covers every app context " +
  "(dashboards, notebooks, Davis Anomaly Detector, workflows, Query API) on equal " +
  "terms — ranked by average scanned GiB per execution, not cumulative " +
  "scanned volume, because a high-frequency automation source can out-scan a far more " +
  "wasteful low-frequency human query on cumulative volume alone.";
const HIGH_REFRESH_WINDOWS_EXPLANATION =
  "Counts distinct 30-minute windows in which this exact query ran 25 or more times " +
  "(the real threshold this check uses). More flagged windows means the pattern recurs " +
  "across the timeframe, not just once. A high count is a real signal the dashboard's " +
  "refresh interval may be set shorter than the query's real cost justifies — check that " +
  "interval for the tile(s) running this query.";
const HIGH_REFRESH_BURST_DENSITY_EXPLANATION =
  "Average executions per flagged 30-minute window (total executions ÷ windows " +
  "flagged). A high value points to one especially aggressive refresh source; a value " +
  "closer to the 25-execution threshold across many windows suggests the whole " +
  "dashboard's refresh cadence needs revisiting, not just one tile.";
const SCAN_SHARE_EXPLANATION =
  "This pattern's own scanned volume divided by the tenant's total Logs+Spans " +
  "on-demand scan volume in the selected timeframe. Puts a raw GiB number in " +
  "real, tenant-relative context — a large number can be a small real share on a big " +
  "tenant, or vice versa. This is a signal for prioritising conversion work, not proof " +
  "that any single query should become a metric — high frequency alone doesn't confirm " +
  "that.";

export interface RecommendationsGovernanceProps extends LogBucketColumnPreferences {
  /** Live value from the app-level TimeframeSelector — same wiring as every other tab
   * (all 6 Phase 6 functions receive it via resolveTimeRange(payload), none hardcoded).
   * Also passed to the licensing data provider; reviewed imports explicitly identify
   * their own period. */
  timeframe: { from: string; to: string };
}

// Requested directly by the user: each table row, when clicked, opens a real detail
// panel showing the full (untruncated) configuration/DQL and a real document hyperlink
// where available. State for "which row, from which table" is lifted to this common
// ancestor (rule #57 — the same lift-to-parent convention already used for cross-tab
// state elsewhere in this app) so exactly one shared details panel can be rendered
// regardless of which of the 5 tables the click came from (Q19-L: in the page's own
// details pane — shared/DetailWorkspace — no longer a PageLayout.Details panel). The RWIQ cost
// advisor is separate because its recommendations are per bucket, not per query.
type ActiveDetail =
  | { kind: "missingBestPractices"; row: MissingBestPracticesRowWithId }
  | { kind: "logToMetric"; row: LogToMetricCandidateRowWithId }
  | { kind: "highRefresh"; row: HighRefreshDashboardRowWithId }
  | { kind: "zombie"; row: ZombieQueryRowWithId }
  | { kind: "trueDuplicate"; row: TrueDuplicateRowWithId }
  | null;

function buildDetailContent(detail: ActiveDetail): DetailContent | null {
  if (!detail) return null;
  switch (detail.kind) {
    case "missingBestPractices": {
      // Phase 25: single case for every app context. Tile resolution
      // (api/lib/realQueryText.ts) only ever runs for dashboard-sourced rows now (see
      // runMissingBestPracticesQuery's per-row skip) — every other row's
      // realQueryStatus already arrives as the honest `not_applicable`, so this panel
      // needs no per-context branching the way the old two-case split did.
      const r = detail.row;
      return {
        title: "Missing Best Practices — Finding Detail",
        fields: [
          { label: "User", value: maskEmail(r.userEmail) },
          { label: "App Context", value: r.applicationContext || "—" },
          { label: "Executions", value: r.execCount.toLocaleString("en-US") },
          { label: "Scanned (on-demand)", value: formatGiB(r.totalScannedOnDemandGiB) },
          { label: "Avg Scanned / Execution", value: formatGiB(r.avgGiBPerExecution) },
          { label: "Flags Matched", value: String(r.sampleFlags) },
          { label: "Which Checks Failed", value: r.flaggedChecks.join("; ") || "—" },
        ],
        documentId: r.documentId || null,
        appType: r.appType || null,
        // Phase 16: same shared realQueryText mechanism now applied here as
        // High-Refresh Dashboard/True Duplicate (Phase 12-15) — see
        // api/lib/realQueryText.ts. A real, expected share of these rows have no
        // documentId at all (ad-hoc/workflow queries with no client.source), which
        // correctly resolves to the honest "inaccessible" status, not a bug.
        realQueryCandidates: r.realQueryCandidates,
        realQueryStatus: r.realQueryStatus,
        maskedQueryText: r.queryText,
      };
    }
    case "logToMetric": {
      const r = detail.row;
      return {
        title: "DQL-to-Metric Candidate — Finding Detail",
        fields: [
          { label: "Table", value: r.table },
          { label: "User", value: maskEmail(r.userEmail) },
          { label: "App Context", value: r.applicationContext || "—" },
          { label: "Executions", value: r.execCount.toLocaleString("en-US") },
          { label: "Scanned (on-demand)", value: formatGiB(r.totalScannedOnDemandGiB) },
          // Phase 20: a real ratio of two real measured values (this pattern's scan
          // volume ÷ the tenant's total logs+spans scan volume) — self-contextualising
          // on any tenant size, not a weighted/composite score.
          { label: "% of Total Scan Volume", value: formatSharePercent(r.scanSharePercent) },
        ],
        documentId: r.documentId || null,
        appType: r.appType || null,
        realQueryCandidates: r.realQueryCandidates,
        realQueryStatus: r.realQueryStatus,
        maskedQueryText: r.queryText,
      };
    }
    case "highRefresh": {
      // High-Refresh Dashboard regrouping phase — `r` is now one real DASHBOARD
      // (api/recommendationsHighRefreshDashboard.function.ts groups by documentId),
      // carrying every one of its own over-refreshing queries under `r.queries`. There
      // is no longer a single query/tile for this panel's own shared bottom
      // `RealQueryDqlField` slot to show (DetailContent's realQueryCandidates/
      // realQueryStatus/maskedQueryText are deliberately left unset below — that slot
      // renders nothing when all three are undefined), so each query is instead
      // rendered individually, in full, as its own field — same RealQueryDqlField
      // component, just once per query instead of once for the whole panel.
      const r = detail.row;
      return {
        title: "High-Refresh Dashboard — Finding Detail",
        fields: [
          { label: "Flagged Queries", value: String(r.queries.length) },
          { label: "Total Executions", value: r.totalExecutions.toLocaleString("en-US") },
          { label: "30-min Windows ≥25 Execs", value: String(r.windowsFlagged) },
          {
            label: "Avg Execs / Flagged Window (dashboard-level)",
            value: r.burstDensity.toLocaleString("en-US"),
          },
          { label: "Distinct Users", value: String(r.userCount) },
          { label: "Users", value: r.distinctUsers.map(maskEmail).join(", ") || "—" },
          {
            label: "Flagged queries on this dashboard",
            value: (
              <Flex flexDirection="column" gap={16}>
                {r.queries.map((q, index) => (
                  <Flex key={index} flexDirection="column" gap={4}>
                    <Strong>
                      Query {index + 1} of {r.queries.length}: {q.totalExecutions.toLocaleString("en-US")}{" "}
                      executions across {q.windowsFlagged} flagged {q.windowsFlagged === 1 ? "window" : "windows"},{" "}
                      {q.userCount} {q.userCount === 1 ? "user" : "users"}
                    </Strong>
                    {/* Requested directly by the user, with a real dashboard export as
                        evidence: query_string (queryText) is platform-masked by Grail —
                        every string literal replaced with "*" before it's ever recorded,
                        confirmed live. realQueryCandidates recovers every real, literal
                        candidate query from the dashboard's own document (see
                        api/lib/realQueryText.ts) — 1 in the normal case, 2+ for a
                        genuine, confirmed-live collision (Phase 12/13); queryText is the
                        honest last-resort fallback when nothing could be resolved. */}
                    <RealQueryDqlField
                      candidates={q.realQueryCandidates}
                      status={q.realQueryStatus}
                      maskedQueryText={q.queryText}
                    />
                  </Flex>
                ))}
              </Flex>
            ),
          },
        ],
        documentId: r.documentId || null,
        appType: r.appType || null,
      };
    }
    case "zombie": {
      const r = detail.row;
      const isDavisAnomalyDetector = r.applicationContext.toLowerCase().includes("detector");
      return {
        title: "High-volume Query Owner — Finding Detail",
        fields: [
          { label: "User", value: maskEmail(r.userEmail) },
          { label: "App Context", value: r.applicationContext || "—" },
          { label: "Table", value: r.table },
          { label: "Executions", value: r.execCount.toLocaleString("en-US") },
          { label: "Scanned (on-demand)", value: formatGiB(r.totalScannedOnDemandGiB) },
          {
            label: "Estimated Cost",
            value: r.costExemptReason ? (
              <Flex flexDirection="column" gap={2}>
                <div>{formatUsd(r.estimatedCostUsd)}</div>
                <div>{r.costExemptReason}</div>
              </Flex>
            ) : (
              formatUsd(r.estimatedCostUsd)
            ),
          },
          // Requested directly by the user: this finding type is mostly driven by
          // Davis Anomaly Detector query activity, so point the user to the
          // dedicated sibling app for detector-level configuration/optimisation
          // whenever a row's own real App Context identifies it as detector-sourced —
          // the same guidance already shown for this asset type on Asset Workspace.
          ...(isDavisAnomalyDetector
            ? [
                {
                  label: "Further optimisation",
                  value: (
                    <Flex flexDirection="column" gap={8}>
                      <div>
                        This query comes from Davis Anomaly Detector query activity.
                        Detector configuration and optimisation is handled by the
                        dedicated Anomaly Detector Optimiser app.
                      </div>
                      <a href={buildAnomalyOptimiserAppLink()} target="_blank" rel="noopener noreferrer">
                        Open Anomaly Detector Optimiser ↗
                      </a>
                    </Flex>
                  ),
                },
              ]
            : []),
        ],
        documentId: r.documentId || null,
        appType: r.appType || null,
        realQueryCandidates: r.realQueryCandidates,
        realQueryStatus: r.realQueryStatus,
        maskedQueryText: r.queryText,
      };
    }
    case "trueDuplicate": {
      const r = detail.row;
      return {
        title: "Duplicate Query Detection — Finding Detail",
        fields: [
          {
            label: "Finding",
            value: r.findingType === "TRUE_DUPLICATE" ? "True Duplicate" : "Shared Asset OK",
          },
          { label: "Table", value: r.table || "—" },
          { label: "App Context", value: r.applicationContext || "—" },
          { label: "Users", value: r.distinctUsers.map(maskEmail).join(", ") || "—" },
          { label: "Executions", value: r.execCount.toLocaleString("en-US") },
          { label: "Scanned (on-demand)", value: formatGiB(r.totalScannedOnDemandGiB) },
          {
            label: "Estimated Cost",
            value: r.costExemptReason ? (
              <Flex flexDirection="column" gap={2}>
                <div>{formatUsd(r.estimatedCostUsd)}</div>
                <div>{r.costExemptReason}</div>
              </Flex>
            ) : (
              formatUsd(r.estimatedCostUsd)
            ),
          },
          // Real shape difference from the other 4 tables: this finding can span
          // MULTIPLE documents (that's the whole point of the True Duplicate vs.
          // Shared Asset OK distinction), so it uses documentIds (plural), not a single
          // documentId/appType pair — see RecommendationDetailPanel.tsx's own handling.
          //
          // Real data-integrity fix (reported directly by the user): normalizedQuery is
          // a lossy GROUPING KEY (lowercased, every digit run replaced with "?",
          // newlines flattened) used to detect duplicates across minor variations — it
          // is not, and was previously mislabeled as, "Full DQL". Shown here under its
          // own honest label instead; the actual "Full DQL" field below now shows a
          // real, unmodified sample execution's query text (see
          // api/recommendationsTrueDuplicate.function.ts's own comment for the full
          // story).
          { label: "Normalized Query Pattern", value: r.normalizedQuery },
        ],
        // Q20-D2: sorted — collectDistinct() order is not stable between runs.
        documentIds: [...r.distinctDocIds].sort().map((documentId) => ({ documentId, appType: r.appType })),
        // Same real platform-masking fix as the highRefresh case above — realQueryCandidates
        // is every genuine literal candidate query when resolvable (1 normally, 2+ for
        // a real collision), sampleQueryText (itself real and unmodified by this app,
        // but still platform-masked) is the honest last-resort fallback.
        realQueryCandidates: r.realQueryCandidates,
        realQueryStatus: r.realQueryStatus,
        maskedQueryText: r.sampleQueryText,
      };
    }
    default:
      return null;
  }
}

export const RecommendationsGovernance = ({ timeframe, columnVisibility, onColumnVisibilityChange }: RecommendationsGovernanceProps) => {
  const trueDuplicate = useCachedAppFunction<TrueDuplicateRow[]>({
    name: "recommendationsTrueDuplicate",
    data: timeframe,
  });
  const zombieQuery = useCachedAppFunction<ZombieQueryRow[]>({
    name: "recommendationsZombieQuery",
    data: timeframe,
  });
  const highRefresh = useCachedAppFunction<HighRefreshDashboardRow[]>({
    name: "recommendationsHighRefreshDashboard",
    data: timeframe,
  });
  // Phase 25: single function covering every app context — the former separate
  // notebook-scoped function was removed (see recommendationsMissingBestPractices
  // .function.ts's own Phase 25 comment).
  const missingBestPractices = useCachedAppFunction<MissingBestPracticesRow[]>({
    name: "recommendationsMissingBestPractices",
    data: timeframe,
  });
  const logToMetric = useCachedAppFunction<LogToMetricCandidateRow[]>({
    name: "recommendationsLogToMetricCandidate",
    data: timeframe,
  });
  // Real bug fix: the two ScopeDisclosure banners below used to show a hardcoded,
  // frozen percentage/count captured from one tenant at one point in time — wrong on
  // any other tenant, and stale here as more data accumulates. This fetches the same
  // real coverage figures live, every time.
  const tableCoverage = useCachedAppFunction<TableCoverageResult>({
    name: "recommendationsTableCoverage",
    data: timeframe,
  });

  const [activeDetail, setActiveDetail] = useState<ActiveDetail>(null);
  const detailContent = useMemo(() => buildDetailContent(activeDetail), [activeDetail]);

  const firstError =
    trueDuplicate.error ??
    zombieQuery.error ??
    highRefresh.error ??
    missingBestPractices.error ??
    logToMetric.error;

  const coverage = useMemo(() => {
    const data = tableCoverage.data;
    if (!data || data.totalSuccessfulExecutions === 0) return null;
    const notCoveredText = (coveredExecutions: number) => {
      const notCovered = data.totalSuccessfulExecutions - coveredExecutions;
      const pct = (notCovered / data.totalSuccessfulExecutions) * 100;
      return `~${pct.toFixed(1)}% (${notCovered.toLocaleString("en-US")} of ${data.totalSuccessfulExecutions.toLocaleString("en-US")})`;
    };
    return {
      notCoveredByLogsOnly: notCoveredText(data.logsExecutions),
      notCoveredByLogsAndSpans: notCoveredText(data.logsAndSpansExecutions),
    };
  }, [tableCoverage.data]);

  // Q19-L — fills the shell's bounded tab panel: the sections scroll in the left column
  // and the one shared details pane sits beside them while any row is selected
  // (shared/DetailWorkspace). The content column stays mounted in place while the pane
  // opens/closes, so neither the scroll position nor any table is reset.
  return (
    <DetailWorkspace
      onClose={() => setActiveDetail(null)}
      detail={
        activeDetail &&
        detailContent && (
          <RecommendationDetailPanel
            content={detailContent}
            contentKey={`${activeDetail.kind}:${activeDetail.row.id}`}
            onClose={() => setActiveDetail(null)}
          />
        )
      }
    >
      <Flex flexDirection="column" gap={24}>
        {firstError && (
          <MessageContainer variant="critical">
            <MessageContainer.Title>Failed to load Recommendations data</MessageContainer.Title>
            <MessageContainer.Description>{firstError.message}</MessageContainer.Description>
          </MessageContainer>
        )}

        <Paragraph>
          Findings are grouped by rule, not by entity, with bucket storage and RWIQ eligibility
          last. This tab is read-only and directional — there are no in-app "fix it"
          actions; click any row (except the RWIQ cost advisor, which is bucket-level, not
          per-query) to see its full configuration and DQL, and a real link to the source
          dashboard/notebook wherever a document id is available.
        </Paragraph>

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>
            Missing Best Practices
            <InfoTooltip text={MISSING_BEST_PRACTICES_EXPLANATION} />
          </Heading>
          <Paragraph>
            Logs queries matching 2 or more of: unbounded scan limit, no sampling ratio, no
            bucket restriction, or no field selection — each a real, avoidable driver of
            scan cost. Covers every app context (dashboards, notebooks, Davis Anomaly
            Detector, workflows, Query API) on equal terms, ranked by average scanned GiB
            per execution — see the tooltip above for why.
          </Paragraph>
          <ScopeDisclosure>
            This check evaluates <Strong>Logs</Strong> query activity only.{" "}
            {coverage ? (
              <>
                It does not evaluate the remaining <Strong>{coverage.notCoveredByLogsOnly}</Strong> of
                this tenant's successful query executions that run on other tables — those
                are not evaluated by this check, not confirmed issue-free.
              </>
            ) : (
              "It does not evaluate query executions on other tables — those are not evaluated by this check, not confirmed issue-free."
            )}
          </ScopeDisclosure>
          <MissingBestPracticesTable
            rows={missingBestPractices.data ?? []}
            loading={missingBestPractices.isLoading}
            activeRowId={activeDetail?.kind === "missingBestPractices" ? activeDetail.row.id : null}
            onActiveRowChange={(row) =>
              setActiveDetail(row ? { kind: "missingBestPractices", row } : null)
            }
          />
        </Flex>

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>
            DQL-to-Metric Candidate
            <InfoTooltip text={SCAN_SHARE_EXPLANATION} />
          </Heading>
          <Paragraph>
            High-frequency (100+ executions) aggregation-pattern queries on Logs and
            Spans — candidates for conversion to a cheaper metric extraction rule. See
            the scope note below.
          </Paragraph>
          <ScopeDisclosure>
            This check evaluates <Strong>Logs and Spans</Strong> query activity only.{" "}
            {coverage ? (
              <>
                It does not evaluate the remaining <Strong>{coverage.notCoveredByLogsAndSpans}</Strong>{" "}
                of this tenant's successful query executions that run on other tables —
                those are not evaluated by this check, not confirmed issue-free.
              </>
            ) : (
              "It does not evaluate query executions on other tables — those are not evaluated by this check, not confirmed issue-free."
            )}
          </ScopeDisclosure>
          <LogToMetricCandidateTable
            rows={logToMetric.data ?? []}
            loading={logToMetric.isLoading}
            activeRowId={activeDetail?.kind === "logToMetric" ? activeDetail.row.id : null}
            onActiveRowChange={(row) => setActiveDetail(row ? { kind: "logToMetric", row } : null)}
          />
        </Flex>

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>High-Refresh Dashboard</Heading>
          <Paragraph>
            Dashboard queries executed 25 or more times within a single 30-minute window —
            a likely auto-refresh interval set too aggressively for the query's real cost.
            "30-min Windows ≥25 Execs"<InfoTooltip text={HIGH_REFRESH_WINDOWS_EXPLANATION} />{" "}
            and "Avg Execs / Flagged Window"
            <InfoTooltip text={HIGH_REFRESH_BURST_DENSITY_EXPLANATION} /> in the table below
            are explained by their own tooltips.
          </Paragraph>
          <HighRefreshDashboardTable
            rows={highRefresh.data ?? []}
            loading={highRefresh.isLoading}
            activeRowId={activeDetail?.kind === "highRefresh" ? activeDetail.row.id : null}
            onActiveRowChange={(row) => setActiveDetail(row ? { kind: "highRefresh", row } : null)}
          />
        </Flex>

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>High-volume Query Owner</Heading>
          <Paragraph>
            The highest-<Strong>cost</Strong> queries in this tenant, grouped by their one
            owner or automation source, with fair representation across every real source
            so a single high-activity source (e.g. Davis Anomaly Detector) can't crowd out
            lower-cost sources (e.g. dashboards or notebooks) entirely. Ranked by real
            cost, not raw execution count — Phase 27 found execution count alone let one
            source occupy every slot and excluded genuinely expensive queries from other
            sources in favour of merely frequent, low-cost ones. Queries on a table this
            app has confirmed is almost never separately billed (e.g. Metrics, or Davis's
            own problem-polling activity) are excluded from this ranking, since they have
            no real cost to rank by — that activity is still visible elsewhere in the app,
            just not competing for a slot here. This does not verify that no other user
            depends on the query — confirm that with the listed owner directly before
            treating a row as safe to change or retire.
          </Paragraph>
          <ZombieQueryTable
            rows={zombieQuery.data ?? []}
            loading={zombieQuery.isLoading}
            activeRowId={activeDetail?.kind === "zombie" ? activeDetail.row.id : null}
            onActiveRowChange={(row) => setActiveDetail(row ? { kind: "zombie", row } : null)}
          />
        </Flex>

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>Duplicate Query Detection</Heading>
          <Paragraph>
            Queries with the same normalized DQL text, run by more than one user. Multiple
            <Strong> users</Strong> alone is not a problem — that is a shared utility asset (
            <Strong>Shared Asset OK</Strong>). It only becomes a real duplicate (
            <Strong>True Duplicate</Strong>) when the same query independently exists in more than
            one <Strong>document</Strong> — compare the Users and Documents columns, not just one of
            them.
          </Paragraph>
          <TrueDuplicateTable
            rows={trueDuplicate.data ?? []}
            loading={trueDuplicate.isLoading}
            activeRowId={activeDetail?.kind === "trueDuplicate" ? activeDetail.row.id : null}
            onActiveRowChange={(row) => setActiveDetail(row ? { kind: "trueDuplicate", row } : null)}
          />
        </Flex>

        <LiveLogLicensingAdvisor timeframe={timeframe} columnVisibility={columnVisibility} onColumnVisibilityChange={onColumnVisibilityChange} />
      </Flex>
    </DetailWorkspace>
  );
};
