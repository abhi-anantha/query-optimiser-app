import { classifyAssetType, isDocumentBackedAssetType, isMisKeyedContextFinding } from "./lib/assetClassification";
export { isDocumentBackedAssetType, isMisKeyedContextFinding } from "./lib/assetClassification";
import trueDuplicateFn from "./recommendationsTrueDuplicate.function";
import highRefreshFn from "./recommendationsHighRefreshDashboard.function";
import { missingBestPracticesRows } from "./recommendationsMissingBestPractices.function";
import logToMetricFn from "./recommendationsLogToMetricCandidate.function";
import zombieQueryFn from "./recommendationsZombieQuery.function";
import { resolveRateCard } from "./rateCard";
import {
  resolveRealQueryTextPerDocument,
  sortedDistinctDocumentIds,
  type RealQueryCandidate,
  type RealQueryResolution,
  type RealQueryResolutionStatus,
} from "./lib/realQueryText";
import type { TrueDuplicateRow } from "./recommendationsTrueDuplicate.function";
import { loadExecutionGroups, type ExecutionGroup } from "./lib/executionGroups";
import { computeDocumentCostCensus, DOCUMENT_GROUP_TRUNCATED_ID, type DocumentCostCensusResult } from "./lib/documentCostCensus";
import { canonicalizeDocumentId } from "./lib/documentId";
import { computeIntegrationCostCensus, type IntegrationCostCensusResult } from "./lib/integrationCostCensus";
import {
  classKeyForContext,
  computeContextCostCensus,
  DOCUMENT_ATTRIBUTIONS,
  type ContextCostCensus,
} from "./lib/contextCostCensus";
import { resolveIntegrationIdentity, UNATTRIBUTED_QUERY_API_LABEL, UNATTRIBUTED_QUERY_API_EXPLANATION } from "./lib/integrationIdentity";
import { normalizeQueryText } from "./lib/queryMatch";
import { typeRatesOf } from "./lib/typeRates";
import { bucketSaving, capAssetSavings, duplicateSaving, metricSaving, patternSaving, refreshSaving, type SavingScenario } from "./lib/findingSavings";
import { maskEmail } from "./lib/maskEmail";
import { resolveTimeRange, timeframeInputFailure } from "./lib/dql";
import { InvalidInputError, type InvalidInputFailure } from "./lib/inputValidation";
import { centredMeanAxis, assignQuadrant, exposureLog, type AxisMetadata, type QuadrantLabel } from "./lib/quadrant";
import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";
import { createStageTimer, type CallDiagnostics } from "./lib/stageTimer";
import { retriedOnce, withDeadline } from "./lib/stageRetry";

// Phase 17 — Asset Workspace aggregation layer.
//
// HARD ARCHITECTURAL RULE (Phase 17, deliberately EVOLVED in Phase 22 — see below):
// this function NEVER runs its own detection DQL, NEVER re-detects or re-ranks findings,
// and NEVER modifies any of the 6 existing finding-type functions — it imports and calls
// their real, unmodified default exports directly (same pattern already used for shared
// helpers like resolveRateCard) and aggregates their real, already-computed output by
// the asset (documentId + appType) that produced it. The recommendation engine remains
// the system of record for FINDINGS.
//
// Phase 22 (explicit, deliberate architecture evolution — user decision from Phase 21a's
// option (b)): this asset population is no longer limited to "assets that already have a
// finding." It now also runs computeDocumentCostCensus (api/lib/documentCostCensus.ts) —
// a real, independent measurement of ACTUAL document-backed asset cost from billing
// events, entirely separate from the 6 finding-type functions — and seeds the asset map
// from EVERY cost-bearing document-backed asset first, THEN left-joins recommendation
// findings onto it. This still never detects/re-ranks a finding; it only changes which
// assets are visible at all. A document-backed asset with real cost and zero findings
// now appears with `recommendationCount: 0`, honestly labeled, rather than being absent.
// See Part C's own real, live-tested double-count analysis for why `actualAssetCostUsd`
// (from the census) and `recommendationAssociatedCostUsd` (the old, finding-summed
// `estimatedCost`) are kept as two distinct, separately-labeled fields — they are NOT
// interchangeable and must never be added together.
//
// Real, confirmed coverage gap (Phase 16, re-confirmed live for this phase): the
// top-30-by-volume rows of Missing Best Practices, Log-to-Metric Candidate, and Zombie
// Query are currently ~100% automation/workflow-sourced with NO documentId at all (real
// counts: 0/30 for all three). Only True Duplicate (100/100 rows carry >=1 real
// documentId) and High-Refresh Dashboard (30/30, scoped to dynatrace.dashboards by
// construction) currently contribute real document-backed asset data.
//
// Phase 18 revision: a real user finding disproved that a documentId-less row is
// genuinely "unattributable." Live investigation confirmed 72 of 90 such findings
// (99.85% of their combined 31.1M executions) share the real, specific
// `dt.davis.anomaly-detector` context — a real, identifiable, governable asset CLASS,
// just not one keyed by documentId. Rows with no documentId are now grouped by their
// own real resolved context (`applicationContext`) instead of one undifferentiated
// bucket — still never dropped, never invented into a fake per-document asset.
//
// A real, deeper finding from the same investigation, confirmed live but NOT acted on
// this round: `client.client_context` (a JSON blob already present on every
// dt.system.query_executions row) carries a `dt.task.id` that genuinely varies per
// individual Davis Anomaly Detector instance — individual-asset identity (not just the
// asset TYPE) is technically recoverable. Not implemented here because doing so would
// require adding `dt.task.id` as a new grouping dimension to the 3 finding-type
// functions' own DQL (Missing Best Practices, Log-to-Metric Candidate, Zombie Query) —
// which would change those functions' own real output shape/ranking, crossing into
// "modifying finding-type detection logic," explicitly out of scope for this
// aggregation-only layer. Recorded as a real, confirmed, deliberately-deferred
// opportunity in the Architecture doc rather than attempted here.
const NOT_ATTRIBUTABLE_PREFIX = "__not_attributable__:";

// A real, pre-existing latent gap independently found and defensively guarded in
// api/lib/realQueryText.ts (Phase 16): the parse pattern used by every finding type can
// leave a trailing query-string suffix (e.g. an app-id query parameter on a notebook's
// source URL) attached to document_id. That guard only sanitizes the id used for the live document
// fetch internally — the row's own `documentId` field (used here as the aggregation
// key) is untouched, so the SAME real asset could otherwise be split into two rows
// purely by that suffix.
//
// Phase 22: this local helper is now just a thin call to the SHARED
// api/lib/documentId.ts canonicalizeDocumentId (Part B2's own requirement — one
// canonicalisation function used by both the document-cost census and Asset Workspace,
// so a document counted by one is identified exactly the same way in the other). Kept as
// a named local wrapper only so every call site below didn't need renaming.
function cleanDocumentId(documentId: string): string {
  return canonicalizeDocumentId(documentId);
}

// Phase 26c, Part B1 — the real, single leftover-category defect confirmed live: the
// generic "workflow / query API / other" fallback (meaning NEITHER internal_service_context
// NOR application_context resolved to anything real) genuinely contains multiple distinct,
// identifiable real integrations (dtctl CLI, a dynatrace-mcp-server client, the JetBrains
// IDE plugin — confirmed live, Phase 19/26c) plus a genuinely unattributable remainder
// (no client.client_context at all). Every OTHER resolvedAppContext value (e.g.
// "dynatrace.logs", "dt.topology-engine.rti") already resolves to its own real, honest,
// already-distinct row via getAsset's existing sourceContext key — those are untouched.
/** Resolves the real grouping context for a documentId-less finding row: for every
 * context except the generic fallback, this is a no-op (that context is already a real,
 * distinct identity). For the fallback specifically, uses the row's own already-
 * resolved integration identity (or the honest UNATTRIBUTED_QUERY_API_LABEL when none
 * exists) — this becomes the new getAsset() key, splitting the former single catch-all
 * row into one row per real integration.
 *
 * Security Fix Prompt S2, Part D2: previously resolved the raw client.client_context
 * blob itself via resolveIntegrationIdentity — each of the 3 finding-type functions
 * that carry this data now does that resolution themselves (see their own
 * `resolvedIntegrationIdentity` field) so the raw blob never needs to leave the server
 * at all, including via their own direct HTTP responses (QueryInventory.tsx and
 * RecommendationsGovernance.tsx call them directly too, not only through this
 * aggregation). */
//
// Q20-B (D1): now the shared classKeyForContext — additionally clubs every detector
// context into the one Davis anomaly detectors asset and every automation/workflow
// context into the one Workflows asset, the same keys the context cost census prices.
function resolveGroupingContext(applicationContext: string, resolvedIntegrationIdentity: string): string {
  return classKeyForContext(applicationContext, resolvedIntegrationIdentity);
}

type ByTypeCounts = {
  trueDuplicate: number;
  highRefresh: number;
  // Phase 25: folded the former notebook-scoped count back into this single count —
  // the two finding-type functions were consolidated into one covering all app
  // contexts, so there is no longer a separate notebook-scoped result set to count.
  missingBestPractices: number;
  logToMetric: number;
  zombieQuery: number;
};

// Phase 27d, Part C3 — real, structured account of any query failures surviving retry.
// Replaces the previous bare `AssetWorkspaceRow[]` return shape everywhere this function
// is called (a real, disclosed breaking API change) so the UI can name what's affected
// instead of silently understating a cost figure.
export interface AssetWorkspaceSummaryResult {
  /** Every asset with billed query cost (or whose cost is not fully known) — free assets
   * are not in this list (see `freeAssets`). */
  rows: AssetWorkspaceRow[];
  /** Free assets (user decision, 2026-10-26): assets that ran queries in the window but
   * whose measured billed query cost is $0. They are kept out of `rows` — so out of
   * every asset view, the Quadrant population and its disclosures — and listed here
   * instead. Only the full (census) path produces them; the findings-only path never
   * has cost data and returns []. An asset whose cost could not be fully measured
   * (costIncomplete, a failed document census, or a truncated document list) is never
   * free: it stays in `rows`. Sorted by executions, descending. */
  freeAssets: FreeAsset[];
  /** True when failedQueryCount > 0 — at least one real query failed even after retry. */
  incomplete: boolean;
  failedQueryCount: number;
  totalQueryCount: number;
  /** Real document ids / integration identities with incomplete cost data (also
   * individually flagged via each row's own `costIncomplete`), for a plain-language
   * "cost data incomplete for N of M" UI message naming what's affected. */
  incompleteIdentities: string[];
  /** Quadrant Build Plan Q12 — population and axis metadata for the Cost × Effort
   * quadrant decided in Q11, computed from the FULL eligible population (never from a
   * display subset like the cost-ranked shortlist of 25). Eligibility: hasActualCost,
   * !costIncomplete, recommendationCount > 0, and billed cost above $0 (a free asset is
   * not in `rows` at all — see `freeAssets`) (Q20-B: the D-19 unattributed Query API
   * remainder, Davis anomaly detectors and Workflows are no longer excluded — they are
   * priced by the context cost census now). */
  quadrant: QuadrantMetadata;
  /** Where this call spent its time (stage names and milliseconds only). Measurement for the
   * deployed app, where the same call has been seen running several times slower than on the
   * dev server; the UI does not read it. */
  diagnostics?: CallDiagnostics;
}

