import { documentsClient } from "@dynatrace-sdk/client-document";
import { createConcurrencyLimiter } from "./concurrency";
import { platformErrorStatus, withTransientRetry } from "./dql";
import { createScopedMemo } from "./requestMemo";
import { canonicalizeDocumentId } from "./documentId";

// Real, confirmed platform discovery (reported directly by the user, with the actual
// dashboard's exported JSON as evidence): dt.system.query_executions' own query_string
// field is NOT the verbatim, human-authored DQL — Grail itself masks every double-
// quoted string literal down to a literal "*" before recording it (almost certainly for
// query-shape grouping/cardinality reasons at the platform level, the same real reason
// this app's own recommendationsTrueDuplicate.function.ts normalizes independently).
// Confirmed empirically: masking every string literal in a real dashboard tile's own
// stored query (fetched directly from the Document service) with `"..."` -> `"*"`
// produces an EXACT, byte-for-byte match against the platform-recorded query_string for
// a real execution of that tile. This means the true literal query is NOT recoverable
// from query_executions at all — it has to be fetched from the document it actually
// lives in (a dashboard's tiles, matched by re-applying the same masking to each tile's
// own query and comparing against the masked value already in hand).
//
// This is intentionally scoped to DASHBOARD documents only (the real `tiles: {
// [id]: { query } }` shape confirmed via the user's own attached export) — notebook
// documents are a different, unconfirmed shape, so a notebook document simply won't
// match (isDashboardDocument returns false) and callers get an empty candidate list,
// same as any other resolution failure.
//
// Phase 12 -> Phase 13 revision (reported directly by the user, investigated and
// confirmed live): a masked shape is not always unique WITHIN one dashboard - two real
// tiles can independently mask to the identical shape (confirmed on the user's own real
// "Order Adapter - UAT" dashboard: tiles "2" and "6" differ only in a pod-name-prefix
// string literal, which masking erases). The original version of this function returned
// the FIRST matching tile unconditionally, which could confidently attribute the WRONG
// tile's real query to an execution with no warning - worse than an honest masked
// fallback. Fixed by returning EVERY matching tile as a candidate (keyed by its real,
// literal object key in the dashboard JSON's `tiles` map - never a derived index/
// position) instead of picking one. Callers decide how to present 1 candidate (the
// normal, unambiguous case) vs 2+ (a genuine, confirmed-live collision - see the
// Phase 12 build-plan entry for the real evidence dt.system.query_executions itself
// carries no tile/widget id to disambiguate with, so this can't be resolved further).
//
// Phase 14 revision (real, live-confirmed refinement to the masking model itself, found
// while investigating why most rows resolved 0 candidates even for genuinely accessible
// dashboards): the platform's own masking is NOT a blanket "every quoted string -> *".
// Confirmed live on a real dashboard ("Shopping Assistant MCP server",
// a dashboard's documentId, tile "4"): its saved query contains
// `parse content, "JSON:log"` and `fieldsFlatten log, prefix: "log."` - and the REAL,
// platform-recorded execution for that exact tile preserves both of those literals
// VERBATIM, while masking every comparison-value literal elsewhere in the same query
// (`k8s.namespace.name == "*"`, etc.) to "*" as expected. Independently corroborated by
// a totally different finding type's own raw query_string (Missing Best Practices):
// `fetch logs, bucket: "ecf-of-logs"` keeps "ecf-of-logs" unmasked while
// `matchesValue(k8s.deployment.name, "*")` in the same query IS masked. The real rule:
// string arguments that describe a query's SHAPE/schema (a `parse` command's pattern
// string; a named `word: "..."` parameter like `prefix:`/`bucket:`) are preserved,
// while string literals used as comparison/match VALUES are masked. This function's
// own masking previously blanket-masked everything, which meant it could never produce
// an exact match against the real platform value for any tile using `parse` or a named
// string parameter - a real, silent false-negative class, now fixed by protecting those
// two constructs from masking before applying the blanket mask, then restoring them.
//
// Phase 14 flagged the dashboard-variable case as an irreducible limitation - true for
// recovering the EXACT runtime value, but Phase 15 (real, confirmed user finding,
// verified against the actual dashboard JSON) showed that calling it "no matching tile
// pattern found" was itself misleading: on the same dashboard, tile "17" ("Schema
// validation rejections by tool") is structurally IDENTICAL to a real True Duplicate
// row's masked query in every position except that tile 17 has `$namespace`/`$workload`
// where the row has "*" - a real, live, byte-for-byte structural match once a variable
// reference is treated as "plausibly satisfies a masked position" instead of "not a
// match". A genuine check across the real datasets (100-row True Duplicate, 30-row
// High-Refresh Dashboard) - not assumed, counted tile-by-tile against every real,
// accessible document - found this is NOT rare and NOT universal: 13 of 17 real
// `no_matching_tile` High-Refresh rows and 19 of 40 real `no_matching_tile` True
// Duplicate rows are genuine variable-aware structural matches to a real tile. Calling
// all of them "no matching tile pattern found" was actively wrong for most of them.
//
// Phase 15 fix: a THIRD comparison mode, `probable_variable_match`, distinct from both
// `resolved` (exact literal match, fully confirmed) and `no_matching_tile` (genuinely no
// structural match, not even a variable-based one). A tile counts as a probable
// variable match when substituting every `$identifier` reference in its masked query
// with the literal "*" produces an exact match against the row's masked value. This is
// NOT silently upgraded to `resolved` - the variable's real runtime value is still
// unknown, so the match is probable, not confirmed - see RealQueryResolutionStatus and
// resolveRealQueryText below. Confirmed live: a real dashboard variable reference is a
// bare `$identifier` token (`$namespace`, `$workload`, `$Environment`, `$MerchantName`,
// etc.) and can appear standalone as a comparison value, as a bare function argument
// (`isNull($MerchantName)`), or repeated multiple times within one larger boolean
// expression - not only as a whole, single comparison value - confirmed via real tile
// source across 2 independent real dashboards.

