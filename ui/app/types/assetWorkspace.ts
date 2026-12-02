// Mirrors api/assetWorkspaceSummary.function.ts's return shape (Phase 17). Kept as a
// plain local type rather than importing from api/ — the UI bundle and the App Function
// sandbox are different runtimes/tsconfigs (same convention as types/recommendations.ts
// and types/inventory.ts). RealQueryCandidate/RealQueryResolutionStatus are imported
// from ./recommendations instead of re-declared, same reasoning as types/inventory.ts.
import type { RealQueryCandidate, RealQueryResolutionStatus } from "./recommendations";

export interface AssetByTypeCounts {
  trueDuplicate: number;
  highRefresh: number;
  missingBestPractices: number;
  logToMetric: number;
  zombieQuery: number;
}

export interface AssetWorkspaceRow {
  /** "" for a not-attributable (no documentId) row. */
  documentId: string;
  appType: string;
  isNotAttributable: boolean;
  /** Phase 18: only set when isNotAttributable — the row's own real, resolved
   * applicationContext (e.g. "dt.davis.anomaly-detector"). */
  sourceContext: string;
  /** Phase 19: explicit, rule-based classification computed server-side — never empty.
   * "Dashboard" / "Notebook" for document-backed assets; "Davis Anomaly Detector" /
   * "Workflow" / "Query API / Integration" otherwise. */
  assetType: string;
  /** Phase 19: real workflow instance id (client.workflow_context), populated only for
   * assetType "Workflow" when one was found. */
  workflowContext: string;
  /** Q20-B (D1): for the clubbed "Davis anomaly detectors" / "Workflows" assets, how many
   * detectors / workflows ran in the window. 0 for every other asset; null when that
   * count could not be loaded. */
  clubbedMemberCount: number | null;
  /** Phase 26c, Part B2: non-empty only for the honest "remainder" row of the former
   * Query API/Integration catch-all (sourceContext === "Unattributed query activity") —
   * why no integration identity could be recovered for these specific executions. */
  sourceContextExplanation: string;
  recommendationCount: number;
  byType: AssetByTypeCounts;
  /** Real, fully-confirmed tile candidates (distinct by tileNumber) — real query text
   * included, rendered via the shared RealQueryDqlField component. */
  resolvedCandidates: RealQueryCandidate[];
  /** Real, probable-but-unconfirmed (dashboard-variable) tile candidates — rendered
   * separately, under their own honest heading, via the same shared component. */
  probableCandidates: RealQueryCandidate[];
  affectedUsers: string[];
  /** Billed executions of the query groups the findings flag, each group counted once even when
   * several checks flag it; never more than actualExecutions. */
  totalExecutions: number;
  /** Phase 22 (Part C2 — honest cost labels): RENAMED from the original `estimatedCost`.
   * Finding-associated cost: the billed cost (billing events, priced per event at its data
   * type's Query rate) of the query groups the findings flag, each group counted once even
   * when several checks flag it; never more than actualAssetCostUsd. */
  recommendationAssociatedCostUsd: number;
  /** Phase 22 (Part B1/B3): REAL, independently-measured actual cost from real billing
   * events, deduplicated by real event.id — has no relation to which finding types (if
   * any) matched this asset. Only meaningful when hasActualCost is true. */
  actualAssetCostUsd: number;
  actualBilledGiB: number;
  /** Real execution count from the billing-event census, distinct from
   * totalExecutions (the flagged part of it). */
  actualExecutions: number;
  /** True only when a census measured this asset's billed cost: a document census row
   * (Dashboard/Notebook), or (Q20-B) at least one billed query event under this asset's
   * key in the context cost census (every other asset type). When false, only
   * recommendationAssociatedCostUsd is available, and the UI must not present it as
   * Actual Asset Cost. */
  hasActualCost: boolean;
  /** Phase 27d, Part C3: true ONLY when hasActualCost is true AND at least one real
   * billing-lookup query behind it failed even after retry — the cost figures are a
   * genuine UNDERCOUNT. The UI must show a distinct "incomplete" indication, never
   * silently render the number as if it were complete. */
  costIncomplete: boolean;
  /** Phase 22: non-empty ONLY when hasActualCost is true and recommendationCount is 0 —
   * "Cost-bearing asset with no current governance finding". */
  zeroFindingStatusMessage: string;
  resolutionStatusMix: Record<RealQueryResolutionStatus, number>;
  /** Phase 19: a real, unmodified (platform-masked) sample query text — lets the detail
   * panel show real DQL for non-document-backed asset types. */
  sampleQueryText: string;
  /** Phase 26c, Part C2: real, bounded (top 10), cost-descending query PATTERNS — every
   * contributing finding's query evidence grouped by normalised query text, so repeated
   * timeframe/filter variants of one query collapse into a single, actionable pattern
   * row. (Q20-P: the raw per-finding `queryEvidence` list is no longer in the response.) */
  estimatedSavingsUsd?: number;
  queryEvidencePatterns: QueryEvidencePattern[];
  /** Quadrant Build Plan Q12 — the real, UNCAPPED distinct-pattern count (Q11's chosen
   * effort measure, E2). A separate field from queryEvidencePatterns.length, which
   * stays capped at 10 for display — this is the real value the quadrant map's X
   * position (Q13) reads; never recompute it from queryEvidencePatterns.length. */
  effortPatternCount: number;
  /** True when effortPatternCount exceeds the 10-item display cap on
   * queryEvidencePatterns — lets the UI say "showing 10 of N" honestly. */
  queryEvidencePatternsTruncated: boolean;
  /** Quadrant Build Plan Q12 — badge only, never a position: "ready" (a confirmed
   * tile match exists), "blocked" (no in-product edit surface, or the document is
   * genuinely inaccessible), "review" (everything else). */
  readiness: "ready" | "review" | "blocked";
  /** Quadrant Build Plan Q12 — the one, shared Cost × Effort quadrant this asset falls
   * in, computed once server-side. `null` for every asset outside the eligible
   * population (see QuadrantMetadata). The UI must read this field directly — never
   * infer quadrant membership from an asset's own cost/effort values. */
  quadrant: QuadrantLabel | null;
}

