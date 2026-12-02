// Phase 22 (Phase 21a follow-up): shared document-ID canonicalisation, used by both
// api/lib/documentCostCensus.ts and assetWorkspaceSummary.function.ts, so a document
// counted by one is identified exactly the same way in the other.
//
// Real, confirmed defect (Phase 21a): the app's own client.source parse pattern (used
// throughout to recover app_type/document_id) does not strip URL query-string suffixes
// (`?DT_APP_ID=...`, `?focus=true`, `?locationAppIds=...`), so the SAME real document
// can appear as 2+ different raw document_id values. Confirmed live: 94 raw parsed
// notebook document_id values reduced to 74 real distinct documents once normalised.
// This module is the one, shared place
// that normalisation now happens — `assetWorkspaceSummary.function.ts` already had its
// own local `cleanDocumentId` (Phase 16) doing the same "?" split; this supersedes it
// with an added, honest check for non-document routes (isRealDocumentId below).

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Strips a trailing URL query string (everything from "?" onward) without altering the
 * UUID itself. Safe on an already-clean id (no-op) and on an empty string (returns ""). */
export function canonicalizeDocumentId(rawDocumentId: string): string {
  if (!rawDocumentId) return "";
  return rawDocumentId.split("?")[0];
}

/** Q21 follow-up: a ready-made / app-shipped / custom-id document has a slug id, not a
 * UUID — confirmed live via the Document API (GET /platform/document/v1/documents/<id>
 * returns 200 with type "dashboard" for e.g. "fulfilment-proposition-health-nonprod",
 * "dynatrace.kubernetes.kubernetes-cluster"; "dynatrace.notebooks.getting-started" is a
 * real notebook document too). The character set is deliberately narrow: it is what
 * keeps a document id safe to interpolate into DQL `contains(client.source, "...")`
 * (api/lib/documentCostCensus.ts) — no quote, parenthesis, whitespace, slash or "?". */
const SLUG_DOCUMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

/** App types whose `/ui/<appType>/<id>` route names a real document. */
const DOCUMENT_APP_TYPES = new Set(["dashboard", "notebook"]);

/** Real, honest check: is this a genuine document id, or a non-document UI route that the
 * same `client.source` parse pattern can also produce?
 * - A UUID is always a document id.
 * - A slug id (SLUG_DOCUMENT_ID_PATTERN) is a document id only when the route's appType is
 *   "dashboard" or "notebook" — or when no appType is known (undefined: e.g. an id handed
 *   in by a caller that already scoped it to a document type). Any other appType is a
 *   non-document route even when the id looks like a slug: "intent" (confirmed live:
 *   "view-query-in-modal"), "apps" (an app page such as "dynatrace.logs/"), "entity"
 *   (an entity page such as "SERVICE-…"). An empty appType is not undefined: rejected.
 * Only a canonicalized id should be passed here (call canonicalizeDocumentId first). */
export function isRealDocumentId(canonicalDocumentId: string, appType?: string): boolean {
  if (UUID_PATTERN.test(canonicalDocumentId)) return true;
  if (!SLUG_DOCUMENT_ID_PATTERN.test(canonicalDocumentId)) return false;
  return appType === undefined || DOCUMENT_APP_TYPES.has(appType);
}