// Sentinel wrapping a protected literal's index during masking below - a Unicode
// Private Use Area code point (U+E000/U+E001), guaranteed never to appear in real DQL
// text. A NUL/control character would work too but trips eslint's no-control-regex rule.
const PROTECT_START = String.fromCodePoint(0xe000);
const PROTECT_END = String.fromCodePoint(0xe001);

function maskStringLiterals(query: string): string {
  const protectedLiterals: string[] = [];
  const protect = (value: string) =>
    value
      // A `parse` command's second argument is a pattern string describing the query's
      // shape, not a filter value - e.g. `parse content, "JSON:log"`.
      .replace(/(\bparse\s+[^,]+,\s*)("(?:[^"\\]|\\.)*")/g, (_all, prefix: string, literal: string) => {
        protectedLiterals.push(literal);
        return `${prefix}${PROTECT_START}${protectedLiterals.length - 1}${PROTECT_END}`;
      })
      // A named `word: "..."` parameter (e.g. `prefix: "log."`, `bucket: "ecf-of-logs"`)
      // configures the command itself, not a filter value.
      .replace(/(\b\w+:\s*)("(?:[^"\\]|\\.)*")/g, (_all, prefix: string, literal: string) => {
        protectedLiterals.push(literal);
        return `${prefix}${PROTECT_START}${protectedLiterals.length - 1}${PROTECT_END}`;
      });
  const protectedQuery = protect(query);
  const masked = protectedQuery.replace(/"(?:[^"\\]|\\.)*"/g, '"*"');
  const restorePattern = new RegExp(`${PROTECT_START}(\\d+)${PROTECT_END}`, "g");
  return masked.replace(restorePattern, (_all, index: string) => protectedLiterals[Number(index)]);
}

interface DashboardDocumentShape {
  tiles?: Record<string, { query?: unknown }>;
}

function isDashboardDocument(value: unknown): value is DashboardDocumentShape {
  return typeof value === "object" && value !== null && "tiles" in value;
}

async function binaryToString(input: unknown): Promise<string> {
  if (!input) return "";
  if (typeof input === "string") return input;
  if (
    typeof input === "object" &&
    input !== null &&
    "get" in input &&
    typeof (input as { get?: unknown }).get === "function"
  ) {
    try {
      return await (input as { get: (type: "text") => Promise<string> }).get("text");
    } catch {
      return "";
    }
  }
  if (input instanceof Uint8Array) return new TextDecoder().decode(input);
  if (Array.isArray(input)) return new TextDecoder().decode(new Uint8Array(input));
  if (typeof input === "string" || typeof input === "number" || typeof input === "boolean") {
    return String(input);
  }
  return "";
}

export interface RealQueryCandidate {
  /** The tile's real, literal key in the dashboard document's `tiles` object (e.g.
   * "2", "6") - read directly from Object.entries, never a derived index/position. */
  tileNumber: string;
  /** That tile's own real, unmodified, literal query text - variable references (e.g.
   * `$namespace`) are visible verbatim here for a `probable_variable_match` candidate. */
  queryText: string;
  /** Phase 15: present only for a `probable_variable_match` candidate - the distinct
   * dashboard variable(s) (e.g. "$namespace") that occupy the masked position(s) this
   * candidate matched under. Absent for a fully `resolved` exact match. */
  variables?: string[];
}

