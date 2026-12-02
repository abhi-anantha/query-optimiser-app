// Phase 23: UI-side mirror of api/lib/documentId.ts's canonicalizeDocumentId — kept as a
// separate copy rather than a shared import, same runtime/tsconfig-split convention
// already used throughout this app (types/inventory.ts, types/assetWorkspace.ts, etc.):
// the UI bundle and the App Function sandbox are different runtimes.
//
// Real, confirmed defect (Phase 21a/22): the app's own client.source parse pattern
// (used throughout to recover app_type/document_id) does not strip URL query-string
// suffixes (`?DT_APP_ID=...`, `?focus=true`, `?locationAppIds=...`), so the SAME real
// document can appear with 2+ different raw document_id values, and a raw suffixed id
// should never be shown as, or used to build a link for, a document's real identity.
export function canonicalizeDocumentId(rawDocumentId: string): string {
  if (!rawDocumentId) return "";
  return rawDocumentId.split("?")[0];
}
