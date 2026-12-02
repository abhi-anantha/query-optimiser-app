// Adaptive slicing of a time window, shared by every function that reads a long window.
//
// Grail drops a query that is still running at about 20 s ("state RUNNING, no request token"),
// and the platform kills a function at 120 s. A window that is too long for one query on a busy
// tenant used to fail whole. Here a slice that fails that way is cut in two and each half is run
// again (in parallel), down to a floor, so the same request finishes in smaller exact pieces
// instead of failing. Whoever calls this must read a slice's result as additive: the caller merges
// the slices (sums, group unions), which is how the long-window pieces in billedPieces.ts and the
// per-day chunks in queriesBilled.ts already work.
//
// Pure and dependency-free on purpose: the unit tests run it directly.

export interface SliceRange {
  from: string;
  to: string;
}

const MINUTE_MS = 60_000;

/** Grail dropped the query at its ~20 s ceiling, or the poll loop gave up: the same query on a
 * shorter window can finish, so these (and only these) are worth cutting a slice for. */
const CEILING_FAILURE = /no request token|timed out/i;

export function isCeilingFailure(err: unknown): boolean {
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === "string" && CEILING_FAILURE.test(message);
}

/** The two halves of a range, cut on an `alignMs` mark (never past either end), or null when a half
 * would be shorter than `minMs`. */
export function splitRange(range: SliceRange, minMs: number, alignMs: number = 30 * MINUTE_MS): [SliceRange, SliceRange] | null {
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  if (!(toMs > fromMs)) return null;
  const middle = Math.ceil((fromMs + (toMs - fromMs) / 2) / alignMs) * alignMs;
  if (!(middle > fromMs) || !(middle < toMs)) return null;
  if (middle - fromMs < minMs || toMs - middle < minMs) return null;
  const middleIso = new Date(middle).toISOString();
  return [
    { from: range.from, to: middleIso },
    { from: middleIso, to: range.to },
  ];
}

export interface AdaptiveOptions {
  /** No half is made shorter than this. */
  minMs: number;
  /** Boundary alignment of a cut (default 30 minutes). */
  alignMs?: number;
  /** Which failures cut the slice (default: the Grail ceiling). */
  shouldSplit?: (err: unknown) => boolean;
  /** Called for every cut, for diagnostics. */
  onSplit?: (range: SliceRange) => void;
}

/** Runs `task(range)`; a ceiling failure cuts the range in two and runs both halves (each may cut
 * again). Returns the results of the slices that finished, oldest first. Any other failure, or a
 * ceiling failure at the floor, is thrown: a slice is never silently dropped. */
export async function runAdaptive<T>(range: SliceRange, task: (range: SliceRange) => Promise<T>, options: AdaptiveOptions): Promise<T[]> {
  const shouldSplit = options.shouldSplit ?? isCeilingFailure;
  try {
    return [await task(range)];
  } catch (err) {
    if (!shouldSplit(err)) throw err;
    const halves = splitRange(range, options.minMs, options.alignMs);
    if (!halves) throw err;
    options.onSplit?.(range);
    const [first, second] = await Promise.all(halves.map((half) => runAdaptive(half, task, options)));
    return [...first, ...second];
  }
}