/** Phase 14: distinguishes WHY no candidate was found, instead of collapsing every
 * failure into one generic "unavailable" state - requested directly by the user after
 * confirming (live, via a temporary diagnostic function) that some document ids
 * genuinely fail to fetch (`Document not accessible`, e.g. deleted or permission-
 * denied) while others fetch fine as real dashboards but simply have no tile whose
 * masked shape matches. Phase 15 adds `probable_variable_match`: a real, structural
 * match exists, but only after treating a dashboard variable reference as a stand-in for
 * a masked position - a plausible, likely source, not a confirmed one. Do not collapse
 * this into `no_matching_tile` (a real match WAS found) or silently upgrade it to
 * `resolved` (the variable's actual runtime value is still unknown).
 *
 * Phase 19: `not_applicable` is a real, distinct correctness fix, not a cosmetic
 * addition - found via a real user visual walkthrough of Asset Workspace's Davis
 * Anomaly Detector / Workflow rows, which showed "Inaccessible" for every one of their
 * findings. That was actively wrong: a detector or workflow execution has no
 * `documentId` at all because it was never dashboard/notebook-sourced in the first
 * place - there is no document to even attempt fetching, which is a fundamentally
 * different, honest state from "we had a real document id and the fetch failed"
 * (`inaccessible`). Returned whenever the caller has no documentId to try at all -
 * never conflated with a real, attempted-and-failed fetch. */
export type RealQueryResolutionStatus =
  | "resolved"
  | "probable_variable_match"
  | "no_matching_tile"
  | "inaccessible"
  | "not_applicable";

export interface RealQueryResolution {
  status: RealQueryResolutionStatus;
  candidates: RealQueryCandidate[];
}

// A real dashboard variable reference: a bare `$identifier` token - confirmed live
// across 2 independent real dashboards to appear standalone as a comparison value, as a
// bare function argument (`isNull($MerchantName)`), and repeated multiple times within
// one larger boolean expression.
const VARIABLE_REFERENCE = /\$[A-Za-z_][A-Za-z0-9_]*/g;

export interface DashboardTiles {
  accessible: boolean;
  /** Real tiles straight from the document — undefined when the document fetched fine
   * but wasn't dashboard-shaped at all (no genuine tiles to match against), which is
   * distinct from `accessible: false` (the fetch itself failed). */
  tiles?: Record<string, { query?: unknown }>;
  /** Q20-P: true only when `accessible` is false because the fetch kept failing with a
   * transient platform error (429 / 5xx) on every retry — the document may well be
   * readable. Reported as "inaccessible" (there is no better status today) but never
   * memoised, so the next request tries again. */
  transientFailure?: boolean;
}

// Q20-P — real, live-measured problem this fixes: one Asset Workspace request issued
// ~150 document GETs for ~41 distinct documents, ~100 of them in flight at once (True
// Duplicate resolves every row in one Promise.all), which crossed the platform's per-user
// "Too many parallel requests" ceiling (~65-75 in flight). The 429'd fetches were then
// recorded as "inaccessible", so status counts were wrong and varied per run. Now:
// - each document is fetched once per request (short per-user memo, see requestMemo.ts);
// - at most DOCUMENT_FETCH_CONCURRENCY fetches are in flight across the whole process;
// - a transient failure (429 / 5xx) is retried with jittered backoff, max 3 attempts;
// - a 403 / 404 (and any other permanent failure — 400 for a malformed id, unparseable
//   content) stays "inaccessible", exactly as before.
const DOCUMENT_FETCH_CONCURRENCY = 12;
const DOCUMENT_MEMO_TTL_MS = 10_000;
const limitDocumentFetch = createConcurrencyLimiter(DOCUMENT_FETCH_CONCURRENCY);
const documentMemo = createScopedMemo<DashboardTiles>(DOCUMENT_MEMO_TTL_MS);

function isTransientFetchError(err: unknown): boolean {
  const status = platformErrorStatus(err);
  // No status at all is a network-level failure — also worth a retry.
  return status === undefined || status === 429 || status >= 500;
}