/** Why a free asset has no billed query cost: its executions scanned no data at all, or
 * they scanned data that produced no query billing (e.g. metrics / timeseries, or
 * included-tier data). "scanned_not_billed" is also used when the scanned volume is not
 * known (no execution census row for the asset) — `scannedBytes` is then omitted. */
export type FreeReason = "no_data_scanned" | "scanned_not_billed";

export interface FreeAsset {
  /** The asset id the UI uses everywhere: the documentId, else "not-attributable:" +
   * sourceContext. */
  id: string;
  documentId: string;
  sourceContext: string;
  assetType: string;
  appType: string;
  /** The census-measured execution count when an execution census measured the asset,
   * else its finding-associated count. */
  executions: number;
  recommendationCount: number;
  /** Bytes its executions scanned in the window (execution census); omitted when no
   * execution census row exists for the asset. */
  scannedBytes?: number;
  freeReason: FreeReason;
  /** The asset's full row (quadrant always null), so the shared detail panel can show
   * it exactly like an Asset Workspace row. */
  row: AssetWorkspaceRow;
}

/** The free reason for a free asset's scanned volume (undefined = not known). */
export function freeReasonFor(scannedBytes: number | undefined): FreeReason {
  return scannedBytes !== undefined && !(scannedBytes > 0) ? "no_data_scanned" : "scanned_not_billed";
}

export interface QuadrantMetadata {
  eligibleCount: number;
  eligibleTotalCostUsd: number;
  /** "insufficient_population": fewer than 2 eligible assets — a centred-mean axis is
   * not meaningful with 0 or 1 points. Every row's own `quadrant` field is `null` in
   * this state, and quadrantCounts are all zero — stated explicitly, not a silent
   * divide-by-zero. */
  populationStatus: "ok" | "insufficient_population";
  exposureAxis: AxisMetadata;
  effortAxis: AxisMetadata;
  /** Real counts + cost totals per quadrant, computed once here from each row's own
   * `quadrant` field — never recomputed by a caller. Counts sum to `eligibleCount`. */
  counts: Record<QuadrantLabel, { count: number; costUsd: number }>;
  cohort: {
    tenant: string;
    from: string;
    to: string;
    scopeLabel: string;
  };
  /** Every real class of asset in `rows` excluded from the eligible/plotted population,
   * with its own real count and cost (free assets are outside `rows` and outside every
   * bucket: rows.length = eligibleCount + the three bucket counts) — the real cost basis stated per class so it is never
   * mistaken for, or summed with, the plotted eligible cost (architecture §4: "two cost
   * measures never merge"). Mutually exclusive and exhaustive across every non-eligible
   * row — see the exclusion-precedence comment inside buildAssetWorkspace itself. */
  excluded: {
    costIncomplete: ExcludedBucket;
    noCostMeasured: ExcludedBucket;
    zeroFindingCostOnly: ExcludedBucket;
  };
  /** Q20-B (D2) — how the window's billed query cost (the Attribution tab's "Actual billed
   * cost by service and app" total) is covered: mapped (plotted) + disclosed = total. */
  coverage: QuadrantCoverage;
}

export type DisclosedCostReason = "zero_finding" | "cost_incomplete" | "no_cost" | "document_residual";

/** One billed-cost line that is not plotted: an asset row (zero findings, or incomplete
 * cost), or a document residual — query cost billed under the Notebooks / Dashboards
 * application context that no census document accounts for (e.g. activity outside a
 * saved document, or executions that started before the window). */
export interface DisclosedCostRow {
  /** The asset id the UI uses (the documentId, else "not-attributable:" + sourceContext),
   * or "document-residual:" + the document attribution (Notebook or Dashboard). */
  id: string;
  documentId: string;
  sourceContext: string;
  assetType: string;
  reason: DisclosedCostReason;
  costUsd: number;
}

export interface QuadrantCoverage {
  /** "unavailable": the context cost census failed this run — the billed total and the
   * non-document rows' cost are not known; never presented as complete. */
  status: "ok" | "unavailable";
  /** The window's billed query cost — equal to the Attribution table's total. */
  billedTotalUsd: number;
  /** = eligibleTotalCostUsd (the plotted assets). */
  mappedUsd: number;
  /** Sum of disclosedRows. */
  disclosedUsd: number;
  /** billedTotalUsd − mappedUsd − disclosedUsd: 0 up to floating-point rounding. */
  unreconciledUsd: number;
  /** Every non-plotted line with non-zero billed cost, cost-descending. */
  disclosedRows: DisclosedCostRow[];
}

export interface ExcludedBucket {
  count: number;
  costUsd: number;
  costBasisLabel: string;
}

export interface AssetWorkspaceRow {
  /** "" for a not-attributable (no documentId) row. */
  documentId: string;
  appType: string;
  isNotAttributable: boolean;
  /** Phase 18: only set when isNotAttributable — the row's own real, resolved
   * `applicationContext` value (e.g. "dt.davis.anomaly-detector", "dynatrace.automations",
   * or the generic "workflow / query API / other" fallback meaning no real context was
   * found at all). The UI derives an honest display label from this; unrecognized real
   * values are shown verbatim rather than silently collapsed, so this doesn't need
   * updating for a tenant with a different automation mix. */
  sourceContext: string;
  /** Phase 19: explicit, rule-based classification — see classifyAssetType. Never
   * empty. "Dashboard" / "Notebook" for document-backed assets; "Davis Anomaly
   * Detector" / "Workflow" / "Query API / Integration" otherwise. */
  assetType: string;
  /** Phase 19: real workflow instance id (client.workflow_context), when this asset's
   * contributing rows carried one — currently only populated for assetType
   * "Workflow". Empty when no real workflow identity was found. */
  workflowContext: string;
  /** Q20-B (D1): for the clubbed "Davis anomaly detectors" / "Workflows" assets, how many
   * detectors / workflows ran in the window (api/lib/integrationCostCensus.ts). 0 for
   * every other asset; null when that count could not be loaded. */
  clubbedMemberCount: number | null;
  recommendationCount: number;
  byType: ByTypeCounts;
  /** Distinct (by tileNumber) real, fully-confirmed candidates from every contributing
   * row's realQueryCandidates where that row's own status was "resolved" — real query
   * text included, so the detail panel can render this directly via the existing
   * RealQueryDqlField shared component instead of a new renderer. */
  resolvedCandidates: RealQueryCandidate[];
  /** Same, but for candidates whose own row status was "probable_variable_match" — kept
   * in a separate list so the detail panel can render them under their own honest
   * "probable, not confirmed" heading via the same shared component, never merged into
   * resolvedCandidates. */
  probableCandidates: RealQueryCandidate[];
  affectedUsers: string[];
  /** Recommendation-associated executions: the SUM of each contributing finding row's
   * own execCount. Real, but NOT the same measure as actualExecutions below — a query
   * can appear in more than one finding type, so this can double-count real activity.
   * Kept (Part C) as the honest label for what it always was. Q20-D2: a True Duplicate
   * credited to several documents adds its execCount here on ONE of them only (the first
   * in sorted id order), so a duplicate group's executions are never counted once per
   * document. */
  totalExecutions: number;
  /** Phase 22 (Part C2 — honest cost labels): RENAMED from the original `estimatedCost`.
   * This is finding-associated cost — the SUM of each contributing finding row's own
   * rate-card-derived cost (True Duplicate, Zombie Query use their own estimatedCostUsd;
   * Missing Best Practices/Log-to-Metric Candidate derive one here via the same live
   * rate card and `table === "metrics" -> 0` carve-out those functions use; High-Refresh
   * Dashboard contributes 0, a real disclosed gap, not silent). A query in more than one
   * finding type is counted once per finding here — this is NOT a deduplicated, unique
   * cost figure. See actualAssetCostUsd below for that. Q20-D2: a True Duplicate credited
   * to several documents adds its estimatedCostUsd on ONE of them only (the first in
   * sorted id order — the same document that carries its executions above); the other
   * documents get the finding, its pattern and its evidence but $0 here, so summing this
   * field across assets still counts each duplicate group once. No tenant-level total,
   * quadrant figure or coverage line reads this field (they use actualAssetCostUsd). */
  recommendationAssociatedCostUsd: number;
  /** Phase 22 (Part B1/B3): REAL, independently-measured actual cost for this asset,
   * from api/lib/documentCostCensus.ts — billing events summed directly, deduplicated by
   * real event.id, with NO relation to which (if any) finding types matched this asset's
   * queries. Only populated for document-backed assets (Dashboard/Notebook) that the
   * census could measure — see hasActualCost. Never derived by summing finding rows. */
  actualAssetCostUsd: number;
  /** Companion to actualAssetCostUsd — the real billed GiB the census measured. */
  actualBilledGiB: number;
  /** Real execution count from the census (billing-event-driven), distinct from
   * totalExecutions above (which is finding-associated and can double-count). */
  actualExecutions: number;
  /** True only when actualAssetCostUsd/actualBilledGiB came from a real census
   * measurement: for a document-backed asset, a document cost census row; for every
   * other asset (Q20-B), at least one billing event under its key in the context cost
   * census (api/lib/contextCostCensus.ts). False for a document-backed asset with a
   * finding but no matching census row, and for a non-document asset with no billed
   * query event in the window — Part C3's own "label honestly rather than pretend it's
   * equivalent" rule: when this is false, only recommendationAssociatedCostUsd is
   * available and the UI must not present it as Actual Asset Cost. */
  hasActualCost: boolean;
  /** Phase 27d, Part C3: true ONLY when hasActualCost is true AND at least one of the
   * real billing-lookup queries behind it failed even after retry — actualAssetCostUsd/
   * actualBilledGiB/actualExecutions are then a genuine UNDERCOUNT, never presented as
   * complete. The UI must show a distinct "incomplete" indication for this row, never
   * silently render the (real but partial) number as if it were the whole figure. */
  costIncomplete: boolean;
  /** Phase 22 (Part B3): non-empty ONLY when this asset has a real measured cost
   * (hasActualCost) but recommendationCount is 0 — the exact, real, honest copy the
   * user asked for, never a fabricated recommendation. Q21: worded by the real billed
   * cost (zeroFindingStatusMessageFor) — "Cost-bearing" only when it is above $0. */
  zeroFindingStatusMessage: string;
  resolutionStatusMix: Record<RealQueryResolutionStatus, number>;
  /** Phase 19: a real, unmodified (platform-masked) sample query text from the first
   * contributing row — lets the detail panel show real DQL for non-document-backed
   * asset types (Davis Anomaly Detector, Workflow, Query API/Integration), where no
   * tile candidate will ever exist to show it via resolvedCandidates/probableCandidates. */
  sampleQueryText: string;
  /** Phase 26c, Part B2: non-empty only for the honest "remainder" row of the former
   * Query API/Integration catch-all (sourceContext === UNATTRIBUTED_QUERY_API_LABEL) —
   * a short explanation of why no integration identity could be recovered for these
   * specific executions, shown in place of a fabricated identity. */
  sourceContextExplanation: string;
  /** Phase 26c, Part C2: the real, bounded, cost-descending query evidence actually
   * shown in the UI — every contributing finding's own query evidence (Phase 24, Part B;
   * kept server-side only since Q20-P — the UI never read the raw per-finding list)
   * grouped by normalised query pattern (the same
   * normalizeQueryText used by True Duplicate detection), so N findings that are really
   * timeframe/filter variants of one query collapse into one pattern row instead of N
   * near-identical entries. */
  estimatedSavingsUsd?: number;
  queryEvidencePatterns: QueryEvidencePattern[];
  /** Quadrant Build Plan Q12, Step 1 — the real, UNCAPPED count of distinct normalised
   * query patterns behind queryEvidencePatterns above (Q11's chosen effort measure,
   * E2). Deliberately a SEPARATE field from queryEvidencePatterns.length, which stays
   * capped at QUERY_EVIDENCE_LIMIT for display — this one is the real effort value, used
   * by the quadrant predicate below, never bounded. */
  effortPatternCount: number;
  /** True when effortPatternCount exceeds QUERY_EVIDENCE_LIMIT — lets the UI say
   * "showing 10 of N" honestly instead of implying queryEvidencePatterns is exhaustive. */
  queryEvidencePatternsTruncated: boolean;
  /** Quadrant Build Plan Q12, Step 2 — badge only, never a position. "ready": a
   * confirmed resolved tile match exists. "blocked": no in-product edit surface exists
   * in Dynatrace at all (assetType outside Dashboard/Notebook), or the underlying
   * document is genuinely inaccessible with no real tile match. "review": a real
   * finding exists but the exact edit location is uncertain (a Notebook — no tile-
   * resolution mechanism — or a Dashboard with only a probable/no-match status). See
   * computeReadiness's own comment for the exact rule. */
  readiness: "ready" | "review" | "blocked";
  /** Quadrant Build Plan Q12, Step 4 — the one, shared Cost × Effort quadrant this
   * asset falls in (api/lib/quadrant.ts's assignQuadrant). `null` for every asset
   * outside the eligible population (see QuadrantMetadata's own doc comment for the
   * exact eligibility rule) — a non-eligible asset has no real quadrant membership,
   * never defaulted to one. Every surface must read this field, never recompute it. */
  quadrant: QuadrantLabel | null;
}

