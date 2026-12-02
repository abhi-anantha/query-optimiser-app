// Long windows for the billed-execution queries (api/lib/billedExecutions.ts).
//
// One DQL query that joins every execution record of a long window to its billing event does not
// finish: measured live, a single query holds for about 45 days, fails at about 20 s ("state RUNNING,
// no request token") from 60 days, and hits TOO_MANY_EXPRESSIONS_IN_QUERY at 90. Without the join
// the same queries take about 2.4 s at 90 days, and a user-level filter instead of the join is not
// faithful (26% more executions at 14 days). So a window is cut into pieces of at most PIECE_MS;
// each piece is its own query (its own join, which is fast), the pieces run in parallel under one
// shared concurrency limit (the platform allows a limited number of parallel requests per user), and
// each caller merges the groups and applies its thresholds, sort and limit in code.
//
// A window of at most SINGLE_QUERY_MAX_MS is one piece: the caller's DQL runs as one query, exactly as before.
// Piece boundaries fall on 30-minute marks so no 30-minute window straddles two pieces.

import { isResultTruncated, runDqlWithRetry, type TimeRange } from "./dql";
import { createConcurrencyLimiter } from "./concurrency";
import { runAdaptive } from "./adaptiveSlices";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A window up to this long is one query (the join finishes in about 2 to 7 s). */
export const SINGLE_QUERY_MAX_MS = 14 * DAY_MS;
/** The longest piece of a longer window. Measured live: a 14-day piece of older data takes 10 to 14 s alone and
 * passed the 20 s ceiling once several ran at once (90 days failed); a 7-day piece takes about half. */
export const PIECE_MS = 7 * DAY_MS;
/** Piece queries in flight at once, across every check of one request. */
export const PIECE_CONCURRENCY = 12;
const limitPiece = createConcurrencyLimiter(PIECE_CONCURRENCY);

/** The pieces of a window, oldest first, contiguous: one piece up to SINGLE_QUERY_MAX_MS, else pieces of at most
 * PIECE_MS (boundaries on 30-minute marks). */
export function planBilledPieces(range: TimeRange): TimeRange[] {
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  if (!(toMs > fromMs)) return [range];
  if (toMs - fromMs <= SINGLE_QUERY_MAX_MS) return [range];
  const pieces: TimeRange[] = [];
  let start = fromMs;
  while (start < toMs) {
    const rawEnd = start + PIECE_MS;
    // Round the boundary up to the next 30-minute mark, never past the end of the window.
    const aligned = Math.ceil(rawEnd / (30 * MINUTE_MS)) * 30 * MINUTE_MS;
    const end = rawEnd >= toMs ? toMs : Math.min(aligned, toMs);
    pieces.push({ from: start === fromMs ? range.from : new Date(start).toISOString(), to: end === toMs ? range.to : new Date(end).toISOString() });
    start = end;
  }
  return pieces;
}

/** A piece that hits Grail's ~20 s ceiling is cut in two and each half is run (api/lib/adaptiveSlices.ts), down to
 * this length. Cost and GiB add up exactly across pieces. A count of distinct query ids can differ slightly (measured
 * live at 14 days with 3-day pieces: +0.09% executions, one more finding on one document) because an execution that
 * straddles a cut is seen by both halves, so a window is cut only when the uncut query failed, never by default. */
export const MIN_PIECE_MS = 6 * 60 * MINUTE_MS;

function runPiece(query: (range: TimeRange) => string, range: TimeRange, options?: { maxResultRecords?: number }): Promise<Awaited<ReturnType<typeof runDqlWithRetry>>[]> {
  return runAdaptive(range, (slice) => runDqlWithRetry(query(slice), slice, { ...options, ceilingRetry: false }), { minMs: MIN_PIECE_MS });
}

export interface PieceResult {
  /** The records of each piece, oldest piece first. */
  pieces: Record<string, unknown>[][];
  /** True when Grail cut any piece's result short. */
  truncated: boolean;
}

/** Runs `build(pieceRange)` for every piece of the window (in parallel, bounded) and returns the
 * records per piece. `final` tells the builder whether the window is a single piece: then the query
 * may end with the caller's thresholds, sort and limit (as before this change); with several pieces
 * it must stop at the groups, because those do not add up across pieces. The caller's own tail in code
 * is the same logic, so it is harmless on an already-reduced single piece. */
export async function runBilledPieces(
  range: TimeRange,
  build: (pieceRange: TimeRange, single: boolean) => string,
  options?: { maxResultRecords?: number }
): Promise<PieceResult> {
  const ranges = planBilledPieces(range);
  const single = ranges.length === 1;
  // A cut piece holds a window of its own, so the builder is called per slice; only an uncut single piece may carry the
  // caller's thresholds and limit (halves of it do not add up under them).
  const results = (await Promise.all(ranges.map((pieceRange) => limitPiece(() => runPiece((slice) => build(slice, single && slice.from === pieceRange.from && slice.to === pieceRange.to), pieceRange, options))))).flat();
  return {
    pieces: results.map((result) => result.records as Record<string, unknown>[]),
    truncated: results.some((result) => isResultTruncated(result)),
  };
}

/** Merges `items` into one entry per key. `items` is read oldest piece first; a caller that wants the
 * newest sample (takeFirst after a descending sort) reads the pieces newest first. */
export function mergeByKey<I, M>(items: Iterable<I>, keyOf: (item: I) => string, create: (item: I) => M, add: (merged: M, item: I) => void): Map<string, M> {
  const merged = new Map<string, M>();
  for (const item of items) {
    const key = keyOf(item);
    let entry = merged.get(key);
    if (!entry) {
      entry = create(item);
      merged.set(key, entry);
    }
    add(entry, item);
  }
  return merged;
}

/** Appends the values of `from` that `into` does not hold yet. */
export function unionInto(into: string[], from: readonly string[]): void {
  if (from.length === 0) return;
  const seen = new Set(into);
  for (const value of from) {
    if (!seen.has(value)) {
      seen.add(value);
      into.push(value);
    }
  }
}
