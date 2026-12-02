import { documentsClient } from "@dynatrace-sdk/client-document";
import { createConcurrencyLimiter } from "./concurrency";
import { platformErrorStatus, withTransientRetry } from "./dql";
import { canonicalizeDocumentId, isRealDocumentId } from "./documentId";
import { InvalidInputError } from "./inputValidation";

// Private label (2026-11-02) — can the viewer open these dashboards / notebooks?
// One Document API metadata call per id (`getDocumentMetadata`, never the content; scope
// document:documents:read). App Functions run as the viewing user, so "private" means
// "not accessible to YOU" (not shared with you, or deleted), not "private to its owner".
// Names (user, 2026-11-02; lifts the "no name resolution" rule for accessible documents
// only): the same metadata answer carries the document's `name`, returned for an
// accessible document only. No extra call, never the content. Names are display only and
// are never sent to Davis Assist.
//
// Status split (same platform-status reading as api/lib/querySources.ts /
// realQueryText.ts, platformErrorStatus): 403 / 404 → "private"; success → "accessible";
// anything else (429 / 5xx after the retries, 401, a network failure) → "error", which the
// UI treats as unknown.

export type DocumentAccessStatus = "accessible" | "private" | "error";

/** `name` only when status is "accessible" (and the metadata has a non-empty name). */
export interface DocumentAccessEntry {
  status: DocumentAccessStatus;
  name?: string;
}

export interface DocumentAccessResult {
  access: Record<string, DocumentAccessEntry>;
}

/** Most ids per call (deduped, after the id rules). */
export const MAX_DOCUMENT_ACCESS_IDS = 300;
/** Metadata calls in flight at once, per function call. */
export const DOCUMENT_ACCESS_CONCURRENCY = 12;

/** The ids of `{ ids: string[] }`: canonicalised (URL query string dropped), deduped, and
 * only those that pass isRealDocumentId (a UUID or a document slug id). Anything else is
 * left out of the response, never sent to the Document API. Throws above
 * MAX_DOCUMENT_ACCESS_IDS (InvalidInputError: an INVALID_INPUT response, R10 bug #25). */
export function documentAccessIdsOf(payload: unknown): string[] {
  const raw = payload && typeof payload === "object" ? (payload as { ids?: unknown }).ids : undefined;
  const list: unknown[] = Array.isArray(raw) ? raw : [];
  const ids = new Set<string>();
  for (const value of list) {
    if (typeof value !== "string") continue;
    const id = canonicalizeDocumentId(value.trim());
    if (isRealDocumentId(id)) ids.add(id);
  }
  if (ids.size > MAX_DOCUMENT_ACCESS_IDS) {
    throw new InvalidInputError(`Too many document ids: at most ${MAX_DOCUMENT_ACCESS_IDS} per call.`);
  }
  return [...ids];
}

/** A failed metadata call: 403 (forbidden) or 404 (not found) → "private"; any other
 * failure → "error" (unknown). */
export function classifyDocumentAccessError(err: unknown): DocumentAccessStatus {
  const status = platformErrorStatus(err);
  return status === 403 || status === 404 ? "private" : "error";
}

type MetadataFetch = (id: string) => Promise<unknown>;

/** The answer for a successful metadata call: accessible, with its trimmed name when present. */
export function accessibleEntry(metadata: unknown): DocumentAccessEntry {
  const name = (metadata as { name?: unknown } | null | undefined)?.name;
  const trimmed = typeof name === "string" ? name.trim() : "";
  return trimmed ? { status: "accessible", name: trimmed } : { status: "accessible" };
}

const fetchMetadata: MetadataFetch = (id) => documentsClient.getDocumentMetadata({ id });

/** Access per id; never rejects. 429 / 5xx are retried (withTransientRetry) before they
 * count as "error". */
export async function checkDocumentAccess(
  ids: readonly string[],
  fetch: MetadataFetch = fetchMetadata
): Promise<Record<string, DocumentAccessEntry>> {
  const limit = createConcurrencyLimiter(DOCUMENT_ACCESS_CONCURRENCY);
  const entries = await Promise.all(
    ids.map(async (id): Promise<[string, DocumentAccessEntry]> => {
      try {
        return [id, accessibleEntry(await limit(() => withTransientRetry(() => fetch(id))))];
      } catch (err) {
        return [id, { status: classifyDocumentAccessError(err) }];
      }
    })
  );
  return Object.fromEntries(entries);
}