/** Phase 24, Part B: one real contributing finding's own query evidence — masked query
 * text (the same honest label this app already uses everywhere else), the specific
 * best-practice flags that fired (empty for finding types that don't have flags — True
 * Duplicate, High-Refresh Dashboard, DQL-to-Metric Candidate, Zombie Query), and that
 * query's own real executions/cost where the source finding type provides them. */
export interface QueryEvidenceItem {
  findingType: string;
  queryText: string;
  flaggedChecks: string[];
  execCount: number;
  costUsd: number;
  /** Phase 26d: non-empty ONLY when costUsd is $0 because this finding's underlying
   * table is empirically near-zero-billed (api/lib/billableTable.ts) — lets the UI show
   * an honest reason instead of a bare $0 that could read as missing data. */
  costExemptReason: string;
  /** The contributing finding row's own tile-resolution status and candidates (the same
   * values already pooled per asset into resolutionStatusMix/resolvedCandidates/
   * probableCandidates) — kept per item so buildQueryEvidencePatterns can say which
   * tile(s) each individual pattern runs in. */
  realQueryStatus: RealQueryResolutionStatus;
  realQueryCandidates: RealQueryCandidate[];
  /** Q20-D2: set only for a True Duplicate — every document (canonical id, sorted) the
   * duplicate group runs in, this asset's own included. execCount/costUsd above are the
   * WHOLE group's figures, shared by those documents, not this document's share. */
  duplicateDocumentIds?: string[];
  /** Set by the checks that report one row per query group (Missing Best Practices, DQL-to-Metric Candidate,
   * High-volume Query Owner): identifies the group (user, context, document). One group flagged by two checks
   * is two items but one group, so a pattern counts its executions and cost once (buildQueryEvidencePatterns). */
  groupKey?: string;
  saving?: SavingScenario;
}

/** Per-pattern tile match — see QueryEvidencePattern.tileMatch. */
export interface QueryEvidenceTileMatch {
  status: RealQueryResolutionStatus;
  tiles: Array<{ tileNumber: string; queryText: string; variables?: string[] }>;
}

/** Phase 26c, Part C2: one real, normalised query pattern — every queryEvidence item
 * whose masked text normalises (normalizeQueryText) to the same value is one pattern,
 * with its executions/cost combined rather than listed as separate findings. */
export interface QueryEvidencePattern {
  /** One representative (first-seen) real masked query text for this pattern. */
  patternText: string;
  /** How many underlying findings/queryEvidence entries share this pattern. */
  variantCount: number;
  combinedExecCount: number;
  combinedCostUsd: number;
  saving?: { usd: number; explanation: string };
  findingTypes: string[];
  flaggedChecks: string[];
  /** Phase 26c, Part C2: real, distinct `now()-Nd`/`now()-Nh`-style timeframe literals
   * observed across this pattern's own variants (extracted from their real, masked query
   * text — string literals are masked by the platform, but a relative-time literal like
   * "now()-30d" is not a string literal and survives masking intact). Empty when the
   * variants don't differ by timeframe, or when there's only one variant. Surfaced
   * separately rather than hidden, per the explicit "a 30-day vs 3-day scan is a
   * materially different cost" requirement. */
  timeframeVariants: string[];
  /** Phase 26d: non-empty ONLY when combinedCostUsd is $0 because every variant's
   * table is empirically near-zero-billed (api/lib/billableTable.ts) — the first
   * non-empty reason found among this pattern's variants, since they share one query
   * shape and therefore one table. */
  costExemptReason: string;
  /** Which dashboard tile(s) this specific pattern runs in, merged across its variants.
   * `status` is the strongest status any variant reached (TILE_MATCH_STATUS_PRIORITY);
   * `tiles` is the de-duplicated (by tileNumber), tile-number-sorted union of candidates
   * from ONLY the variants whose own status equals that chosen status — so a "resolved"
   * pattern never lists a merely probable tile. `variables` is kept for a
   * probable_variable_match tile. Always [] for no_matching_tile / inaccessible /
   * not_applicable. The asset-level resolvedCandidates/probableCandidates are unchanged. */
  tileMatch: QueryEvidenceTileMatch;
  /** Q20-D2: when this pattern is a True Duplicate, every document (canonical id, sorted,
   * this asset's own included) the duplicate runs in — the same finding is credited to
   * each of them. combinedExecCount/combinedCostUsd then include the WHOLE duplicate
   * group's figures, shared across these documents. [] for every other pattern. */
  duplicateDocumentIds: string[];
}

// Phase 24, Part B2: "a bounded, cost-descending list rather than one arbitrary
// sample" — real, explicit top-N, matching the convention already used throughout this
// app (e.g. every finding type's own `limit 30`) rather than an unbounded list. Phase
// 26c: this now bounds real, distinct query PATTERNS rather than raw findings, so a
// single asset can show up to this many genuinely different query shapes, however many
// timeframe/filter variants of a pattern actually occurred.
const QUERY_EVIDENCE_LIMIT = 10;

// Phase 26c, Part C2: relative-time literal extraction — e.g. "now()-30d", "now() - 7d",
// "now()-3h". Case-insensitive on the unit letter only (DQL itself is case-sensitive on
// "now()", which every real sample so far has used verbatim).
const TIMEFRAME_LITERAL_PATTERN = /now\(\)\s*-\s*\d+[a-zA-Z]+/g;

function extractTimeframeLiterals(queryText: string): string[] {
  const matches = queryText.match(TIMEFRAME_LITERAL_PATTERN);
  if (!matches) return [];
  const normalized = matches.map((m) => m.replace(/\s+/g, ""));
  return Array.from(new Set(normalized));
}

// Strongest first: a pattern's tileMatch.status is the earliest entry any of its variants
// reached — a confirmed tile outranks a probable one, which outranks "fetched but no
// match", which outranks "couldn't fetch", which outranks "no document at all".
export const TILE_MATCH_STATUS_PRIORITY: readonly RealQueryResolutionStatus[] = [
  "resolved",
  "probable_variable_match",
  "no_matching_tile",
  "inaccessible",
  "not_applicable",
];

export function pickTileMatchStatus(statuses: RealQueryResolutionStatus[]): RealQueryResolutionStatus {
  for (const status of TILE_MATCH_STATUS_PRIORITY) {
    if (statuses.includes(status)) return status;
  }
  return "not_applicable";
}

const NUMERIC_TILE_NUMBER = /^\d+$/;

