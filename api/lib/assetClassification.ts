import { isRealDocumentId } from "./documentId";

// Q21 follow-up (A2/A3) — the shared client.source parse pattern also matches app pages
// (`/ui/apps/dynatrace.logs/`, `/ui/apps/dynatrace.launcher/getting-started`: app_type
// "apps") and classic entity pages (`/ui/entity/SERVICE-…`: app_type "entity"). Those
// are not documents: the document census never prices them, so a finding keyed on one
// became a $0, no-cost "Dashboard" row while the cost of the very same queries sat on its
// application context's row (`dynatrace.appshell`, `dynatrace.classic.embedded-logs`)
// with zero findings. Such a finding belongs to its context asset instead. Only applies
// when the finding carries a real context outside the two document apps — a
// non-document route inside dynatrace.dashboards / dynatrace.notebooks (e.g. the
// "view-query-in-modal" intent) is left exactly as before.
const DOCUMENT_APP_CONTEXTS = new Set(["dynatrace.dashboards", "dynatrace.notebooks"]);
export function isMisKeyedContextFinding(cleanedDocumentId: string, appType: string, sourceContext: string): boolean {
  if (!cleanedDocumentId || !sourceContext || DOCUMENT_APP_CONTEXTS.has(sourceContext)) return false;
  return !isRealDocumentId(cleanedDocumentId, appType);
}

// Phase 19 — explicit, rule-based asset-type classification (a real user-flagged
// correctness/UX requirement: Asset Type must never be empty). Document-backed assets
// use the same appType this app already resolves elsewhere (Dashboard/Notebook); a
// documentId-less asset is classified from its own real resolved context, following the
// user's stated rules:
// - a context indicating a DETECTOR -> "Davis Anomaly Detector"
// - a context indicating AUTOMATION/WORKFLOW -> "Workflow"
// - anything else (the generic "workflow / query API / other" fallback, meaning
//   NEITHER internal_service_context NOR application_context resolved to anything real)
//   -> "Query API / Integration". Real, live investigation (Phase 19, Step 1) found this
//   is not a guess: EVERY real sample in this bucket, across every group down to the
//   smallest observed, carries `query_pool == "API"` and a real integration client
//   identity (`dtctl` CLI with various AI agents, an MCP server, a JetBrains IDE
//   plugin) - genuinely API/tool-driven, not ad-hoc human activity. If a future,
//   genuinely different case is ever found in this bucket, it needs its own
//   re-investigation - this is not asserted as permanently exhaustive.
export function classifyAssetType(documentId: string, appType: string, sourceContext: string): string {
  if (documentId) return appType === "notebook" ? "Notebook" : "Dashboard";
  const ctx = sourceContext.toLowerCase();
  if (ctx.includes("detector")) return "Davis Anomaly Detector";
  if (ctx.includes("automation")) return "Workflow";
  return "Query API / Integration";
}

// Phase 19: whether tile resolution (realQueryText) is even meaningful for an asset
// type - it is scoped to dashboard/notebook documents ONLY (api/lib/realQueryText.ts's
// own header comment). A Davis Anomaly Detector/Workflow/Query API asset was never
// dashboard/notebook-sourced, so its contributing rows now correctly carry the
// `not_applicable` status (see api/lib/realQueryText.ts's Phase 19 addition) rather
// than a misleading `inaccessible` - this helper exists so the UI can render an
// asset-type-appropriate message without re-deriving the same logic.
export function isDocumentBackedAssetType(assetType: string): boolean {
  return assetType === "Dashboard" || assetType === "Notebook";
}
