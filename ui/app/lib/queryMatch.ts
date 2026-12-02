import type {
  HighRefreshDashboardQuery,
  HighRefreshDashboardRow,
  LogToMetricCandidateRow,
  MissingBestPracticesRow,
  TrueDuplicateRow,
  ZombieQueryRow,
} from "../types/recommendations";

// Phase 9, Step 10: real join-key investigation across all 6 Recommendations/Governance
// finding types (rule #58 — do not assume a shared key shape). Findings:
// - RwiqOpportunityFindingRow is NOT query-scoped at all (its row shape is
//   {dataType, queryGiB, ingestGiB, ...} — a data-type-level aggregate with no
//   query/queryText/queryId field whatsoever). It is deliberately EXCLUDED from this
//   matcher — a query row can never genuinely "match" it, so no fake match is offered.
// - TrueDuplicateRow carries a `sampleQueryId` AND a `normalizedQuery`, but
//   `sampleQueryId` is only ONE representative execution's id out of a whole matched
//   group (its own backend groups by `normalizedQuery`, not by a single query_id) — an
//   exact query_id match would be too narrow and would miss the group a specific
//   inventory row genuinely belongs to. Text-based matching (the SAME normalization
//   TrueDuplicate's own query applies: lower-case, digit runs -> "?", newlines ->
//   space) is the real, correct join key here, not the id.
// - ZombieQueryRow also carries a `sampleQueryId` for the same reason/same caveat.
// - MissingBestPracticesRow / LogToMetricCandidateRow carry only a raw `queryText`, no
//   id at all — normalized client-side the same way before comparing.
// - HighRefreshDashboardRow is regrouped by dashboard (High-Refresh Dashboard
//   regrouping phase) — it no longer carries a single `queryText` itself; each of its
//   own real queries (`row.queries`) does. Matching now flattens across every
//   dashboard's own query list instead of iterating the former flat per-query array —
//   a genuine match still surfaces one `HighRefreshDashboardQuery`, the same shape
//   `InventoryDetailSheet.tsx`'s own RecommendationCard already expects.
// - EnrichedInventoryRow (Query Inventory's own row type) never exposed `query_id` to
//   the UI in the first place (api/inventoryEnriched.function.ts's final `| fields`
//   projection drops it) — text-based matching is the only real option available here
//   regardless of the above, not merely the preferred one.
// Requested directly by the user: extended to mirror
// api/recommendationsTrueDuplicate.function.ts's own extended DQL normalization
// exactly (same relative order: lowercase, digit-mask, CRLF, lone CR, lone LF, tab,
// collapse-runs-of-spaces, trim) — this join key only works if both sides produce byte-
// identical output for the same real query text. .trim() is a real, safe, built-in JS
// method (no DQL-syntax-risk equivalent needed here, unlike the DQL side).
export function normalizeQueryText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[0-9]+/g, "?")
    .replace(/\r\n/g, " ")
    .replace(/\r/g, " ")
    .replace(/\n/g, " ")
    .replace(/\t/g, " ")
    .replace(/ +/g, " ")
    .trim();
}

export type RecommendationMatch =
  | { kind: "TrueDuplicate"; row: TrueDuplicateRow }
  // Phase 25: consolidated — this now covers rows from every app context (dashboards,
  // notebooks, detectors, workflows, Query API), not just a "global" subset. The
  // former separate "MissingBestPracticesNotebook" kind was removed along with the
  // notebook-scoped function it matched against.
  | { kind: "MissingBestPractices"; row: MissingBestPracticesRow }
  | { kind: "HighRefreshDashboard"; row: HighRefreshDashboardQuery }
  | { kind: "LogToMetricCandidate"; row: LogToMetricCandidateRow }
  | { kind: "ZombieQuery"; row: ZombieQueryRow };

export interface RecommendationDatasets {
  trueDuplicate: TrueDuplicateRow[];
  missingBestPractices: MissingBestPracticesRow[];
  highRefreshDashboard: HighRefreshDashboardRow[];
  logToMetricCandidate: LogToMetricCandidateRow[];
  zombieQuery: ZombieQueryRow[];
}

export function findMatchingRecommendations(
  queryText: string,
  datasets: RecommendationDatasets
): RecommendationMatch[] {
  const normalized = normalizeQueryText(queryText);
  const matches: RecommendationMatch[] = [];

  for (const row of datasets.trueDuplicate) {
    if (row.normalizedQuery === normalized) matches.push({ kind: "TrueDuplicate", row });
  }
  for (const row of datasets.missingBestPractices) {
    if (normalizeQueryText(row.queryText) === normalized) {
      matches.push({ kind: "MissingBestPractices", row });
    }
  }
  for (const dashboardRow of datasets.highRefreshDashboard) {
    for (const row of dashboardRow.queries) {
      if (normalizeQueryText(row.queryText) === normalized) {
        matches.push({ kind: "HighRefreshDashboard", row });
      }
    }
  }
  for (const row of datasets.logToMetricCandidate) {
    if (normalizeQueryText(row.queryText) === normalized) {
      matches.push({ kind: "LogToMetricCandidate", row });
    }
  }
  for (const row of datasets.zombieQuery) {
    if (normalizeQueryText(row.queryText) === normalized) matches.push({ kind: "ZombieQuery", row });
  }

  return matches;
}
