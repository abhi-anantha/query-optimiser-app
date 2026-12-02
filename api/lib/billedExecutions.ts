// The execution source of every census and finding: only executions that were BILLED.
//
// `dt.system.query_executions` lists every query that ran, billed or not (Dynatrace staff
// access, included-volume and free queries are not billed), and writes SEVERAL records per
// query_id (measured live, 14 days, on-demand executions: about 5 per query_id overall and
// 11 for dashboards). The billing events (`BILLING_USAGE_EVENT`, `*Query*`, one or more per
// query_id) are the truth for who ran what and what it cost. So every execution query starts
// from this source: the executions whose query_id has a billing event, joined per piece of
// the window. Counting is then done with `countDistinct(query_id)` (see BILLED_EXECUTION_COUNT_DQL),
// never `count()`, so "executions" are billed queries, the same unit as Query Explorer.
//
// Why pieces: a single lookup of the window's billed query ids fails above about 30 days
// (LOOKUP_COMMAND_TABLE_SIZE; measured live, 30 days works, 45 does not).
// Each piece of at most `PIECE_MS` is joined to its own billing events, and the pieces are
// appended into one stream, so the caller's own summarize still sees the whole window.
//
// Records that scanned nothing are dropped before the join: a billed query always scanned something (measured
// live over 7 days: 0 of 124,826 billed query ids had no on-demand scan), and about half of all records scan
// nothing, so this halves the join. `scanned_bytes > 0` (not on-demand) keeps included-volume scans.
//
// An execution is joined to billing events written from the piece's start up to
// BILLING_LAG_MS after its end (an event is written when its query finishes, shortly after
// the execution started). The only executions left out are those whose billing event had not
// been written yet when the window ends.

import { type TimeRange } from "./dql";
import { billedQueryCostDql, type TypeRates } from "./typeRates";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Longest piece of the window joined in one lookup (30 days works live; 7 leaves a wide margin). */
export const PIECE_MS = 7 * DAY_MS;
/** At most this many pieces: longer windows get longer pieces. */
export const MAX_PIECES = 16;
/** How long after a piece ends its executions' billing events are still read. */
export const BILLING_LAG_MS = HOUR_MS;

/** Billed executions are counted as distinct query ids (several execution records and
 * several billing events share one query_id). */
export const BILLED_EXECUTION_COUNT_DQL = "countDistinct(query_id)";

export interface Piece {
  fromMs: number;
  toMs: number;
}

/** The pieces of [fromMs, toMs): PIECE_MS each (longer for windows over MAX_PIECES pieces),
 * contiguous, the last clipped to toMs. An empty window has no piece. */
export function planPieces(fromMs: number, toMs: number): Piece[] {
  const span = toMs - fromMs;
  if (!(span > 0)) return [];
  const size = Math.max(PIECE_MS, Math.ceil(span / MAX_PIECES));
  const pieces: Piece[] = [];
  for (let start = fromMs; start < toMs; start += size) pieces.push({ fromMs: start, toMs: Math.min(toMs, start + size) });
  return pieces;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function pieceDql(piece: Piece, prefilter: string, cost: string): string {
  const executionsFrom = iso(piece.fromMs);
  const executionsTo = iso(piece.toMs);
  const billingTo = iso(piece.toMs + BILLING_LAG_MS);
  const filters = prefilter ? `\n| filter ${prefilter}` : "";
  return `fetch dt.system.query_executions, from: toTimestamp("${executionsFrom}"), to: toTimestamp("${executionsTo}")
| filter status == "SUCCEEDED" and scanned_bytes > 0${filters}
| lookup [
    fetch dt.system.events, from: toTimestamp("${executionsFrom}"), to: toTimestamp("${billingTo}")
    | filter event.kind == "BILLING_USAGE_EVENT"
    | filter matchesValue(event.type, "*Query*")
    | dedup event.id
    | summarize billedBytes = sum(toDouble(billed_bytes))${cost}, by: {query_id}
  ], sourceField: query_id, lookupField: query_id, prefix: "billed."
| filter isNotNull(billed.billedBytes)`;
}

/** The DQL that starts every census / finding query: successful executions of the window
 * that were billed (`prefilter` is an optional early filter applied before the join, to keep
 * it small). Callers continue the pipeline with `\n| …`. `range` must already be validated
 * (resolveTimeRange). */
export function billedExecutionsDql(range: TimeRange, prefilter = "", rates?: TypeRates): string {
  // With the rates, every execution record also carries `billed.billedCostUsd`: the query's billed cost, priced per
  // billing event at its data type's Query rate (the same pricing as Query Explorer and the Query card). It is the
  // whole query's cost, repeated on each of its records, so a caller must take it once per query id.
  const cost = rates ? `, billedCostUsd = sum(${billedQueryCostDql(rates)})` : "";
  const pieces = planPieces(Date.parse(range.from), Date.parse(range.to));
  if (pieces.length === 0) throw new Error("Empty timeframe.");
  const [first, ...rest] = pieces;
  return pieces.length === 1
    ? pieceDql(first, prefilter, cost)
    : `${pieceDql(first, prefilter, cost)}${rest.map((piece) => `\n| append [\n${pieceDql(piece, prefilter, cost)}\n]`).join("")}`;
}