/** Quadrant Build Plan Q12/Q13 — the one, shared quadrant label. Mirrors
 * api/lib/quadrant.ts's QuadrantLabel exactly. */
export type QuadrantLabel = "act_now" | "plan_and_fund" | "quick_win" | "deprioritise";

/** Mirrors api/lib/quadrant.ts's AxisMetadata. `rangeMin`/`rangeMax` already centre
 * `mean` at the 50% position (Q11 §2.3.5's centred-mean rule) — the UI must use these
 * returned values directly for axis scaling and divider position, never recompute a
 * mean or range from the row data itself. */
export interface AxisMetadata {
  mean: number;
  rangeMin: number;
  rangeMax: number;
  status: "ok" | "degenerate_zero_variance";
}

export interface ExcludedBucket {
  count: number;
  costUsd: number;
  costBasisLabel: string;
}

/** Mirrors api/assetWorkspaceSummary.function.ts's QuadrantMetadata exactly — the
 * response-level population/axis metadata the Quadrant tab (Q13) reads directly. */
export interface QuadrantMetadata {
  eligibleCount: number;
  eligibleTotalCostUsd: number;
  populationStatus: "ok" | "insufficient_population";
  exposureAxis: AxisMetadata;
  effortAxis: AxisMetadata;
  counts: Record<QuadrantLabel, { count: number; costUsd: number }>;
  cohort: {
    tenant: string;
    from: string;
    to: string;
    scopeLabel: string;
  };
  excluded: {
    costIncomplete: ExcludedBucket;
    noCostMeasured: ExcludedBucket;
    zeroFindingCostOnly: ExcludedBucket;
  };
  /** Q20-B (D2) — mirrors the API's QuadrantCoverage: mapped + disclosed = billed total
   * (the Attribution tab's "Actual billed cost by service and app" total). */
  coverage: QuadrantCoverage;
}

export type DisclosedCostReason = "zero_finding" | "cost_incomplete" | "no_cost" | "document_residual";

/** One billed-cost line that is not plotted — mirrors the API's DisclosedCostRow. */
export interface DisclosedCostRow {
  /** The asset id (the documentId, else "not-attributable:" + sourceContext), or
   * "document-residual:" + the document attribution (Notebook or Dashboard). */
  id: string;
  documentId: string;
  sourceContext: string;
  assetType: string;
  reason: DisclosedCostReason;
  costUsd: number;
}

export interface QuadrantCoverage {
  /** "unavailable": the non-document cost census failed this run; billedTotalUsd is
   * unknown (0) and must not be shown as a figure. */
  status: "ok" | "unavailable";
  billedTotalUsd: number;
  mappedUsd: number;
  disclosedUsd: number;
  unreconciledUsd: number;
  disclosedRows: DisclosedCostRow[];
}

