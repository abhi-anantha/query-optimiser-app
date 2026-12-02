import { resolveTimeRange, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import { billedCostShare, loadExecutionGroups, TABLE_CLASSES, type ExecutionGroup } from "./lib/executionGroups";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRealQueryText, type RealQueryCandidate, type RealQueryResolutionStatus } from "./lib/realQueryText";
import { costExemptReasonForTable } from "./lib/billableTable";
import { maskEmail } from "./lib/maskEmail";
import { resolveIntegrationIdentity } from "./lib/integrationIdentity";

// Verbatim port of Master Notebook section "Governance — Zombie/hidden query
// candidates, single-owner automation". Timeframe applied via runDql's
// defaultTimeframeStart/End, built live from the start.
//
// Phase 7a enrichment: added document id/app type (parsed from client.source, same
// scalar-field pattern as True Duplicate — no nested-array risk) and a cost column to
// the group key, so a single-owner automation query can be ruled out as low-priority
// once its real cost is visible, not just its raw execution count.
//
// Phase 7b fix: client.application_context is genuinely null for most ad-hoc/workflow
// queries (confirmed real via the Attribution tab's null-context function output — the same
// field this app already validated in Phase 5). Coalesced here exactly as Dynatrace's
// own "Usage - Logs" reference dashboard does, rather than showing a raw "—" for most
// rows: internal_service_context (e.g. "dt.davis.anomaly-detector") first, then the raw
// application_context, then a real fallback label.
// Phase 8c: the Query rate is interpolated from the live, editable rate card.
//
// Phase 27, Part A — real evidence found the original execCount-based fair-share
// (below) genuinely restored context DIVERSITY (14+ real distinct contexts already
// present in a live top-30, not the "30/30 Davis" this finding started from), but left
// a real, different defect: sorting/selecting by raw execution count, even within a
// context that IS represented, systematically excludes that context's own
// highest-COST rows in favour of its highest-FREQUENCY ones. Live-confirmed example:
// a high-cost `workflow / query API / other` row with few executions was
// completely absent from the execCount-based top-30, while a low-cost row from the same
// context with many more executions occupied a slot — the exact inversion of what a finding
// about "significant repeated cost" should surface. Separately, ~11 of 30 slots
// (36.7%, live-confirmed) were being spent on contexts whose table is empirically
// near-zero-billed (`NEAR_ZERO_BILLED_TABLES`, Phase 26d) — real $0 activity given a
// guaranteed slot on equal footing with genuinely cost-bearing contexts, at the direct
// expense of that cost-bearing content. Fixed by (1) ranking/selecting by real COST
// instead of execCount, and (2) excluding near-zero-billed-table rows from the ranking
// POPULATION (not the detection gate — every row is still detected exactly as before;
// this only changes which already-qualifying rows compete for a top-30 slot), since a
// row that structurally cannot carry meaningful cost has nothing to contribute to a
// cost-ranked top-N. This does not reverse Phase 26d's own decision to never suppress a
// near-zero-billed row's real $0 display when it DOES appear — it only stops that
// activity from displacing genuinely cost-bearing rows for a limited-size ranking.
// Real, live-confirmed result: the same fair-share mechanism, now cost-sorted and
// scoped to billable tables, returns 11 real distinct contexts across a genuine top-30,
// every one with real nonzero cost — Dashboard, Notebook,
// Davis, Automations, Query API, Logs, and 5 more, zero near-zero-billed noise.
// R3: the estimate uses the Query rate of the row's table's data type (api/lib/typeRates.ts);
// nothing else in this finding changes.
/** The costliest groups: one record per execution group and table, priced at that table's Query rate, the
 * RAW_FETCH_LIMIT highest. The metrics and events tables are left out (billed as included in Ingest &
 * Process: they must not take a top slot from content that costs). Built from the shared execution groups
 * (api/lib/executionGroups.ts), which hold the per-table measures. */
export function zombieGroups(groups: ExecutionGroup[]): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const group of groups) {
    for (const tableClass of TABLE_CLASSES) {
      const measure = group.tables[tableClass];
      if (!(measure.ids > 0)) continue;
      const table = tableClass === "other" ? group.otherTable : tableClass;
      records.push({
        query_string: group.queryText,
        resolvedAppContext: group.resolvedAppContext,
        "user.email": group.userEmail,
        app_type: group.appType,
        document_id: group.documentId,
        table,
        execCount: measure.ids,
        totalScannedOnDemandGiB: measure.gib,
        // The billed cost of the query (priced per billing event), the share that belongs to this table.
        estimatedCostUsd: billedCostShare(group, measure.gib),
        sampleQueryId: group.sampleQueryId,
        sampleQueryPool: group.queryPool,
        sampleClientContext: group.clientContext,
        sampleWorkflowContext: group.workflowContext,
      });
    }
  }
  return records.sort((a, b) => toNumber(b.estimatedCostUsd) - toNumber(a.estimatedCostUsd)).slice(0, RAW_FETCH_LIMIT);
}

