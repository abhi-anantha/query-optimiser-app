// Security Fix Prompt S2, Part D4 — S1 (Security_Findings.md, S-03) found real,
// unescaped `in(query_id, {"id1","id2",...})` interpolation in 3 files, but confirmed
// it unreachable: every real `query_id` value is UUID-shaped (live-verified via
// `/api/inventoryTopQueryIds`, e.g. "00000000-0000-0000-0000-000000000000") and
// originates entirely from a PRIOR query's own Grail result set, never from client
// payload. Low-cost defensive hardening applied anyway, per S2's own instruction:
// confirm the real shape before interpolating, removing this class of second-order
// risk even though no real path to exploit it was found.

// Grail's own query_id format, confirmed live: a standard 36-character UUID (any
// version/variant — this only guards the interpolation, it isn't re-verifying Grail's
// own ID generation scheme).
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Filters a batch of query_id values down to only the real, UUID-shaped ones before
 * they are interpolated into an `in(query_id, {...})` DQL clause — never throws (these
 * values are Grail's own prior output, not user input; a malformed one here would be a
 * real upstream bug worth surfacing quietly rather than crashing an entire batch), but
 * a value that fails the shape check is dropped and never reaches the query text. */
export function filterRealQueryIds(queryIds: string[]): string[] {
  return queryIds.filter((id) => UUID_SHAPE.test(id));
}