// Numeric tile keys in numeric order ("2" before "10"), any non-numeric key after them
// in plain string order — a stable, total ordering either way.
function compareTileNumbers(a: string, b: string): number {
  const aNumeric = NUMERIC_TILE_NUMBER.test(a);
  const bNumeric = NUMERIC_TILE_NUMBER.test(b);
  if (aNumeric && bNumeric) return Number(a) - Number(b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildTileMatch(variants: QueryEvidenceItem[]): QueryEvidenceTileMatch {
  const status = pickTileMatchStatus(variants.map((v) => v.realQueryStatus));
  if (status !== "resolved" && status !== "probable_variable_match") return { status, tiles: [] };
  const tiles: QueryEvidenceTileMatch["tiles"] = [];
  for (const v of variants) {
    if (v.realQueryStatus !== status) continue;
    for (const c of v.realQueryCandidates) {
      // First-seen wins on a duplicate tileNumber — same convention as addCandidates.
      if (tiles.some((t) => t.tileNumber === c.tileNumber)) continue;
      tiles.push(
        c.variables
          ? { tileNumber: c.tileNumber, queryText: c.queryText, variables: c.variables }
          : { tileNumber: c.tileNumber, queryText: c.queryText }
      );
    }
  }
  tiles.sort((a, b) => compareTileNumbers(a.tileNumber, b.tileNumber));
  return { status, tiles };
}

/** Phase 26c, Part C2: groups raw query evidence by normalised pattern (reusing the
 * SAME normalizeQueryText already used by True Duplicate detection — see
 * api/lib/queryMatch.ts's own header comment for why this is a mirrored copy, not an
 * import, of ui/app/lib/queryMatch.ts), combines each pattern's executions/cost, and
 * returns a real, cost-descending, bounded (QUERY_EVIDENCE_LIMIT) list of patterns. */
export interface QueryEvidencePatternResult {
  patterns: QueryEvidencePattern[];
  /** Quadrant Build Plan Q12, Step 1 — the real, uncapped distinct-pattern count,
   * before the QUERY_EVIDENCE_LIMIT slice below. This is Q11's chosen effort measure
   * (E2); the sliced `patterns` list remains purely a bounded UI display concern. */
  totalCount: number;
  /** The billed executions and cost of the queries all patterns stand for (every pattern, before the display
   * slice): each query group counted once. */
  totalExecutions: number;
  totalCostUsd: number;
  estimatedSavingsUsd: number;
}

/** One query group of a finding row: user, context and document (the query text is the other part). */
function groupKeyOf(row: { userEmail: string; applicationContext: string; documentId: string }): string {
  return [row.userEmail, row.applicationContext, row.documentId].join("\u0000");
}

export function buildQueryEvidencePatterns(items: QueryEvidenceItem[]): QueryEvidencePatternResult {
  const groups = new Map<string, QueryEvidenceItem[]>();
  for (const item of items) {
    const key = normalizeQueryText(item.queryText);
    const existing = groups.get(key);
    if (existing) existing.push(item);
    else groups.set(key, [item]);
  }

  const patterns: QueryEvidencePattern[] = Array.from(groups.values()).map((variants) => {
    const findingTypes: string[] = [];
    const flaggedChecks: string[] = [];
    let costExemptReason = "";
    const duplicateDocumentIds = new Set<string>();
    // A query group flagged by two checks is two items but one group: its executions and cost count once
    // (the larger figure), and it is one variant. An item without a group key (Duplicate Query, High-Refresh)
    // stands for every user's executions of the query on its document, so it already contains the keyed groups
    // of the same pattern: the pattern takes the larger of that and the sum of the keyed groups, never both.
    const groups = new Map<string, { execCount: number; costUsd: number }>();
    let unkeyedExec = 0;
    let unkeyedCost = 0;
    let unkeyed = 0;
    for (const v of variants) {
      addUnique(findingTypes, v.findingType);
      for (const id of v.duplicateDocumentIds ?? []) duplicateDocumentIds.add(id);
      for (const c of v.flaggedChecks) addUnique(flaggedChecks, c);
      if (v.groupKey === undefined) {
        unkeyed += 1;
        unkeyedExec = Math.max(unkeyedExec, v.execCount);
        unkeyedCost = Math.max(unkeyedCost, v.costUsd);
      } else {
        const key = `${v.queryText}\u0000${v.groupKey}`;
        const known = groups.get(key);
        groups.set(key, {
          execCount: Math.max(known?.execCount ?? 0, v.execCount),
          costUsd: Math.max(known?.costUsd ?? 0, v.costUsd),
        });
      }
      if (!costExemptReason && v.costExemptReason) costExemptReason = v.costExemptReason;
    }
    const combinedExecCount = Math.max(Array.from(groups.values()).reduce((sum, g) => sum + g.execCount, 0), unkeyedExec);
    const combinedCostUsd = Math.max(Array.from(groups.values()).reduce((sum, g) => sum + g.costUsd, 0), unkeyedCost);
    const timeframeVariants = Array.from(new Set(variants.flatMap((v) => extractTimeframeLiterals(v.queryText))));
    return {
      patternText: variants[0].queryText,
      saving: patternSaving(variants),
      variantCount: groups.size + unkeyed,
      combinedExecCount,
      combinedCostUsd,
      findingTypes,
      flaggedChecks,
      timeframeVariants: timeframeVariants.length > 1 ? timeframeVariants : [],
      costExemptReason,
      tileMatch: buildTileMatch(variants),
      duplicateDocumentIds: Array.from(duplicateDocumentIds).sort(),
    };
  });

  for (const pattern of patterns) {
    if (pattern.saving) pattern.saving.usd = Math.min(pattern.combinedCostUsd, pattern.saving.usd);
  }
  patterns.sort((a, b) => b.combinedCostUsd - a.combinedCostUsd);
  return {
    patterns: patterns.slice(0, QUERY_EVIDENCE_LIMIT),
    totalCount: patterns.length,
    estimatedSavingsUsd: patterns.reduce((sum, pattern) => sum + (pattern.saving?.usd ?? 0), 0),
    totalExecutions: patterns.reduce((sum, p) => sum + p.combinedExecCount, 0),
    totalCostUsd: patterns.reduce((sum, p) => sum + p.combinedCostUsd, 0),
  };
}

// Quadrant Build Plan Q12, Step 2 — restates the readiness rule Q11 Step 5 defined and
// measured with a temporary script, now real: "blocked" = no in-product edit surface
// exists in Dynatrace at all (assetType outside Dashboard/Notebook — Davis Anomaly
// Detector is a sibling-app concern, Workflow/Query API/Integration have no tile to
// edit), OR the underlying document is genuinely inaccessible with no real tile match
// at all (resolutionStatusMix dominated by `inaccessible`, zero `resolved`/
// `probable_variable_match`). "ready" = a confirmed `resolved` tile match exists.
// "review" = everything else — a real finding exists but the exact edit location is
// uncertain (a Notebook, which has no tile-resolution mechanism at all, or a Dashboard
// with only a probable/no-match status). Deliberately reads only existing fields
// (assetType, resolutionStatusMix, resolvedCandidates) — no new DQL, no new finding
// logic. Never read by quadrant/position computation (see assignQuadrant below) — a
// badge only, exactly as Q11 decided.
function computeReadiness(asset: AssetWorkspaceRow): "ready" | "review" | "blocked" {
  if (asset.assetType !== "Dashboard" && asset.assetType !== "Notebook") {
    return "blocked";
  }
  const mix = asset.resolutionStatusMix;
  if (mix.resolved > 0 || asset.resolvedCandidates.length > 0) {
    return "ready";
  }
  if (mix.probable_variable_match > 0) {
    return "review";
  }
  if (mix.inaccessible > 0 && mix.no_matching_tile === 0) {
    return "blocked";
  }
  return "review";
}

// Quadrant Build Plan Q12, Step 3 — real tenant id for the cohort label, parsed from
// the real, platform-provided environment URL (e.g. "https://abc12345.apps.dynatrace.com/"
// -> "abc12345") — never hardcoded, matching ui/app/lib/deepLink.ts's own "tenant host
// is never hardcoded" rule. Falls back to "unknown" rather than throwing if the URL
// doesn't parse as expected; this is a display label, not a security boundary.
function resolveTenantFromEnvironmentUrl(): string {
  try {
    const host = new URL(getEnvironmentUrl()).hostname;
    return host.split(".")[0] || "unknown";
  } catch {
    return "unknown";
  }
}

export const ZERO_FINDING_STATUS_MESSAGE = "Cost-bearing asset with no current governance finding";
// Q21: a measured asset whose billed query cost in the window is exactly $0 (e.g. a
// ready-made dashboard reading only metrics) is not "cost-bearing" — say what is true.
export const ZERO_COST_ZERO_FINDING_STATUS_MESSAGE = "No billed query cost in this timeframe and no current recommendation.";
/** The zero-finding status copy for a measured asset, worded by its real billed cost. */
export function zeroFindingStatusMessageFor(actualAssetCostUsd: number): string {
  return actualAssetCostUsd > 0 ? ZERO_FINDING_STATUS_MESSAGE : ZERO_COST_ZERO_FINDING_STATUS_MESSAGE;
}
export const ZERO_FINDING_EXPLANATION =
  "This asset has measured query cost, but its current queries do not meet the configured recommendation gates.";

function emptyStatusMix(): Record<RealQueryResolutionStatus, number> {
  return { resolved: 0, probable_variable_match: 0, no_matching_tile: 0, inaccessible: 0, not_applicable: 0 };
}

function addUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) list.push(value);
}

// Security Fix Prompt S2, Part B — S1 (Security_Findings.md, S-06) live-confirmed
// affectedUsers ends up carrying real, unmasked employee emails all the way to the
// browser. Masked at the one real choke point every source (this file's own finding
// rows, plus documentCostCensus.ts's and integrationCostCensus.ts's own affectedUsers
// arrays) funnels through before ending up in the response — not a display-only
// concern, since Asset Workspace's own detail panel is not the only consumer of this
// exact field (the census logic lives in api/lib/documentCostCensus.ts).
function addUniqueMaskedEmail(list: string[], value: string): void {
  addUnique(list, value ? maskEmail(value) : value);
}

function addCandidates(
  target: RealQueryCandidate[],
  status: RealQueryResolutionStatus,
  wantStatus: RealQueryResolutionStatus,
  candidates: RealQueryCandidate[]
): void {
  if (status !== wantStatus) return;
  for (const c of candidates) {
    if (!target.some((existing) => existing.tileNumber === c.tileNumber)) target.push(c);
  }
}

const EMPTY_DOCUMENT_CENSUS: DocumentCostCensusResult = { rows: [], failures: [] };

// Q20-D2 — True Duplicate rows plus, for each TRUE_DUPLICATE row, its query resolved
// against each of its documents separately (api/lib/realQueryText.ts
// resolveRealQueryTextPerDocument). The row's own realQueryStatus/realQueryCandidates
// answer "is there a tile in ANY of its documents" and name tile numbers of one
// unspecified document, so they cannot be credited to each document as they are.
// Chained onto the finding call so it overlaps with the censuses instead of adding a
// stage after them.
interface TrueDuplicateWithResolutions {
  rows: TrueDuplicateRow[];
  perDocument: Map<TrueDuplicateRow, Map<string, RealQueryResolution>>;
}
const EMPTY_TRUE_DUPLICATE: TrueDuplicateWithResolutions = { rows: [], perDocument: new Map() };

