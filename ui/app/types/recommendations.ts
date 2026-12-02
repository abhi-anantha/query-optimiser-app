// Mirrors the return shapes of the Phase 6 Recommendations/Governance App Functions
// (api/recommendations*.function.ts). Kept as plain local types rather than importing
// from api/ — the UI bundle and the App Function sandbox are different runtimes/
// tsconfigs (same convention as types/inventory.ts and types/attribution.ts).

// Mirrors api/lib/realQueryText.ts's RealQueryCandidate. tileNumber is the tile's real,
// literal key in the dashboard document's `tiles` object (e.g. "2", "6") — never a
// derived index/position.
export interface RealQueryCandidate {
  tileNumber: string;
  queryText: string;
  /** Phase 15: present only when realQueryStatus is "probable_variable_match" — the
   * dashboard variable(s) (e.g. "$namespace") occupying the masked position(s) this
   * candidate matched under. Its real runtime value is not known — this is a likely
   * source, not a confirmed one. */
  variables?: string[];
}

/** Mirrors api/lib/realQueryText.ts's RealQueryResolutionStatus (Phase 14/15) — WHY
 * realQueryCandidates is empty (or, for probable_variable_match, why it isn't fully
 * confirmed). "no_matching_tile" (fetched fine, genuinely no structural match — not even
 * a variable-based one), "probable_variable_match" (a real structural match exists once
 * a dashboard variable is treated as standing in for a masked position, but its actual
 * runtime value is unknown), and "inaccessible" (the document itself could not be
 * fetched) are genuinely different, live-confirmed outcomes with different honest
 * messages — never collapse "probable_variable_match" into "no_matching_tile" (a real
 * match WAS found) or silently treat it as "resolved" (nothing was actually confirmed). */
export type RealQueryResolutionStatus =
  | "resolved"
  | "probable_variable_match"
  | "no_matching_tile"
  | "inaccessible"
  | "not_applicable";

export type DuplicateFindingType = "TRUE_DUPLICATE" | "SHARED_ASSET_OK";

export interface TrueDuplicateRow {
  normalizedQuery: string;
  appType: string;
  /** Real, derived from appType (dashboards/notebooks are the only 2 real contexts
   * this check's own DQL scope filter allows) — see the backend's own comment. */
  applicationContext: string;
  table: string;
  execCount: number;
  userCount: number;
  docIdCount: number;
  distinctUsers: string[];
  distinctDocIds: string[];
  sampleQueryId: string;
  /** A real, unmodified example execution's actual query text (see
   * api/recommendationsTrueDuplicate.function.ts's own comment for why this exists
   * alongside normalizedQuery). Platform-masked like every query_string value (string
   * literals replaced with "*" by Grail) — realQueryCandidates below is the honest
   * "real" one (or ones, if ambiguous) when resolvable. */
  sampleQueryText: string;
  /** Genuine, literal query candidate(s) recovered from the finding's own dashboard
   * document, each with its real tile number. Empty falls back to sampleQueryText
   * (masked). Length 2+ is a genuine, confirmed-live collision — see
   * api/lib/realQueryText.ts's own comment. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
  findingType: DuplicateFindingType;
  totalScannedOnDemandGiB: number;
  estimatedCostUsd: number;
  /** Phase 26d: non-empty ONLY when estimatedCostUsd is $0 because this row's table is
   * empirically near-zero-billed (api/lib/billableTable.ts), not a genuine zero-scan
   * row — a real, honest reason to show alongside the $0. */
  costExemptReason: string;
}

export interface MissingBestPracticesRow {
  /** Platform-masked — realQueryCandidates below is the honest "real" one when
   * resolvable. */
  queryText: string;
  userEmail: string;
  applicationContext: string;
  appType: string;
  documentId: string;
  execCount: number;
  totalScannedOnDemandGiB: number;
  /** Phase 25: real per-execution scanned volume (totalScannedOnDemandGiB / execCount)
   * — this finding's ranking signal, comparable across app contexts of very different
   * execution frequency, unlike cumulative totalScannedOnDemandGiB alone. */
  avgGiBPerExecution: number;
  sampleFlags: number;
  /** Which specific checks failed (human-readable labels), not just a count. */
  flaggedChecks: string[];
  /** Phase 16: same shared realQueryText mechanism used by every other finding type —
   * see api/lib/realQueryText.ts. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
}

export interface HighRefreshDashboardQuery {
  /** Platform-masked (string literals replaced with "*" by Grail) — realQueryCandidates
   * below is the honest "real" one (or ones, if ambiguous) when resolvable. */
  queryText: string;
  /** Genuine, literal query candidate(s) recovered from the dashboard's own document,
   * each with its real tile number. Empty falls back to queryText (masked). Length 2+
   * is a genuine, confirmed-live collision — see api/lib/realQueryText.ts's own
   * comment. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
  totalExecutions: number;
  windowsFlagged: number;
  userCount: number;
  distinctUsers: string[];
  /** Average executions per flagged 30-min window for this query alone
   * (totalExecutions / windowsFlagged). */
  burstDensity: number;
}

// Regrouped by dashboard (High-Refresh Dashboard regrouping phase) — one row per real
// dashboard, carrying every one of its own over-refreshing queries under `queries`.
// The actionable unit is the dashboard, not any single flagged tile/query — see the
// High-Refresh Dashboard finding's own backend comment for the real, live-measured
// finding that drove this (one dashboard owning 8 of 30 raw rows).
export interface HighRefreshDashboardRow {
  appType: string;
  documentId: string;
  queries: HighRefreshDashboardQuery[];
  /** Sum across every query in `queries`. */
  totalExecutions: number;
  /** Sum across every query in `queries`. */
  windowsFlagged: number;
  /** Distinct, UNIONED across every query in `queries`. */
  userCount: number;
  distinctUsers: string[];
  /** Recomputed from the dashboard-level sums (totalExecutions / windowsFlagged), never
   * an average of each query's own burstDensity — see the backend's own comment for
   * why the query-level rollup, not a tile-level one, is the meaningful figure here. */
  burstDensity: number;
}

export interface LogToMetricCandidateRow {
  queryText: string;
  userEmail: string;
  table: string;
  applicationContext: string;
  appType: string;
  documentId: string;
  execCount: number;
  totalScannedOnDemandGiB: number;
  /** Phase 20: this pattern's totalScannedOnDemandGiB as a % of the tenant's total
   * logs+spans SUCCEEDED scan volume for the same real timeframe — a real ratio of two
   * real measured values, not a weighted/composite score. */
  scanSharePercent: number;
  /** Phase 16: same shared realQueryText mechanism used by every other finding type —
   * see api/lib/realQueryText.ts. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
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
  /** Phase 26d: see the identical field on TrueDuplicateRow. */
  costExemptReason: string;
  sampleQueryId: string;
  /** Phase 16: same shared realQueryText mechanism used by every other finding type —
   * see api/lib/realQueryText.ts. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
}

// Mirrors api/recommendationsTableCoverage.function.ts — live figures for the
// "Partial coverage" scope-disclosure banners, replacing what used to be hardcoded,
// tenant-specific static text.
export interface TableCoverageResult {
  totalSuccessfulExecutions: number;
  logsExecutions: number;
  logsAndSpansExecutions: number;
}