/** Phase 26c, Part C2: one real, normalised query pattern — mirrors
 * api/assetWorkspaceSummary.function.ts's QueryEvidencePattern. */
export interface QueryEvidencePattern {
  patternText: string;
  variantCount: number;
  combinedExecCount: number;
  combinedCostUsd: number;
  saving?: { usd: number; explanation: string };
  findingTypes: string[];
  flaggedChecks: string[];
  timeframeVariants: string[];
  /** Phase 26d: non-empty ONLY when combinedCostUsd is $0 due to an empirically
   * near-zero-billed table (api/lib/billableTable.ts), not a genuine zero-scan row. */
  costExemptReason: string;
  /** Which dashboard tile(s) this specific pattern runs in — mirrors the API's
   * QueryEvidencePattern.tileMatch. `status` is the strongest status any variant
   * reached; `tiles` lists only candidates from variants with that same status (a
   * "resolved" pattern never lists a probable tile), sorted by tile number. Always []
   * for no_matching_tile / inaccessible / not_applicable. */
  tileMatch: {
    status: RealQueryResolutionStatus;
    tiles: Array<{ tileNumber: string; queryText: string; variables?: string[] }>;
  };
  /** Q20-D2: for a True Duplicate pattern, every document (canonical id, sorted, this
   * asset's own included) the duplicate runs in — the finding is credited to each.
   * combinedExecCount/combinedCostUsd then include the whole duplicate group's figures.
   * [] for every other pattern. */
  duplicateDocumentIds: string[];
}

/** Mirrors the API's FreeReason: the asset's executions scanned no data, or scanned data
 * that produced no query billing (also used when the scanned volume is not known). */
export type FreeReason = "no_data_scanned" | "scanned_not_billed";

/** Mirrors api/assetWorkspaceSummary.function.ts's FreeAsset. */
export interface FreeAsset {
  /** The documentId, else "not-attributable:" + sourceContext — the same id as a row. */
  id: string;
  documentId: string;
  sourceContext: string;
  assetType: string;
  appType: string;
  executions: number;
  recommendationCount: number;
  /** Omitted when no execution census row exists for the asset. */
  scannedBytes?: number;
  freeReason: FreeReason;
  /** The asset's full row (quadrant always null), for the shared detail panel. */
  row: AssetWorkspaceRow;
}

// Phase 27b, Part B2: rewritten — the previous wording ("do not meet the configured
// recommendation gates") asserted every zero-finding asset failed a threshold check.
// Real, live-confirmed counterexample: High-volume Query Owner has no threshold gate at
// all (every real query qualifies); an asset can hold zero findings there purely
// because its real cost didn't rank within that finding's limited top results, not
// because it failed anything. The wording now states only what is true for every real
// case — real cost, no current finding — without asserting a reason that isn't always
// true, and without disclosing internal ranking/gate mechanics.
export const ZERO_FINDING_EXPLANATION =
  "This asset has measured query cost but currently holds no governance finding. This does not mean its activity has been reviewed or resolved.";

// Phase 27d, Part C3 — mirrors api/assetWorkspaceSummary.function.ts's
// AssetWorkspaceSummaryResult. Replaces the previous bare AssetWorkspaceRow[] response
// shape (a real, disclosed breaking change) so the UI can honestly report partial
// failures instead of silently understating cost.
export interface AssetWorkspaceSummaryResult {
  /** Every asset with billed query cost (or whose cost is not fully known). Free assets
   * are not in this list — see `freeAssets`. */
  rows: AssetWorkspaceRow[];
  /** Assets that ran queries but had no billed query cost in the window — kept out of
   * every asset view and listed on the Free Assets tab. Only the full (census) response
   * has them; the findings-only response always returns []. */
  freeAssets: FreeAsset[];
  incomplete: boolean;
  failedQueryCount: number;
  totalQueryCount: number;
  incompleteIdentities: string[];
  /** Quadrant Build Plan Q12 — population and axis metadata for the Cost × Effort
   * quadrant (Q13's Quadrant tab). Always present, even on the fast path (where it
   * honestly reports `populationStatus: "insufficient_population"` since the fast
   * path never has real cost data). */
  quadrant: QuadrantMetadata;
  /** Where the backend spent its time (stage names and milliseconds); measurement only. */
  diagnostics?: { totalMs: number; stagesMs: Record<string, number> };
}