// Real, live-confirmed root cause (user-reported: the Workflow section of Asset
// Workspace was empty): this check's own top-30-by-execCount was 100% Davis Anomaly
// Detector — the exact same monopolisation class already diagnosed and fixed for
// Missing Best Practices (see recommendationsMissingBestPractices.function.ts's own
// Phase 25 comment). Real evidence gathered before changing anything: Davis's top
// query group alone has millions of executions in the current window;
// `dynatrace.automations`-sourced groups top out over 60x lower, and over a hundred
// distinct query groups tenant-wide exceed even that ceiling, so raising the
// LIMIT alone (still followed by picking a flat top-30) would never surface a single
// real workflow-sourced row regardless of how high it goes.
//
// Real, confirmed fix: fetch a much larger real pool (RAW_FETCH_LIMIT, still a plain
// summarize+sort+limit with no `lookup` — the exact query shape already proven safe at
// far larger sizes elsewhere in this app), then select the final top-N with a fair,
// real round-robin across `resolvedAppContext` instead of a flat cut — every real
// context present in the fetched pool gets proportional representation before any
// single high-frequency source can claim every remaining slot. Phase 27: the pool is
// now sorted/ranked by real cost (see buildQuery's own Phase 27 comment) rather than
// execCount — RAW_FETCH_LIMIT only needs to be large enough for every real
// cost-bearing context to appear at least once, live-confirmed at 500 (11 real distinct
// contexts present).
const RAW_FETCH_LIMIT = 500;
const ZOMBIE_TOP_N = 30;

// Real, deterministic fair-share selection: `rows` arrives already sorted by
// estimatedCostUsd desc (Phase 27; the DQL's own `sort`), so within each context group,
// iteration order already preserves that context's own highest-cost rows first.
// Round-robin across contexts
// (visiting each real context once per round, in the order that context's own
// highest-ranked row first appeared) guarantees every context with at least one real
// qualifying row is represented before any single context can occupy a second slot —
// not an invented weighting, just a real, transparent selection order over rows the
// query itself already ranked.
function selectFairShare<T extends { applicationContext: string }>(rows: T[], limit: number): T[] {
  const byContext = new Map<string, T[]>();
  for (const row of rows) {
    const list = byContext.get(row.applicationContext);
    if (list) list.push(row);
    else byContext.set(row.applicationContext, [row]);
  }
  const contexts = [...byContext.keys()];
  const selected: T[] = [];
  for (let round = 0; selected.length < limit; round++) {
    let addedThisRound = false;
    for (const ctx of contexts) {
      const list = byContext.get(ctx) ?? [];
      if (round < list.length) {
        selected.push(list[round]);
        addedThisRound = true;
        if (selected.length >= limit) break;
      }
    }
    if (!addedThisRound) break;
  }
  return selected;
}

export interface ZombieQueryRow {
  queryText: string;
  applicationContext: string;
  userEmail: string;
  appType: string;
  documentId: string;
  table: string;
  execCount: number;
  totalScannedOnDemandGiB: number;
  estimatedCostUsd: number;
  sampleQueryId: string;
  /** Phase 19: real `query_pool` sample value — see the identical field on the
   * Log-to-Metric Candidate row type for why (Asset Workspace's asset-type
   * classification). */
  queryPool: string;
  /** Phase 19: real workflow instance id, when present (client.workflow_context). */
  workflowContext: string;
  /** Security Fix Prompt S2, Part D2 (Security_Findings.md, D-audit): previously the
   * raw client.client_context sample itself — never consumed by the UI (only by
   * assetWorkspaceSummary.function.ts's own server-side aggregation), so it left the
   * API unnecessarily on every row. Now the already-resolved, human-readable label
   * (api/lib/integrationIdentity.ts) instead. */
  resolvedIntegrationIdentity: string;
  /** Phase 26d: non-empty ONLY when estimatedCostUsd is $0 because this row's table is
   * an empirically near-zero-billed one (api/lib/billableTable.ts) — an honest reason
   * for the UI to show alongside the $0, distinct from a genuine zero-scan row. This
   * finding's own execution-count claim is unaffected either way (High-volume Query
   * Owner asserts real volume, not cost). */
  costExemptReason: string;
  /** Phase 16: same shared realQueryText mechanism used by True Duplicate/High-Refresh —
   * see api/lib/realQueryText.ts. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
}

export default async function (
  payload: unknown = undefined
): Promise<ZombieQueryRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const range = resolveTimeRange(payload);
  const groups = await loadExecutionGroups(range);
  const rows: Omit<ZombieQueryRow, "realQueryCandidates" | "realQueryStatus">[] = zombieGroups(groups).map((record) => {
    const table = toStr(record?.["table"]);
    return {
    queryText: toStr(record?.["query_string"]),
    applicationContext: toStr(record?.["resolvedAppContext"]),
    // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): masked at the API
    // boundary — this field previously left the server unmasked.
    userEmail: maskEmail(toStr(record?.["user.email"])),
    appType: toStr(record?.["app_type"]),
    documentId: toStr(record?.["document_id"]),
    table,
    execCount: toNumber(record?.["execCount"]),
    totalScannedOnDemandGiB: toNumber(record?.["totalScannedOnDemandGiB"]),
    estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
    costExemptReason: costExemptReasonForTable(table),
    sampleQueryId: toStr(record?.["sampleQueryId"]),
    queryPool: toStr(record?.["sampleQueryPool"]),
    workflowContext: toStr(record?.["sampleWorkflowContext"]),
    resolvedIntegrationIdentity: resolveIntegrationIdentity(toStr(record?.["sampleClientContext"])),
  };
  });

  // Fair-share selection BEFORE realQueryText resolution — resolving against the
  // discarded ~470 rows would waste real document fetches for no benefit. Phase 27:
  // final display order is now cost-descending (was execCount-descending), matching
  // the new ranking basis.
  const fairRows = selectFairShare(rows, ZOMBIE_TOP_N).sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd);

  const resolutions = await Promise.all(
    fairRows.map((row) => resolveRealQueryText(row.documentId ? [row.documentId] : [], row.queryText))
  );

  return fairRows.map((row, index) => ({
    ...row,
    realQueryCandidates: resolutions[index].candidates,
    realQueryStatus: resolutions[index].status,
  }));
}