async function loadDashboardTiles(documentId: string): Promise<DashboardTiles> {
  let loaded: Awaited<ReturnType<typeof documentsClient.getDocument>>;
  try {
    loaded = await limitDocumentFetch(() =>
      withTransientRetry(() => documentsClient.getDocument({ id: documentId }))
    );
  } catch (err) {
    // A real, confirmed failure mode (live-tested): `getDocument`/`getDocumentMetadata`
    // reject with "Document not accessible: <id>" (403/404) for a deleted or
    // permission-denied document id - genuinely different from a document that fetches
    // fine but has no matching tile.
    return isTransientFetchError(err) ? { accessible: false, transientFailure: true } : { accessible: false };
  }
  try {
    const content = await binaryToString(loaded.content);
    const parsed: unknown = JSON.parse(content || "{}");
    if (!isDashboardDocument(parsed) || !parsed.tiles) {
      return { accessible: true };
    }
    return { accessible: true, tiles: parsed.tiles };
  } catch {
    // Unparseable content: unchanged from before this phase (counted as inaccessible).
    return { accessible: false };
  }
}

/** Fetches and parses ONE dashboard document — the real I/O, done here and nowhere
 * else. Split out of `findCandidatesInDocument` (Quadrant Build Plan Q-series' High-
 * Refresh Dashboard phase) so a caller resolving MANY queries against the SAME
 * document (several flagged tiles on one dashboard) can fetch it exactly once instead
 * of once per query — see the High-Refresh Dashboard finding's own App Function for
 * the real, measured duplicate-fetch problem this fixes. Q20-P: also memoised per
 * request across callers, concurrency-limited and retried (see above). */
export async function fetchDashboardTiles(documentId: string): Promise<DashboardTiles> {
  return documentMemo.get(documentId, () => loadDashboardTiles(documentId), (result) => !result.transientFailure);
}

/** Pure matching logic (no I/O) against an already-fetched tile set — every real tile-
 * matching rule (exact mask match, then the variable-substitution fallback) lives here,
 * unchanged from the original single fetch-and-match function this was split out of. */
export function matchQueryAgainstTiles(
  tiles: Record<string, { query?: unknown }> | undefined,
  maskedQueryText: string
): { exact: RealQueryCandidate[]; variableAware: RealQueryCandidate[] } {
  const exact: RealQueryCandidate[] = [];
  const variableAware: RealQueryCandidate[] = [];
  if (!tiles) return { exact, variableAware };
  for (const [tileNumber, tile] of Object.entries(tiles)) {
    if (typeof tile.query !== "string") continue;
    const maskedTile = maskStringLiterals(tile.query);
    if (maskedTile === maskedQueryText) {
      exact.push({ tileNumber, queryText: tile.query });
      continue;
    }
    const variables = maskedTile.match(VARIABLE_REFERENCE);
    if (!variables) continue;
    // Second comparison pass: a variable reference plausibly satisfies whatever the
    // platform masked at that same position, since the platform substitutes the
    // variable's real runtime value before masking/recording an execution.
    const variableSubstituted = maskedTile.replace(VARIABLE_REFERENCE, '"*"');
    if (variableSubstituted === maskedQueryText) {
      variableAware.push({ tileNumber, queryText: tile.query, variables: Array.from(new Set(variables)) });
    }
  }
  return { exact, variableAware };
}

/** Resolves ONE query's candidates against an ALREADY-FETCHED dashboard (via
 * `fetchDashboardTiles`) — the same single-document status rules `resolveRealQueryText`
 * applies internally, exposed directly for a caller that fetched the document itself
 * to avoid a second, redundant fetch per query. */
export function resolveAgainstFetchedTiles(
  fetched: DashboardTiles,
  maskedQueryText: string
): RealQueryResolution {
  if (!fetched.accessible) return { status: "inaccessible", candidates: [] };
  const { exact, variableAware } = matchQueryAgainstTiles(fetched.tiles, maskedQueryText);
  if (exact.length > 0) return { status: "resolved", candidates: exact };
  if (variableAware.length > 0) return { status: "probable_variable_match", candidates: variableAware };
  return { status: "no_matching_tile", candidates: [] };
}

async function findCandidatesInDocument(
  documentId: string,
  maskedQueryText: string
): Promise<{ accessible: boolean; exact: RealQueryCandidate[]; variableAware: RealQueryCandidate[] }> {
  const fetched = await fetchDashboardTiles(documentId);
  if (!fetched.accessible) return { accessible: false, exact: [], variableAware: [] };
  const { exact, variableAware } = matchQueryAgainstTiles(fetched.tiles, maskedQueryText);
  return { accessible: true, exact, variableAware };
}