/** R10 bug #25: a finding function's rows. It answers INVALID_INPUT only for a timeframe this
 * function's own default export already refused, so that case is rethrown, never expected. */
function findingRows<T>(result: T[] | InvalidInputFailure): T[] {
  if (Array.isArray(result)) return result;
  throw new InvalidInputError(result.message);
}

async function withPerDocumentResolutions(rows: TrueDuplicateRow[]): Promise<TrueDuplicateWithResolutions> {
  const trueRows = rows.filter((row) => row.findingType === "TRUE_DUPLICATE");
  const resolutions = await Promise.all(
    trueRows.map((row) => resolveRealQueryTextPerDocument(row.distinctDocIds, row.sampleQueryText))
  );
  return { rows, perDocument: new Map(trueRows.map((row, index) => [row, resolutions[index]])) };
}
const EMPTY_INTEGRATION_CENSUS: IntegrationCostCensusResult = { rows: [], failures: [] };

// Phase 27d, Part B2 — deferred loading. `includeCensus` splits this function's
// long-established logic into a fast path (finding-type data only, real-measured ~4s —
// see api/assetWorkspaceFindings.function.ts, the new fast endpoint) and the full path
// (finding data + both real cost censuses, this default export, unchanged behaviour).
// Real, live-confirmed critical-path finding (Phase 27c, re-confirmed this phase): the
// primary "Assets needing attention" section's own CONTENT (recommendation counts,
// byType breakdown, query evidence) comes entirely from the 6 finding-type functions,
// independent of either census — only the "Actual Asset Cost" column and the secondary
// section's very existence depend on census data. Both paths share every line of
// finding-attribution logic below (a single boolean, not a second copy) so they can
// never silently drift apart.
async function buildAssetWorkspace(payload: unknown, includeCensus: boolean): Promise<AssetWorkspaceSummaryResult> {
  const timer = createStageTimer();
  // Q20-P — everything runs concurrently and settles independently. Phase 22 had
  // serialised the censuses after the finding-type calls because the censuses then issued
  // hundreds of billing queries of their own and, stacked on the finding types' document
  // fetches, crossed the platform's per-user "Too many parallel requests" ceiling. Both
  // censuses are now billing-first (2-3 queries each) and document fetches are bounded
  // in api/lib/realQueryText.ts, so the combined peak stays far below that ceiling.
  //
  // Promise.allSettled (not Promise.all): one failed finding type or census degrades the
  // response — counted in failedQueryCount, so `incomplete` is true and the UI shows its
  // "Cost data incomplete … Retry" message — instead of failing the whole request (the
  // real, live-reproduced HTTP 540 this replaces).
  //
  // Q20-B: the context cost census (one billing query, api/lib/contextCostCensus.ts)
  // joins the same concurrent stage — it prices every non-document asset.
  // The execution groups (api/lib/executionGroups.ts) are loaded once per request and shared with the checks below; here they
  // give each document its own billed figures for a Duplicate Query pattern. A failure only means the group-wide figures stay.
  const executionGroupsPromise: Promise<ExecutionGroup[]> = includeCensus
    ? withDeadline(timer, "executionGroups", timer.time("executionGroups", () => loadExecutionGroups(resolveTimeRange(payload)))).catch(() => [])
    : Promise.resolve([]);
  const [rateCardOutcome, trueDuplicateOutcome, highRefreshOutcome, missingBestPracticesOutcome, logToMetricOutcome, zombieQueryOutcome, censusOutcome, integrationCensusOutcome, contextCensusOutcome] =
    await Promise.allSettled([
      timer.time("rateCard", () => resolveRateCard()),
      withDeadline(timer, "trueDuplicate", retriedOnce(timer, "trueDuplicate", () => trueDuplicateFn(payload).then(findingRows).then(withPerDocumentResolutions))),
      withDeadline(timer, "highRefresh", retriedOnce(timer, "highRefresh", () => highRefreshFn(payload).then(findingRows))),
      withDeadline(timer, "missingBestPractices", retriedOnce(timer, "missingBestPractices", () => missingBestPracticesRows(payload))),
      withDeadline(timer, "logToMetric", retriedOnce(timer, "logToMetric", () => logToMetricFn(payload).then(findingRows))),
      withDeadline(timer, "zombieQuery", retriedOnce(timer, "zombieQuery", () => zombieQueryFn(payload).then(findingRows))),
      includeCensus ? withDeadline(timer, "documentCensus", retriedOnce(timer, "documentCensus", () => computeDocumentCostCensus(payload))) : Promise.resolve(EMPTY_DOCUMENT_CENSUS),
      includeCensus ? withDeadline(timer, "integrationCensus", retriedOnce(timer, "integrationCensus", () => computeIntegrationCostCensus(payload))) : Promise.resolve(EMPTY_INTEGRATION_CENSUS),
      includeCensus ? withDeadline(timer, "contextCensus", retriedOnce(timer, "contextCensus", () => computeContextCostCensus(payload))) : Promise.resolve(null),
    ]);
  // resolveRateCard never rejects (it falls back to list rates) — kept strict on purpose.
  if (rateCardOutcome.status === "rejected") throw rateCardOutcome.reason;
  let failedQueryCount = 0;
  let totalQueryCount = 0;
  const incompleteIdentities: string[] = [];
  // A whole finding type / census that failed after retry counts as one failed (and one
  // total) query and is named in incompleteIdentities; a fulfilled one adds nothing here,
  // so a fully successful response keeps exactly the counts it had before this change.
  function settledOrEmpty<T>(outcome: PromiseSettledResult<T>, empty: T, label: string): T {
    if (outcome.status === "fulfilled") return outcome.value;
    failedQueryCount += 1;
    totalQueryCount += 1;
    incompleteIdentities.push(label);
    return empty;
  }
  const { rows: trueDuplicate, perDocument: trueDuplicatePerDocument } = settledOrEmpty(
    trueDuplicateOutcome,
    EMPTY_TRUE_DUPLICATE,
    "Duplicate Query Detection findings"
  );
  const highRefresh = settledOrEmpty(highRefreshOutcome, [], "High-Refresh Dashboard findings");
  const missingBestPractices = settledOrEmpty(missingBestPracticesOutcome, [], "Missing Best Practices findings");
  const logToMetric = settledOrEmpty(logToMetricOutcome, [], "DQL-to-Metric Candidate findings");
  const zombieQuery = settledOrEmpty(zombieQueryOutcome, [], "High-volume Query Owner findings");
  const census = settledOrEmpty(censusOutcome, EMPTY_DOCUMENT_CENSUS, "Dashboard and notebook cost census");

  // Billed executions and cost of each (document, query pattern): every user, every spelling of the pattern.
  const documentQueryFigures = new Map<string, { ids: number; cost: number }>();
  const exactDocumentFigures = new Map<string, { ids: number; cost: number }>();
  const bucketCosts = new Map<string, number>();
  const refreshDocuments = new Map<string, string | null>();
  const range = resolveTimeRange(payload);
  const minutes = (Date.parse(range.to) - Date.parse(range.from)) / 60_000;
  const metricRate = typeRatesOf(rateCardOutcome.value).ingest.metrics;
  for (const group of await executionGroupsPromise) {
    const document = canonicalizeDocumentId(group.documentId);
    if (group.emptyBucketGiB > 0) {
      const context = resolveGroupingContext(group.resolvedAppContext, resolveIntegrationIdentity(group.clientContext));
      const keyForBucket = JSON.stringify([document, context, maskEmail(group.userEmail), group.queryText]);
      const share = bucketSaving(group.billedCostUsd, group.emptyBucketGiB, group.gibAll);
      bucketCosts.set(keyForBucket, (bucketCosts.get(keyForBucket) ?? 0) + share.usd);
    }
    if (group.applicationContext === "dynatrace.dashboards") {
      const prior = refreshDocuments.get(group.queryText);
      refreshDocuments.set(group.queryText, prior === undefined || prior === document ? document : null);
    }
    const exactKey = JSON.stringify([document, group.queryText]);
    const exact = exactDocumentFigures.get(exactKey) ?? { ids: 0, cost: 0 };
    exact.cost += group.billedCostUsd;
    exact.ids += group.idsAll;
    exactDocumentFigures.set(exactKey, exact);
    if (!group.documentId) continue;
    const key = `${canonicalizeDocumentId(group.documentId)}\u0000${normalizeQueryText(group.queryText)}`;
    const figure = documentQueryFigures.get(key) ?? { ids: 0, cost: 0 };
    figure.ids += group.idsAll;
    figure.cost += group.billedCostUsd;
    documentQueryFigures.set(key, figure);
  }

  const assets = new Map<string, AssetWorkspaceRow>();
  // Free assets — scanned bytes per asset from an execution census row (document census
  // or integration census); an asset with no entry has no census-measured executions.
  const censusScannedBytes = new Map<AssetWorkspaceRow, number>();
  // The users who ran billed queries on each document (the document census). A duplicate or
  // high-refresh finding names every user of its whole group of documents, so a document's
  // affected users are limited to these once all findings are attributed.
  const documentBilledUsers = new Map<AssetWorkspaceRow, Set<string>>();
  // Q20-P: the raw per-finding query evidence (Phase 24, Part B) is an internal
  // accumulator only — consolidated into queryEvidencePatterns below and never part of
  // the response (the UI does not read it; dropping it shrinks the payload).
  const evidenceByAsset = new Map<AssetWorkspaceRow, QueryEvidenceItem[]>();
  function evidenceOf(asset: AssetWorkspaceRow): QueryEvidenceItem[] {
    let evidence = evidenceByAsset.get(asset);
    if (!evidence) {
      evidence = [];
      evidenceByAsset.set(asset, evidence);
    }
    return evidence;
  }

  function getAsset(rawDocumentId: string, appType: string, sourceContext: string = ""): AssetWorkspaceRow {
    const cleanedDocumentId = rawDocumentId ? cleanDocumentId(rawDocumentId) : "";
    // Q21 (A2/A3): an app/entity page parsed as a "document" joins its context's row.
    const documentId = isMisKeyedContextFinding(cleanedDocumentId, appType, sourceContext) ? "" : cleanedDocumentId;
    const key = documentId || `${NOT_ATTRIBUTABLE_PREFIX}${sourceContext || "unknown"}`;
    let asset = assets.get(key);
    if (!asset) {
      const resolvedSourceContext = documentId ? "" : sourceContext || "unknown";
      asset = {
        documentId,
        appType: documentId ? appType : "",
        isNotAttributable: !documentId,
        sourceContext: resolvedSourceContext,
        assetType: classifyAssetType(documentId, appType, resolvedSourceContext),
        workflowContext: "",
        clubbedMemberCount: 0,
        sourceContextExplanation:
          resolvedSourceContext === UNATTRIBUTED_QUERY_API_LABEL ? UNATTRIBUTED_QUERY_API_EXPLANATION : "",
        recommendationCount: 0,
        byType: {
          trueDuplicate: 0,
          highRefresh: 0,
          missingBestPractices: 0,
          logToMetric: 0,
          zombieQuery: 0,
        },
        resolvedCandidates: [],
        probableCandidates: [],
        affectedUsers: [],
        totalExecutions: 0,
        recommendationAssociatedCostUsd: 0,
        actualAssetCostUsd: 0,
        actualBilledGiB: 0,
        actualExecutions: 0,
        hasActualCost: false,
        costIncomplete: false,
        zeroFindingStatusMessage: "",
        resolutionStatusMix: emptyStatusMix(),
        sampleQueryText: "",
        queryEvidencePatterns: [],
        effortPatternCount: 0,
        queryEvidencePatternsTruncated: false,
        readiness: "blocked",
        quadrant: null,
      };
      assets.set(key, asset);
    }
    return asset;
  }

  // Phase 22, Part B3 — seed the map from EVERY real, cost-bearing document-backed
  // asset FIRST (the census — see module header comment), before any finding is
  // attributed. This is the actual "left-join" base population: a census row with no
  // matching finding below still ends up as a real row here, with recommendationCount
  // staying 0 and zeroFindingStatusMessage set — never dropped, never given a fabricated
  // finding to justify its presence.
  for (const row of census.rows) {
    const asset = getAsset(row.documentId, row.appType);
    asset.actualAssetCostUsd = row.billedUsd;
    asset.actualBilledGiB = row.billedGiB;
    asset.actualExecutions = row.executions;
    censusScannedBytes.set(asset, row.scannedBytes);
    asset.hasActualCost = true;
    asset.costIncomplete = row.costIncomplete;
    if (row.costIncomplete) incompleteIdentities.push(row.documentId);
    if (!asset.sampleQueryText) asset.sampleQueryText = row.sampleQueryText;
    for (const u of row.affectedUsers) addUniqueMaskedEmail(asset.affectedUsers, u);
    documentBilledUsers.set(asset, new Set(row.affectedUsers.map(maskEmail)));
  }
  totalQueryCount += census.rows.length;
  failedQueryCount += census.failures.length;
  // Q21: a truncated execution grouping names no document (the missing ones are unknown).
  const documentListTruncated = census.failures.some((failure) => failure.documentId === DOCUMENT_GROUP_TRUNCATED_ID);
  if (documentListTruncated) {
    incompleteIdentities.push("Dashboard and notebook cost census (document list truncated)");
  }
  // Free assets: a document with no census row is only known to be unbilled when the
  // document census ran and returned its complete document list.
  const documentCostKnown = includeCensus && censusOutcome.status === "fulfilled" && !documentListTruncated;

  // True Duplicate. A SHARED_ASSET_OK row has one document (the same query run by
  // several users of ONE document) and is credited to it, exactly as before.
  //
  // Q20-D2 (user decision D7): a TRUE_DUPLICATE row is the same query living in SEVERAL
  // documents — each of them is a place the duplicate has to be fixed, so the finding is
  // credited to EVERY one of its documents (canonical ids, de-duplicated, empty skipped,
  // iterated in sorted order so the result never depends on collectDistinct()'s order):
  // each gets +1 recommendation, +1 trueDuplicate, the pattern (so its effort counts it)
  // and the evidence, with its OWN tile resolution. Replaces the former "first document
  // only" rule, which credited the row to whichever id collectDistinct() listed first.
  //
  // Double-count guard (why the former rule existed): the row's execCount and
  // estimatedCostUsd describe the whole duplicate GROUP, across all its documents. They
  // are added to the summable per-asset fields (totalExecutions,
  // recommendationAssociatedCostUsd) on ONE document only — the first in sorted order —
  // so summing those fields across assets still counts the group once. The evidence
  // item on every document carries the group figures together with
  // duplicateDocumentIds, so the UI shows them as shared across those documents rather
  // than as this document's own. Asset cost is untouched either way: actualAssetCostUsd
  // comes only from the billed census, so the quadrant, its counts and the coverage
  // reconciliation cannot change through this loop beyond effort and finding counts.
  function creditTrueDuplicate(
    asset: AssetWorkspaceRow,
    row: TrueDuplicateRow,
    resolution: RealQueryResolution,
    duplicateDocumentIds: string[] | undefined
  ): void {
    if (!asset.sampleQueryText) asset.sampleQueryText = row.sampleQueryText;
    // This document's own billed figures for the pattern (billing events, every user) when the groups have them;
    // otherwise the whole duplicate group's figures, estimated from scanned bytes, as before.
    const own = asset.documentId ? documentQueryFigures.get(`${asset.documentId}\u0000${row.normalizedQuery}`) : undefined;
    evidenceOf(asset).push({
      findingType: "Duplicate Query Detection",
      saving: duplicateSaving(own?.cost ?? 0, asset.documentId, duplicateDocumentIds ?? []),
      queryText: row.sampleQueryText,
      flaggedChecks: [],
      execCount: own ? own.ids : row.execCount,
      costUsd: own ? own.cost : row.estimatedCostUsd,
      costExemptReason: row.costExemptReason,
      realQueryStatus: resolution.status,
      realQueryCandidates: resolution.candidates,
      ...(duplicateDocumentIds ? { duplicateDocumentIds } : {}),
    });
    asset.recommendationCount += 1;
    asset.byType.trueDuplicate += 1;
    asset.resolutionStatusMix[resolution.status] += 1;
    addCandidates(asset.resolvedCandidates, resolution.status, "resolved", resolution.candidates);
    addCandidates(asset.probableCandidates, resolution.status, "probable_variable_match", resolution.candidates);
    for (const u of row.distinctUsers) addUniqueMaskedEmail(asset.affectedUsers, u);
  }

  for (const row of trueDuplicate) {
    const rowResolution: RealQueryResolution = { status: row.realQueryStatus, candidates: row.realQueryCandidates };
    const documentIds = row.findingType === "TRUE_DUPLICATE" ? sortedDistinctDocumentIds(row.distinctDocIds) : [];
    if (documentIds.length < 2) {
      // SHARED_ASSET_OK, or a TRUE row whose ids collapse to one document once
      // canonicalised: one document, credited once with the row's own resolution.
      creditTrueDuplicate(getAsset(documentIds[0] ?? row.distinctDocIds[0] ?? "", row.appType), row, rowResolution, undefined);
      continue;
    }
    const perDocument = trueDuplicatePerDocument.get(row);
    for (const documentId of documentIds) {
      const asset = getAsset(documentId, row.appType);
      if (!isDocumentBackedAssetType(asset.assetType)) continue;
      // A missing per-document entry (never expected — the resolver returns one per id)
      // reads as "inaccessible" for that document, never as another document's tiles.
      const resolution = perDocument?.get(documentId) ?? { status: "inaccessible", candidates: [] };
      creditTrueDuplicate(asset, row, resolution, documentIds);
    }
  }

  // High-Refresh Dashboard's own backend now groups by dashboard (one entry per
  // dashboard, with every one of its own flagged queries nested under `queries`) — see
  // that function's own comment for why (a single dashboard could otherwise own most
  // of the finding's row budget). Asset Workspace still wants one queryEvidence item
  // PER QUERY, same granularity as before; this just reads it from the nested shape
  // instead of a flat per-query array. `getAsset` is called once per dashboard group
  // (same real documentId/appType every query in that group already shares).
  for (const group of highRefresh) {
    const asset = getAsset(group.documentId, group.appType);
    for (const row of group.queries) {
      const billed = refreshDocuments.get(row.queryText) === asset.documentId
        ? exactDocumentFigures.get(JSON.stringify([asset.documentId, row.queryText])) : undefined;
      if (!asset.sampleQueryText) asset.sampleQueryText = row.queryText;
      evidenceOf(asset).push({
        findingType: "High-Refresh Dashboard",
        queryText: row.queryText,
        flaggedChecks: [],
        execCount: row.totalExecutions,
        costUsd: billed && billed.ids > 0 ? billed.cost * Math.min(1, row.totalExecutions / billed.ids) : 0,
        saving: billed
          ? refreshSaving(billed.cost, billed.ids, row.totalExecutions, row.windowsFlagged, row.userCount)
          : { usd: 0, explanation: "Billed refresh bursts could not be isolated to this dashboard. No avoidable runs were attributed." },
        costExemptReason: "",
        realQueryStatus: row.realQueryStatus,
        realQueryCandidates: row.realQueryCandidates,
      });
      asset.recommendationCount += 1;
      asset.byType.highRefresh += 1;
      asset.resolutionStatusMix[row.realQueryStatus] += 1;
      addCandidates(asset.resolvedCandidates, row.realQueryStatus, "resolved", row.realQueryCandidates);
      addCandidates(asset.probableCandidates, row.realQueryStatus, "probable_variable_match", row.realQueryCandidates);
      for (const u of row.distinctUsers) addUniqueMaskedEmail(asset.affectedUsers, u);
    }
  }

  for (const row of missingBestPractices) {
    const asset = getAsset(row.documentId, row.appType, resolveGroupingContext(row.applicationContext, row.resolvedIntegrationIdentity));
    if (!asset.workflowContext && row.workflowContext) asset.workflowContext = row.workflowContext;
    if (!asset.sampleQueryText) asset.sampleQueryText = row.queryText;
    evidenceOf(asset).push({
      findingType: "Missing Best Practices",
      saving: row.flaggedChecks.includes("No bucket restriction") ? {
        usd: Math.min(row.billedCostUsd, bucketCosts.get(JSON.stringify([canonicalizeDocumentId(row.documentId), resolveGroupingContext(row.applicationContext, row.resolvedIntegrationIdentity), row.userEmail, row.queryText])) ?? 0),
        explanation: "Restrict the scan to historically matching buckets. Price the observed no-match GiB share at the group's average billed rate.",
      } : undefined,
      queryText: row.queryText,
      flaggedChecks: row.flaggedChecks,
      execCount: row.execCount,
      costUsd: row.billedCostUsd,
      // Missing Best Practices' own DQL is scoped to table == "logs" only — never a
      // near-zero-billed table (api/lib/billableTable.ts), so always "".
      costExemptReason: "",
      realQueryStatus: row.realQueryStatus,
      realQueryCandidates: row.realQueryCandidates,
      groupKey: groupKeyOf(row),
    });
    asset.recommendationCount += 1;
    asset.byType.missingBestPractices += 1;
    asset.resolutionStatusMix[row.realQueryStatus] += 1;
    addCandidates(asset.resolvedCandidates, row.realQueryStatus, "resolved", row.realQueryCandidates);
    addCandidates(asset.probableCandidates, row.realQueryStatus, "probable_variable_match", row.realQueryCandidates);
    addUniqueMaskedEmail(asset.affectedUsers, row.userEmail);
  }

  for (const row of logToMetric) {
    const asset = getAsset(row.documentId, row.appType, resolveGroupingContext(row.applicationContext, row.resolvedIntegrationIdentity));
    if (!asset.workflowContext && row.workflowContext) asset.workflowContext = row.workflowContext;
    if (!asset.sampleQueryText) asset.sampleQueryText = row.queryText;
    evidenceOf(asset).push({
      findingType: "DQL-to-Metric Candidate",
      saving: metricSaving(row.queryText, row.billedCostUsd, minutes, metricRate),
      queryText: row.queryText,
      flaggedChecks: [],
      execCount: row.execCount,
      costUsd: row.billedCostUsd,
      // DQL-to-Metric Candidate's own DQL is scoped to table == "logs" or "spans" only —
      // never a near-zero-billed table (api/lib/billableTable.ts), so always "".
      costExemptReason: "",
      realQueryStatus: row.realQueryStatus,
      realQueryCandidates: row.realQueryCandidates,
      groupKey: groupKeyOf(row),
    });
    asset.recommendationCount += 1;
    asset.byType.logToMetric += 1;
    asset.resolutionStatusMix[row.realQueryStatus] += 1;
    addCandidates(asset.resolvedCandidates, row.realQueryStatus, "resolved", row.realQueryCandidates);
    addCandidates(asset.probableCandidates, row.realQueryStatus, "probable_variable_match", row.realQueryCandidates);
    addUniqueMaskedEmail(asset.affectedUsers, row.userEmail);
  }

  for (const row of zombieQuery) {
    const asset = getAsset(row.documentId, row.appType, resolveGroupingContext(row.applicationContext, row.resolvedIntegrationIdentity));
    if (!asset.workflowContext && row.workflowContext) asset.workflowContext = row.workflowContext;
    if (!asset.sampleQueryText) asset.sampleQueryText = row.queryText;
    evidenceOf(asset).push({
      findingType: "High-volume Query Owner",
      queryText: row.queryText,
      flaggedChecks: [],
      execCount: row.execCount,
      costUsd: row.estimatedCostUsd,
      costExemptReason: row.costExemptReason,
      realQueryStatus: row.realQueryStatus,
      realQueryCandidates: row.realQueryCandidates,
      groupKey: groupKeyOf(row),
    });
    asset.recommendationCount += 1;
    asset.byType.zombieQuery += 1;
    asset.resolutionStatusMix[row.realQueryStatus] += 1;
    addCandidates(asset.resolvedCandidates, row.realQueryStatus, "resolved", row.realQueryCandidates);
    addCandidates(asset.probableCandidates, row.realQueryStatus, "probable_variable_match", row.realQueryCandidates);
    addUniqueMaskedEmail(asset.affectedUsers, row.userEmail);
  }

  // Phase 22, Part B3: honest zero-finding status — set ONLY for a real, measured
  // (hasActualCost) asset that ended up with no matching recommendation. Never set for
  // a non-document asset type (no census coverage, so "no finding" there isn't the same
  // claim) and never used to fabricate a finding.
  for (const [asset, billedUsers] of documentBilledUsers) {
    asset.affectedUsers = asset.affectedUsers.filter((user) => billedUsers.has(user));
  }

  for (const asset of assets.values()) {
    if (asset.hasActualCost && asset.recommendationCount === 0) {
      asset.zeroFindingStatusMessage = zeroFindingStatusMessageFor(asset.actualAssetCostUsd);
    }
    // Phase 26c, Part C2: group the real, raw query evidence collected above by
    // normalised pattern (replacing Phase 24's flat cost-sorted slice) — timeframe/
    // filter variants of the same underlying query collapse into one pattern.
    const patternResult = buildQueryEvidencePatterns(evidenceOf(asset));
    asset.queryEvidencePatterns = patternResult.patterns;
    asset.estimatedSavingsUsd = patternResult.estimatedSavingsUsd;
    // Quadrant Build Plan Q12, Step 1 — the real, uncapped effort count (Q11's E2).
    asset.effortPatternCount = patternResult.totalCount;
    asset.queryEvidencePatternsTruncated = patternResult.totalCount > QUERY_EVIDENCE_LIMIT;
    // The flagged queries' executions and cost, each query group once: billed executions and billed cost (the
    // checks price from the billing events), so they cannot exceed what the asset was billed.
    asset.totalExecutions = asset.hasActualCost ? Math.min(patternResult.totalExecutions, asset.actualExecutions) : patternResult.totalExecutions;
    asset.recommendationAssociatedCostUsd = asset.hasActualCost ? Math.min(patternResult.totalCostUsd, asset.actualAssetCostUsd) : patternResult.totalCostUsd;
    asset.readiness = computeReadiness(asset);
  }

  // Phase 26c, Part A3 — real, deduplicated ACTUAL cost per real "Query API /
  // Integration" identity (see api/lib/integrationCostCensus.ts, broadened in Phase 27b
  // to cover every such identity, not just the generic fallback bucket). Q20-P: computed
  // concurrently with everything else above (it is billing-first now — two queries); only
  // its CONSUMPTION stays here, after every finding-type loop, so the seeding order below
  // is unchanged.
  //
  // Phase 27b — SEEDS a new asset row when none exists yet, the same "seed before
  // left-joining findings" discipline Phase 22 already established for the document
  // census (see census.rows above). Real, live-confirmed root cause this fixes: a real
  // identity with real measurable cost but ZERO matching findings across all 6
  // finding-type functions never got a `getAsset()` call at all (that only happens from
  // inside a finding loop) — genuinely invisible in Asset Workspace, not merely
  // uncosted. Phase 26c had already disclosed one instance of this exact gap; Phase 27's
  // ranking change (excluding near-zero-billed tables from High-volume Query Owner's
  // top-30) produced 7 more. This loop now runs AFTER every finding-type loop above, so
  // a real identity that DOES have a finding is only updated (never duplicated) via the
  // same `getAsset()` key.
  //
  // Q20-B: this census now carries EXECUTION metadata only (executions, users, sample
  // text, clubbed member count); every non-document row's cost comes from the context
  // cost census just below.
  if (includeCensus) {
    const integrationCensus = settledOrEmpty(integrationCensusOutcome, EMPTY_INTEGRATION_CENSUS, "Query API / Integration cost census");
    for (const row of integrationCensus.rows) {
      const asset = getAsset("", "", row.identity);
      if (!asset.sampleQueryText) asset.sampleQueryText = row.sampleQueryText;
      for (const u of row.affectedUsers) addUniqueMaskedEmail(asset.affectedUsers, u);
      asset.actualExecutions = row.executions;
      censusScannedBytes.set(asset, row.scannedBytes);
      asset.clubbedMemberCount = row.memberCount;
    }
    totalQueryCount += integrationCensus.rows.length;
    failedQueryCount += integrationCensus.failures.length;
    for (const failure of integrationCensus.failures) {
      if (failure.stage === "detail" && failure.identity === "workflow / query API / other") {
        // Real, honest limitation recorded once per run, not per identity — see
        // api/lib/integrationCostCensus.ts's own comment for why no individual
        // identity can be attributed when this specific query fails.
        incompleteIdentities.push("Query API / Integration (unattributed remainder)");
      }
    }
  }

  // Q20-B (D2) — every non-document asset's cost from the context cost census, which
  // classifies billing events exactly like the Attribution tab's "Actual billed cost by
  // service and app" table:
  // - OVERRIDE: every documentId-less row takes its key's billed cost (logs, classic log
  //   events, Davis anomaly detectors, Workflows and the unattributed Query API remainder
  //   included). A row whose key has no billing event in the window has no billed cost:
  //   hasActualCost false, $0 (it was never billed, so it is not an Attribution row).
  // - SEED: a key with billed cost but no row yet (no finding and no execution metadata)
  //   becomes a row, so no Attribution row is ever missing from the Quadrant.
  // Document rows keep their per-document census cost; the Notebook/Dashboard billing no
  // document accounts for is disclosed as a residual line (see `coverage` below).
  // A failed or truncated census never yields a partial figure: every non-document row
  // is then marked costIncomplete ($0, excluded) and the census is named as incomplete.
  const contextCensus: ContextCostCensus | null = includeCensus
    ? settledOrEmpty<ContextCostCensus | null>(contextCensusOutcome, null, "Query cost by service and app (non-document assets)")
    : null;
  if (includeCensus) {
    if (contextCensus) {
      for (const key of contextCensus.byClassKey.keys()) getAsset("", "", key);
    }
    for (const asset of assets.values()) {
      if (asset.documentId) continue;
      const billed = contextCensus?.byClassKey.get(asset.sourceContext);
      asset.actualBilledGiB = billed ? billed.billedBytes / 1073741824 : 0;
      // R3: the census's billed cost, priced per billing event at its data type's Query rate.
      asset.actualAssetCostUsd = billed ? billed.billedCostUsd : 0;
      asset.hasActualCost = contextCensus === null || billed !== undefined;
      asset.costIncomplete = contextCensus === null;
      asset.zeroFindingStatusMessage =
        asset.hasActualCost && asset.recommendationCount === 0 ? zeroFindingStatusMessageFor(asset.actualAssetCostUsd) : "";
    }
  }

  // Quadrant Build Plan Q4c (2026-09-23): the Q4b app-level query census (rootApp +
  // built-in-tool-view slug activity) was removed from here — real, live evidence
  // (Q4c Part A1) found it duplicated the Attribution tab's own billed-cost-by-service-
  // and-app function exactly (identical billed cost for `dynatrace.logs`, `logs-events`,
  // etc., since both classified the same real billing events by the same real
  // context/slug). That function already has the tenant-wide home for this activity —
  // see Attribution's own table, which gained the slug-level granularity Q4b
  // introduced. The real
  // `integrationCostCensus.ts` exclusion of this population from "Query API /
  // Integration" is KEPT (Q4c Part B2) — that reclassification was correct on its own
  // merits, independent of whether Asset Workspace also displays it.

  // Phase 22: cost-desc sort now prefers the real, measured actualAssetCostUsd when
  // available (document-backed assets), falling back to recommendationAssociatedCostUsd
  // only for non-document asset types the census never measures — still a single,
  // real, uniform ordering, never a blend of the two measures for the same row. Phase
  // 18's "pin not-attributable rows to the bottom" sort is obsolete since Phase 21: the
  // UI splits this array into one table per real assetType, so there is no longer a
  // shared list to pin within.
  const sortCost = (a: AssetWorkspaceRow) => (a.hasActualCost ? a.actualAssetCostUsd : a.recommendationAssociatedCostUsd);
  const allRows = Array.from(assets.values()).sort((a, b) => sortCost(b) - sortCost(a));

  // Free assets (user decision, 2026-10-26) — an asset with no billed query cost in the
  // window (actualAssetCostUsd not > 0, after every census) leaves `rows` for
  // `freeAssets`. Done before the quadrant population is built, so a free asset is never
  // eligible (no $0 bubbles, the cost mean is over billed assets only), never counted in
  // an excluded bucket and never a disclosed line — it carries $0, so the coverage
  // reconciliation (mapped + disclosed = billed) is unchanged to the cent. Never on the
  // findings-only path (no cost data), and never for an asset whose cost is not fully
  // known: costIncomplete, or a document with no census row while the document census
  // failed or was truncated.
  const rows: AssetWorkspaceRow[] = [];
  const freeAssets: FreeAsset[] = [];
  for (const asset of allRows) {
    asset.estimatedSavingsUsd = capAssetSavings(asset.estimatedSavingsUsd ?? 0,
      asset.hasActualCost ? asset.actualAssetCostUsd : 0, asset.queryEvidencePatterns);
    const isFree =
      includeCensus &&
      !asset.costIncomplete &&
      !(asset.actualAssetCostUsd > 0) &&
      (!asset.documentId || asset.hasActualCost || documentCostKnown);
    if (!isFree) {
      rows.push(asset);
      continue;
    }
    const scannedBytes = censusScannedBytes.get(asset);
    freeAssets.push({
      id: asset.documentId || `not-attributable:${asset.sourceContext}`,
      documentId: asset.documentId,
      sourceContext: asset.sourceContext,
      assetType: asset.assetType,
      appType: asset.appType,
      executions: scannedBytes !== undefined ? asset.actualExecutions : asset.totalExecutions,
      recommendationCount: asset.recommendationCount,
      ...(scannedBytes !== undefined ? { scannedBytes } : {}),
      freeReason: freeReasonFor(scannedBytes),
      row: asset,
    });
  }
  freeAssets.sort((a, b) => b.executions - a.executions);

  // Quadrant Build Plan Q12, Steps 3-4 — population/axis metadata and the shared
  // quadrant predicate, computed once here from the FULL eligible population (never a
  // display subset). Eligibility and the excluded-bucket precedence are exactly Q11
  // Step 1's definition — see classifyForQuadrant's own comment.
  const eligibleRows: AssetWorkspaceRow[] = [];
  const excluded = {
    costIncomplete: { count: 0, costUsd: 0, costBasisLabel: "Real but incomplete cost — a genuine undercount, excluded until a retry succeeds" },
    noCostMeasured: { count: 0, costUsd: 0, costBasisLabel: "No billed query cost measured for this specific asset — hasActualCost is false" },
    zeroFindingCostOnly: { count: 0, costUsd: 0, costBasisLabel: "Real measured cost, zero findings — a disclosure total, not plotted" },
  };
  for (const asset of rows) {
    // Precedence order is deliberate and exhaustive — see QuadrantMetadata's own doc
    // comment: every row lands in exactly one bucket (eligible, or exactly one of the
    // three excluded classes below), never both, never neither. Q20-B removed the D-19
    // (unattributed Query API) and Davis/Workflow classes: those rows are priced by the
    // context cost census now and are eligible like any other asset.
    if (asset.costIncomplete) {
      excluded.costIncomplete.count += 1;
      excluded.costIncomplete.costUsd += asset.actualAssetCostUsd;
    } else if (!asset.hasActualCost) {
      excluded.noCostMeasured.count += 1;
      excluded.noCostMeasured.costUsd += asset.actualAssetCostUsd;
    } else if (asset.recommendationCount === 0 && !(asset.actualAssetCostUsd > 0)) {
      // Billed cost of 0 and no finding: nothing to place. An asset with billed cost and no finding IS plotted
      // (below, as Deprioritise): nothing to fix there, but its cost belongs on the map.
      excluded.zeroFindingCostOnly.count += 1;
      excluded.zeroFindingCostOnly.costUsd += asset.actualAssetCostUsd;
    } else {
      eligibleRows.push(asset);
    }
  }

  const eligibleTotalCostUsd = eligibleRows.reduce((sum, a) => sum + a.actualAssetCostUsd, 0);
  // The axes (cost and effort means) come from the assets that have findings only, as before assets without a
  // finding were plotted: those have an effort of 0 and a low cost, and would pull both means down and move
  // assets that do have findings into other quadrants.
  const scoredRows = eligibleRows.filter((a) => a.recommendationCount > 0);
  const exposureAxis = centredMeanAxis(scoredRows.map((a) => exposureLog(a.actualAssetCostUsd)));
  const effortAxis = centredMeanAxis(scoredRows.map((a) => a.effortPatternCount));
  const populationStatus: "ok" | "insufficient_population" = scoredRows.length < 2 ? "insufficient_population" : "ok";

  const counts: Record<QuadrantLabel, { count: number; costUsd: number }> = {
    act_now: { count: 0, costUsd: 0 },
    plan_and_fund: { count: 0, costUsd: 0 },
    quick_win: { count: 0, costUsd: 0 },
    deprioritise: { count: 0, costUsd: 0 },
  };
  if (populationStatus === "ok") {
    for (const asset of eligibleRows) {
      // No finding means nothing to fix: Deprioritise, whatever its cost.
      const quadrant: QuadrantLabel =
        asset.recommendationCount === 0
          ? "deprioritise"
          : assignQuadrant(asset.actualAssetCostUsd, asset.effortPatternCount, exposureAxis.mean, effortAxis.mean);
      asset.quadrant = quadrant;
      counts[quadrant].count += 1;
      counts[quadrant].costUsd += asset.actualAssetCostUsd;
    }
  }

  // Q20-B (D2) — coverage of the window's billed query cost. Every non-plotted row with
  // billed cost is listed, plus one residual line per document attribution: the
  // Notebook/Dashboard billing that no census document accounts for. mapped + disclosed
  // = the Attribution table's total by construction; unreconciledUsd shows any gap.
  const disclosedRows: DisclosedCostRow[] = [];
  const eligibleSet = new Set(eligibleRows);
  for (const asset of rows) {
    if (eligibleSet.has(asset) || asset.actualAssetCostUsd === 0) continue;
    disclosedRows.push({
      id: asset.documentId || `not-attributable:${asset.sourceContext}`,
      documentId: asset.documentId,
      sourceContext: asset.sourceContext,
      assetType: asset.assetType,
      reason: asset.costIncomplete ? "cost_incomplete" : !asset.hasActualCost ? "no_cost" : "zero_finding",
      costUsd: asset.actualAssetCostUsd,
    });
  }
  let coverage: QuadrantCoverage;
  if (contextCensus) {
    for (const attribution of DOCUMENT_ATTRIBUTIONS) {
      const documentRowsUsd = rows
        .filter((a) => a.documentId && a.assetType === attribution)
        .reduce((sum, a) => sum + a.actualAssetCostUsd, 0);
      const residualUsd = contextCensus.documentBilledCostUsd[attribution] - documentRowsUsd;
      // Below a millionth of a dollar it is floating-point noise, not a residual.
      if (Math.abs(residualUsd) >= 0.000001) {
        disclosedRows.push({
          id: `document-residual:${attribution}`,
          documentId: "",
          sourceContext: "",
          assetType: attribution,
          reason: "document_residual",
          costUsd: residualUsd,
        });
      }
    }
  }
  disclosedRows.sort((a, b) => b.costUsd - a.costUsd);
  const disclosedUsd = disclosedRows.reduce((sum, r) => sum + r.costUsd, 0);
  if (contextCensus) {
    const billedTotalUsd = contextCensus.totalBilledCostUsd;
    coverage = {
      status: "ok",
      billedTotalUsd,
      mappedUsd: eligibleTotalCostUsd,
      disclosedUsd,
      unreconciledUsd: billedTotalUsd - eligibleTotalCostUsd - disclosedUsd,
      disclosedRows,
    };
  } else {
    coverage = { status: "unavailable", billedTotalUsd: 0, mappedUsd: eligibleTotalCostUsd, disclosedUsd, unreconciledUsd: 0, disclosedRows };
  }

  const { from, to } = resolveTimeRange(payload);
  const tenant = resolveTenantFromEnvironmentUrl();

  return {
    rows,
    freeAssets,
    incomplete: failedQueryCount > 0,
    failedQueryCount,
    totalQueryCount,
    incompleteIdentities,
    diagnostics: timer.snapshot(),
    quadrant: {
      eligibleCount: eligibleRows.length,
      eligibleTotalCostUsd,
      populationStatus,
      exposureAxis,
      effortAxis,
      counts,
      cohort: {
        tenant,
        from,
        to,
        scopeLabel: "Assets with billed query cost",
      },
      excluded,
      coverage,
    },
  };
}

// Phase 27d, Part B2 — the full computation (finding data + both real cost censuses),
// unchanged behaviour from every prior phase. Returns the new AssetWorkspaceSummaryResult
// wrapper (a real, disclosed breaking change from the previous bare AssetWorkspaceRow
// array) so the UI can honestly report partial failures instead of silently understating
// cost.
export default async function (payload: unknown = undefined): Promise<AssetWorkspaceSummaryResult | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  return buildAssetWorkspace(payload, true);
}

// Phase 27d, Part B2 — the fast path: finding-type data only, no census. Used by the new
// api/assetWorkspaceFindings.function.ts endpoint so the primary "Assets needing
// attention" section can render in real ~4s instead of waiting for the full ~9-12s
// census. Every row here has hasActualCost: false and recommendationCount reflecting
// only the real findings — genuinely correct data, just without the cost-census layer
// that a caller can add later by also calling the full endpoint.
export async function buildAssetWorkspaceFindingsOnly(payload: unknown = undefined): Promise<AssetWorkspaceSummaryResult> {
  return buildAssetWorkspace(payload, false);
}
