import { useEffect, useSyncExternalStore } from "react";
import { functions } from "@dynatrace-sdk/app-utils";
import type { DocumentAccessEntry, DocumentLabels } from "./privateAssetLabel";

// Document labels (2026-11-02) — whether the viewer can open each dashboard / notebook, and
// the name of the ones they can (api/documentAccess, metadata only, run as the viewing user).
// Ids asked for in the same tick, by any number of hooks, are batched (at most MAX_IDS per
// call, calls one after another so the per-user parallel-request ceiling is never
// multiplied) and each answer is cached for the session (module-level Map). "accessible"
// (with or without a name) and "private" are kept; an "error" answer or a failed call is not
// cached, so a later request retries it. Pending or error = no label change. Callers pass
// ids only once their page's data has loaded, so this never delays the page. The hook
// returns one DocumentLabels object whose identity changes only when a new private id or a
// new name arrives (answers are never revised within a session), so a table's column
// definitions memoised on it are rebuilt only then. Names are display only: never sent to
// Davis Assist.

const MAX_IDS = 300;

const results = new Map<string, DocumentAccessEntry>();
/** Ids the function left out of a successful answer (not a real document id): not asked again. */
const skipped = new Set<string>();
const inFlight = new Set<string>();
const queue = new Set<string>();
let scheduled = false;

let snapshot: DocumentLabels = { privateIds: new Set(), names: new Map() };
const listeners = new Set<() => void>();

function publish() {
  const privateIds = new Set<string>();
  const names = new Map<string, string>();
  for (const [id, entry] of results) {
    if (entry.status === "private") privateIds.add(id);
    else if (entry.name) names.set(id, entry.name);
  }
  if (privateIds.size === snapshot.privateIds.size && names.size === snapshot.names.size) return;
  snapshot = { privateIds, names };
  for (const listener of listeners) listener();
}

function entryOf(value: unknown): DocumentAccessEntry | null {
  const entry = value as { status?: unknown; name?: unknown } | null | undefined;
  if (entry?.status === "private") return { status: "private" };
  if (entry?.status === "accessible") {
    return typeof entry.name === "string" && entry.name ? { status: "accessible", name: entry.name } : { status: "accessible" };
  }
  return null;
}

async function flush() {
  scheduled = false;
  const ids = [...queue];
  queue.clear();
  for (let i = 0; i < ids.length; i += MAX_IDS) {
    const batch = ids.slice(i, i + MAX_IDS);
    try {
      const response = await functions.call("documentAccess", { data: { ids: batch } });
      const body = (await response.json()) as { access?: Record<string, unknown> } | null;
      const access = body?.access ?? {};
      for (const id of batch) {
        if (!(id in access)) {
          skipped.add(id);
          continue;
        }
        const entry = entryOf(access[id]);
        if (entry) results.set(id, entry);
      }
    } catch {
      // Unknown for this batch: no label change; asked again on a later request.
    } finally {
      for (const id of batch) inFlight.delete(id);
      publish();
    }
  }
}

/** Queues the ids not yet answered or in flight. */
export function requestDocumentAccess(ids: readonly string[]): void {
  for (const id of ids) {
    if (!id || results.has(id) || skipped.has(id) || inFlight.has(id)) continue;
    inFlight.add(id);
    queue.add(id);
  }
  if (queue.size > 0 && !scheduled) {
    scheduled = true;
    window.setTimeout(() => void flush(), 0);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const getSnapshot = () => snapshot;

/** The session's private ids and document names, after asking for `ids` while `enabled`.
 * Pass ids only once the page's main data has loaded. */
export function useDocumentAccess(ids: readonly string[], enabled = true): DocumentLabels {
  const key = enabled ? ids.join("\n") : "";
  useEffect(() => {
    if (key) requestDocumentAccess(key.split("\n"));
  }, [key]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