// Best-effort: tries each candidate document in order. Exact matches take priority over
// variable-aware ones across the WHOLE list of documents (a confirmed match in one
// document should never be shadowed by a merely-probable one in another). Within each
// tier, only the first document with any match is used - trying further documents once
// one has already produced a match would mix candidates from unrelated documents into
// one list, which is not useful (same reasoning Phase 12/13 established for exact
// matches, extended here to the variable-aware tier).
//
// Q20-D2: "in order" is now the SORTED, de-duplicated id order — the caller's list is a
// DQL collectDistinct() whose order is not guaranteed, so "the first document with a
// match" used to vary between runs. This row-level result only answers "is there a real
// tile for this query in ANY of its documents" (the Recommendations tab's one-row view);
// it is never credited to a specific document. A caller that credits a multi-document
// finding to each of its documents (Asset Workspace, for a True Duplicate) resolves each
// document on its own with resolveRealQueryTextPerDocument below, so one document's
// tile numbers are never shown against another document.
export async function resolveRealQueryText(
  documentIds: string[],
  maskedQueryText: string
): Promise<RealQueryResolution> {
  // Phase 19 correctness fix: no documentId to try at all means there was never a
  // document in the first place (a Davis Anomaly Detector, workflow, or Query API/
  // integration execution has no client.source dashboard/notebook URL) - genuinely
  // different from a real document id that failed to fetch. Checked BEFORE the loop so
  // this never depends on a real fetch attempt/failure.
  const realDocumentIds = sortedDistinctDocumentIds(documentIds);
  if (realDocumentIds.length === 0) {
    return { status: "not_applicable", candidates: [] };
  }

  let sawAccessibleDocument = false;
  const variableAwareByDocument: RealQueryCandidate[][] = [];
  for (const rawDocumentId of realDocumentIds) {
    // Phase 16 defensive hardening: the parse pattern used by every finding type
    // (see the header comment above) captures an unbounded trailing STRING token for
    // document_id, so a real client.source with extra query params (confirmed live: a
    // notebook execution whose source ends in an app-id query parameter) can leave that
    // suffix attached to document_id. Live-tested before adding this: the Document
    // Service SDK already
    // tolerates the raw, unstripped id for the 2 real cases found (identical "Document
    // not accessible" error either way - both are genuinely inaccessible documents, not
    // a suffix artifact) - this strip is a zero-risk guard against a theoretical case
    // where it might not be as tolerant, not a fix for an observed misclassification.
    const documentId = rawDocumentId.split("?")[0];
    const { accessible, exact, variableAware } = await findCandidatesInDocument(documentId, maskedQueryText);
    if (accessible) sawAccessibleDocument = true;
    if (exact.length > 0) return { status: "resolved", candidates: exact };
    if (variableAware.length > 0) variableAwareByDocument.push(variableAware);
  }
  if (variableAwareByDocument.length > 0) {
    return { status: "probable_variable_match", candidates: variableAwareByDocument[0] };
  }
  return { status: sawAccessibleDocument ? "no_matching_tile" : "inaccessible", candidates: [] };
}

/** Q20-D2 — the non-empty, de-duplicated ids of a finding's documents, canonicalised
 * (query-string suffix stripped, see the Phase 16 note in resolveRealQueryText) and
 * sorted, so every caller iterates a multi-document finding's documents in the same,
 * deterministic order whatever order collectDistinct() returned them in. The same
 * canonical id Asset Workspace keys its document assets by (api/lib/documentId.ts). */
export function sortedDistinctDocumentIds(documentIds: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const raw of documentIds) {
    const id = canonicalizeDocumentId(raw);
    if (id) ids.add(id);
  }
  return Array.from(ids).sort();
}

/** Q20-D2 — resolves one query against EACH of its documents separately (keyed by the
 * canonical id from sortedDistinctDocumentIds), for a caller that credits a multi-
 * document finding to every one of its documents: each document then carries only its
 * own tiles and its own status, never another document's. Document fetches go through
 * the same per-request memo and concurrency limit as resolveRealQueryText, so a document
 * already fetched for the row-level result is not fetched again. Never rejects: an
 * unexpected failure for one document reads as "inaccessible" for that document only. */
export async function resolveRealQueryTextPerDocument(
  documentIds: readonly string[],
  maskedQueryText: string
): Promise<Map<string, RealQueryResolution>> {
  const ids = sortedDistinctDocumentIds(documentIds);
  const resolutions = await Promise.all(
    ids.map(async (id): Promise<RealQueryResolution> => {
      try {
        return resolveAgainstFetchedTiles(await fetchDashboardTiles(id), maskedQueryText);
      } catch {
        return { status: "inaccessible", candidates: [] };
      }
    })
  );
  return new Map(ids.map((id, index) => [id, resolutions[index]]));
}
