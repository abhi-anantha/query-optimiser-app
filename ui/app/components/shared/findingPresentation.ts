import { FINDING_TYPE_LABEL, type FindingTypeKey } from "../quadrant/QuadrantMap";
import type { QueryEvidencePattern } from "../../types/assetWorkspace";
import type { RealQueryResolutionStatus } from "../../types/recommendations";

export const FINDING_TYPE_ORDER = Object.keys(FINDING_TYPE_LABEL) as FindingTypeKey[];

// Pattern `findingTypes` are the backend's display strings
// (api/assetWorkspaceSummary.function.ts's queryEvidence.push sites) — identical to
// FINDING_TYPE_LABEL's values, so matching on the label is exact.
export function patternHasType(pattern: QueryEvidencePattern, type: FindingTypeKey): boolean {
  return pattern.findingTypes.includes(FINDING_TYPE_LABEL[type]);
}

export const FINDING_TYPE_WHY: Record<FindingTypeKey, string> = {
  trueDuplicate: "The same query runs more than once on this asset, for example in several tiles or at several timeframes.",
  highRefresh: "The dashboard refreshes often, so its queries re-run even when nobody is looking.",
  missingBestPractices:
    "These queries skip practices that limit how much data is scanned, such as a time filter or an early filter.",
  logToMetric: "The query works out the same numbers from logs every time. A metric would be cheaper.",
  zombieQuery: "One identity runs a large share of the scanned volume.",
};

export const FINDING_TYPE_GUIDANCE: Record<FindingTypeKey, string[]> = {
  trueDuplicate: [
    "Several tiles or queries run the same query. Keep one and reuse its result, or merge them into one tile.",
    "Where only the timeframe or a filter differs, use one query with a dashboard variable.",
  ],
  highRefresh: [
    "Raise the dashboard's auto-refresh interval, or turn it off for tiles nobody watches live.",
    "Move tiles that show slow-changing data to their own dashboard.",
  ],
  missingBestPractices: [
    "Fix the checks flagged on each pattern in Evidence.",
    "No time filter: add from: to the fetch so it scans only the window you need.",
    "No early filter or fields *: filter and select fields straight after fetch, before parse or summarize.",
  ],
  logToMetric: [
    "This query summarizes logs into the same numbers each time. Extract a metric in OpenPipeline and chart the metric instead.",
  ],
  zombieQuery: ["One identity runs most of this volume. Check with them whether the schedule or scope can be reduced."],
};

export const RESOLUTION_STATUS_ORDER: RealQueryResolutionStatus[] = [
  "resolved",
  "probable_variable_match",
  "no_matching_tile",
  "inaccessible",
  "not_applicable",
];

export const RESOLUTION_STATUS_TEXT: Record<RealQueryResolutionStatus, { label: string; meaning: string }> = {
  resolved: { label: "Matched to a tile", meaning: "The query is exactly a tile's DQL." },
  probable_variable_match: {
    label: "Likely tile (uses a variable)",
    meaning: "It matches once the tile's dashboard variable is filled in. Very likely, not certain.",
  },
  no_matching_tile: {
    label: "No matching tile",
    meaning: "No tile on this dashboard has this query. It may have been edited or removed.",
  },
  inaccessible: { label: "Can't open dashboard", meaning: "The app couldn't read this dashboard to check its tiles." },
  not_applicable: { label: "Not applicable", meaning: "Not a dashboard query." },
};
