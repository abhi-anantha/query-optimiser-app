// Q20-B (D1) — display names for the non-document assets that are not a single named
// integration. Keys are the API's asset keys (api/lib/contextCostCensus.ts:
// DAVIS_CLASS_KEY, WORKFLOW_CLASS_KEY, and the unattributed Query API remainder label in
// api/lib/integrationIdentity.ts) — duplicated here because the UI bundle cannot import
// from api/ (same convention as types/assetWorkspace.ts).
export const DAVIS_ASSET_KEY = "dt.davis.anomaly-detector";
export const WORKFLOW_ASSET_KEY = "dynatrace.automations";
export const UNATTRIBUTED_QUERY_API_KEY = "Unattributed query activity";

const CLUBBED_ASSET_LABELS: Record<string, string> = {
  [DAVIS_ASSET_KEY]: "Davis anomaly detectors",
  [WORKFLOW_ASSET_KEY]: "Workflows",
  [UNATTRIBUTED_QUERY_API_KEY]: "Query API (unattributed)",
};

/** The short display name of a clubbed / unattributed asset, or null for any other. */
export function clubbedAssetLabel(sourceContext: string): string | null {
  return CLUBBED_ASSET_LABELS[sourceContext] ?? null;
}

/** "12 workflows clubbed" / "384 detectors clubbed" for the two clubbed assets, null
 * otherwise (or when the count could not be loaded). */
export function clubbedMemberText(row: { assetType: string; clubbedMemberCount: number | null }): string | null {
  if (row.clubbedMemberCount === null) return null;
  const n = row.clubbedMemberCount;
  if (row.assetType === "Davis Anomaly Detector") return `${n.toLocaleString("en-US")} ${n === 1 ? "detector" : "detectors"} clubbed`;
  if (row.assetType === "Workflow") return `${n.toLocaleString("en-US")} ${n === 1 ? "workflow" : "workflows"} clubbed`;
  return null;
}
