import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";

// Best-available candidate deep link, constructed from this app's own confirmed
// /ui/apps/<app-id>/... URL scheme (verified live in Phase 0) extended to the
// dashboards/notebooks apps by the same pattern. NOT independently click-verified
// against a real dashboard from this environment — flagged as such wherever used
// rather than presented as confirmed. Falls back to no link if appType/documentId is
// unknown. Per the permanent Phase 4a decision, this is raw-ID-plus-link ONLY — no
// dashboard/notebook name resolution is attempted anywhere in this app. Extracted here
// (Phase 7) so the Query Inventory (Phase 4) and Recommendations/Governance (Phase 7)
// tabs share one implementation instead of two copies.
export function buildDocumentDeepLink(appType: string, documentId: string): string | null {
  // Only dashboard/notebook routes name a document; any other appType (e.g. "intent",
  // "apps", "entity") is a non-document UI route and gets no link — it used to fall
  // through to a broken dashboards-app link.
  if (!documentId || (appType !== "dashboard" && appType !== "notebook")) return null;
  const appId = appType === "notebook" ? "dynatrace.notebooks" : "dynatrace.dashboards";
  // Real bug fix: this previously assumed getEnvironmentUrl() always returns a
  // trailing slash (undocumented in its own .d.ts) and concatenated `ui/apps/...`
  // directly onto it. Confirmed via a real user report that at least one tenant
  // (tge-nonprod) returns it WITHOUT a trailing slash, producing a broken
  // "...dynatrace.comui/apps/..." link. Stripping any trailing slash before adding
  // exactly one back makes this correct regardless of which format a given tenant's
  // getEnvironmentUrl() returns.
  const base = getEnvironmentUrl().replace(/\/+$/, "");
  return `${base}/ui/apps/${appId}/${appType}/${documentId}`;
}

// Phase 19 — real cross-app handoff to the sibling Anomaly Detector Optimiser app
// (recorded as a future note in Phase 18, actually built here). Reuses the exact same
// getEnvironmentUrl()-derived base as buildDocumentDeepLink above — the tenant host is
// NEVER hardcoded, so this works on any tenant this app is installed on, not just the
// one used during development.
const ANOMALY_OPTIMISER_APP_ID = "my.anomaly.optimiser";

export function buildAnomalyOptimiserAppLink(): string {
  const base = getEnvironmentUrl().replace(/\/+$/, "");
  return `${base}/ui/apps/${ANOMALY_OPTIMISER_APP_ID}/`;
}
