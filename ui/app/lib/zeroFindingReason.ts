import { formatUsd } from "./format";

// Q21 — why a zero-recommendation asset is listed at all, and the query text to show
// for it. A row with no finding only exists because a census seeded it
// (api/assetWorkspaceSummary.function.ts):
// - a Dashboard / Notebook: the document cost census (api/lib/documentCostCensus.ts) —
//   it ran queries in the window; its billing query priced them (possibly at $0);
// - any other asset: the execution census (api/lib/integrationCostCensus.ts) and/or the
//   context billing census (api/lib/contextCostCensus.ts) — billed cost when the billing
//   census has its key, otherwise executions only (hasActualCost false: queries on data
//   that produces no query billing event, e.g. timeseries or Smartscape).
// Every case is read from the row's own fields; nothing is re-derived or fetched.

/** The row fields this module reads (a structural subset of AssetWorkspaceRow). */
export interface ZeroFindingRowFields {
  recommendationCount: number;
  hasActualCost: boolean;
  costIncomplete: boolean;
  actualAssetCostUsd: number;
  actualExecutions: number;
  sampleQueryText: string;
  queryEvidencePatterns: ReadonlyArray<{ patternText: string }>;
}

export type ZeroFindingEntryPath =
  /** A census measured billed query cost above $0. */
  | "billed"
  /** A census measured the asset, and its billed query cost was $0. */
  | "billed_zero"
  /** Executions only: no query billing event was recorded for it in the window. */
  | "not_billed"
  /** Its billing measurement failed or was truncated, so the cost is an undercount. */
  | "cost_incomplete";

/** How a zero-recommendation row entered the population, or null for a row with findings. */
export function zeroFindingEntryPath(row: ZeroFindingRowFields): ZeroFindingEntryPath | null {
  if (row.recommendationCount > 0) return null;
  if (row.costIncomplete) return "cost_incomplete";
  if (!row.hasActualCost) return "not_billed";
  return row.actualAssetCostUsd > 0 ? "billed" : "billed_zero";
}

function executionsText(count: number): string | null {
  if (!(count > 0)) return null;
  return `${count.toLocaleString("en-US")} ${count === 1 ? "execution" : "executions"}`;
}

/** One plain sentence: why this zero-recommendation asset is listed. "" for a row with
 * findings. */
export function zeroFindingListedReason(row: ZeroFindingRowFields): string {
  const path = zeroFindingEntryPath(row);
  if (path === null) return "";
  const executions = executionsText(row.actualExecutions);
  switch (path) {
    case "billed":
      return `Listed because it had billed query cost in this timeframe (${formatUsd(row.actualAssetCostUsd)}${
        executions ? `, ${executions}` : ""
      }) but no optimisation finding matched it.`;
    case "billed_zero":
      return `Listed because it ran queries in this timeframe${
        executions ? ` (${executions})` : ""
      } that were billed at ${formatUsd(0)}, and no optimisation finding matched it.`;
    case "not_billed":
      return `Listed because it ran queries in this timeframe${
        executions ? ` (${executions})` : ""
      } but none of them was billed as query cost, and no optimisation finding matched it.`;
    case "cost_incomplete":
      return `Listed because it ran queries in this timeframe${
        executions ? ` (${executions})` : ""
      } and no optimisation finding matched it. Its billed cost could not be fully measured, so any figure shown is an undercount.`;
  }
}

/** Free assets (2026-10-26) — why a free asset (no billed query cost) is listed on the
 * Free Assets tab, from the execution count shown there. */
export function freeAssetListedReason(executions: number): string {
  if (!(executions > 0)) return "Listed here because it had no billed query cost in this timeframe.";
  return `Listed here because it ran ${executions.toLocaleString("en-US")} ${
    executions === 1 ? "query" : "queries"
  } in this timeframe but had no billed query cost.`;
}

export interface QueryEvidenceText {
  label: string;
  text: string;
}

/** The query text to show for a zero-recommendation asset: its query patterns when it
 * has any, else its one sample query (a real, platform-masked execution of this asset
 * in the window). Empty when neither exists. Whitespace-only text is skipped, and the
 * sample is not repeated when it is identical to a pattern. */
export function zeroFindingQueryEvidence(row: ZeroFindingRowFields): QueryEvidenceText[] {
  const patterns = row.queryEvidencePatterns
    .map((pattern) => pattern.patternText)
    .filter((text) => text.trim() !== "");
  const evidence: QueryEvidenceText[] = patterns.map((text, index) => ({
    label: patterns.length === 1 ? "Query pattern" : `Query pattern ${index + 1}`,
    text,
  }));
  const sample = row.sampleQueryText;
  if (sample.trim() !== "" && !patterns.includes(sample)) {
    evidence.push({ label: "Sample query", text: sample });
  }
  return evidence;
}

export const NO_QUERY_TEXT_AVAILABLE = "No query text available for this asset.";

/** The execution count shown for an asset: the census-measured count (`actualExecutions`)
 * when a census measured its cost, or when it has no finding — a zero-recommendation
 * row's finding-associated `totalExecutions` is 0 by construction, so the census count
 * (e.g. 5,042 for an asset whose queries were never billed) is its only real figure.
 * Otherwise the finding-associated count, as before. */
export function displayedExecutions(row: {
  hasActualCost: boolean;
  recommendationCount: number;
  actualExecutions: number;
  totalExecutions: number;
}): number {
  return row.hasActualCost || row.recommendationCount === 0 ? row.actualExecutions : row.totalExecutions;
}
