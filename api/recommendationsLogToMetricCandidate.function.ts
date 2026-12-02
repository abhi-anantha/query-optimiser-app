import { resolveTimeRange, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import { billedCostShare, loadExecutionGroups, looksAggregatable, type ExecutionGroup } from "./lib/executionGroups";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRealQueryText, type RealQueryCandidate, type RealQueryResolutionStatus } from "./lib/realQueryText";
import { maskEmail } from "./lib/maskEmail";
import { resolveIntegrationIdentity } from "./lib/integrationIdentity";

// Verbatim port of Master Notebook section "Governance — Log-to-metric conversion
// candidates" — high-frequency aggregation-pattern queries on logs/spans. Timeframe
// applied via runDql's defaultTimeframeStart/End, built live from the start.
//
// Phase 7a enrichment: added client.application_context and document id/app type
// (parsed from client.source, a scalar field — no nested-array risk) to the group key,
// for reference alongside each candidate.
//
// Phase 7b fix: client.application_context is genuinely null for most ad-hoc/workflow
// queries (confirmed real via the Attribution tab's null-context function output — the same
// field this app already validated in Phase 5). Coalesced here exactly as Dynatrace's
// own "Usage - Logs" reference dashboard does, rather than showing a raw "—" for most
// rows: internal_service_context first, then the raw application_context, then a real
// fallback label.
const MIN_EXECUTIONS_EXCLUSIVE = 100;
const TOP_N = 30;

/** The aggregating queries that read logs or spans, one record per execution group and table, with more than
 * MIN_EXECUTIONS_EXCLUSIVE billed executions, the TOP_N that scanned most. Built from the shared execution
 * groups (api/lib/executionGroups.ts), which hold the per-table measures. */
export function candidateGroups(groups: ExecutionGroup[]): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const group of groups) {
    if (!looksAggregatable(group.queryText)) continue;
    for (const table of ["logs", "spans"] as const) {
      const measure = group.tables[table];
      if (!(measure.ids > MIN_EXECUTIONS_EXCLUSIVE)) continue;
      records.push({
        query_string: group.queryText,
        "user.email": group.userEmail,
        table,
        resolvedAppContext: group.resolvedAppContext,
        app_type: group.appType,
        document_id: group.documentId,
        execCount: measure.ids,
        totalScannedOnDemandGiB: measure.gib,
        billedCostUsd: billedCostShare(group, measure.gib),
        sampleQueryPool: group.queryPool,
        sampleWorkflowContext: group.workflowContext,
        sampleClientContext: group.clientContext,
      });
    }
  }
  return records.sort((a, b) => toNumber(b.totalScannedOnDemandGiB) - toNumber(a.totalScannedOnDemandGiB)).slice(0, TOP_N);
}

/** The billed logs and spans scan of the whole window: the denominator of each pattern's share. */
export function totalLogsSpansGiB(groups: ExecutionGroup[]): number {
  return groups.reduce((sum, group) => sum + group.tables.logs.gib + group.tables.spans.gib, 0);
}

// Phase 20: real, scope-matched denominator for "% of total tenant scan volume": the billed logs + spans scan of the
// same window (totalLogsSpansGiB), the same table scope as the candidates (not the Overview tab's scan-volume-by-table
// total, which spans every table and would understate each pattern's share for this logs/spans-only finding).

export interface LogToMetricCandidateRow {
  queryText: string;
  userEmail: string;
  table: string;
  applicationContext: string;
  appType: string;
  documentId: string;
  execCount: number;
  totalScannedOnDemandGiB: number;
  /** The billed cost of these executions (api/lib/executionGroups.ts), priced per billing event; the share of the
   * query's cost that belongs to this table. */
  billedCostUsd: number;
  /** Phase 19: the real `query_pool` value for a sample execution (e.g. "API", "UI") —
   * used by Asset Workspace to distinguish a genuine Query API/integration-driven
   * execution from other non-document-backed activity, without changing this
   * function's own grouping/threshold logic (a pure additive sampled field, same
   * pattern as sampleAppType/sampleDocumentId from Phase 16). */
  queryPool: string;
  /** Phase 19: real workflow instance id, when present (client.workflow_context) —
   * used by Asset Workspace's Workflow detail panel. Empty for non-workflow executions. */
  workflowContext: string;
  /** Security Fix Prompt S2, Part D2 (Security_Findings.md, D-audit): previously the
   * raw client.client_context sample itself (a real internal CLI/agent identity blob,
   * e.g. `{"app":"dtctl","version":"...","agent":"..."}`) — that raw value was never
   * consumed by the UI (only by assetWorkspaceSummary.function.ts's own server-side
   * aggregation), so it left the API unnecessarily on every row. Now the already-
   * resolved, human-readable label (api/lib/integrationIdentity.ts) instead — Asset
   * Workspace's "Query API / Integration" grouping uses this directly; the raw blob
   * itself never needs to leave the server. */
  resolvedIntegrationIdentity: string;
  /** Phase 20: this pattern's totalScannedOnDemandGiB as a percentage of the tenant's
   * total logs+spans SUCCEEDED scan volume for the same real timeframe (TOTAL_SCAN_QUERY
   * above) — a real ratio of two real measured values, not a weighted/composite score
   * (explicitly rejected in Phase 16 for requiring invented weights). Makes each pattern
   * self-contextualising on any tenant size without the app guessing at scale. */
  scanSharePercent: number;
  /** Phase 16: same shared realQueryText mechanism used by True Duplicate/High-Refresh —
   * see api/lib/realQueryText.ts. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
}

export default async function (
  payload: unknown = undefined
): Promise<LogToMetricCandidateRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const timeRange = resolveTimeRange(payload);
  const groups = await loadExecutionGroups(timeRange);
  const totalScanGiB = totalLogsSpansGiB(groups);

  const rows: Omit<LogToMetricCandidateRow, "realQueryCandidates" | "realQueryStatus">[] = candidateGroups(groups).map(
    (record) => {
      const totalScannedOnDemandGiB = toNumber(record?.["totalScannedOnDemandGiB"]);
      return {
        queryText: toStr(record?.["query_string"]),
        // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): masked at the
        // API boundary — this field previously left the server unmasked.
        userEmail: maskEmail(toStr(record?.["user.email"])),
        table: toStr(record?.["table"]),
        applicationContext: toStr(record?.["resolvedAppContext"]),
        appType: toStr(record?.["app_type"]),
        documentId: toStr(record?.["document_id"]),
        execCount: toNumber(record?.["execCount"]),
        totalScannedOnDemandGiB,
        billedCostUsd: toNumber(record?.["billedCostUsd"]),
        queryPool: toStr(record?.["sampleQueryPool"]),
        workflowContext: toStr(record?.["sampleWorkflowContext"]),
        resolvedIntegrationIdentity: resolveIntegrationIdentity(toStr(record?.["sampleClientContext"])),
        scanSharePercent: totalScanGiB > 0 ? (totalScannedOnDemandGiB / totalScanGiB) * 100 : 0,
      };
    }
  );

  const resolutions = await Promise.all(
    rows.map((row) => resolveRealQueryText(row.documentId ? [row.documentId] : [], row.queryText))
  );

  return rows.map((row, index) => ({
    ...row,
    realQueryCandidates: resolutions[index].candidates,
    realQueryStatus: resolutions[index].status,
  }));
}
