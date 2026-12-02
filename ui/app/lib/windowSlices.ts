// Cutting a time window into slices for the browser to load one at a time (pure; no I/O).
//
// Slices are aligned to UTC days so that a slice that has closed ends on the same boundary on every
// visit, which is what lets a closed slice be kept and reused (sliceStore.ts). The newest slice ends
// at the window's end and is never kept: billing events for it can still arrive.

export interface Slice {
  from: string;
  to: string;
}

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** A slice that ended at least this long ago will not change: a billing event is written when its query
 * finishes, and the longest gap measured is a few minutes; the margin is generous. */
export const SETTLE_MS = 2 * HOUR_MS;

/** Contiguous slices of [from, to), oldest first, each at most `sliceMs` long, cut on `sliceMs` marks counted
 * from the UTC epoch (so a day-sized slice is a UTC day). The first and last may be shorter. */
export function planSlices(from: string, to: string, sliceMs: number): Slice[] {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!(toMs > fromMs)) return [];
  const slices: Slice[] = [];
  let start = fromMs;
  while (start < toMs) {
    const mark = (Math.floor(start / sliceMs) + 1) * sliceMs;
    const end = Math.min(mark, toMs);
    slices.push({ from: start === fromMs ? from : new Date(start).toISOString(), to: end === toMs ? to : new Date(end).toISOString() });
    start = end;
  }
  return slices;
}

/** The two halves of a slice, or null when a half would be shorter than `minMs`. */
export function halveSlice(slice: Slice, minMs: number): [Slice, Slice] | null {
  const fromMs = Date.parse(slice.from);
  const toMs = Date.parse(slice.to);
  const middle = fromMs + Math.floor((toMs - fromMs) / 2 / 60_000) * 60_000;
  if (!(middle > fromMs) || !(middle < toMs) || middle - fromMs < minMs || toMs - middle < minMs) return null;
  const middleIso = new Date(middle).toISOString();
  return [
    { from: slice.from, to: middleIso },
    { from: middleIso, to: slice.to },
  ];
}

/** True when the slice ended long enough ago to be kept (see SETTLE_MS). */
export function isSettled(slice: Slice, nowMs: number): boolean {
  return Date.parse(slice.to) <= nowMs - SETTLE_MS;
}

/** One step of the ladder: a complete window shorter than the one that failed. `selector` is what the timeframe control
 * shows for it, so the control always says which window the page is showing. */
export interface LadderRung {
  label: string;
  from: string;
  to: string;
  selector: { from: string; to: string };
}

/** The windows tried, in order, when the requested one cannot be finished: the last 7 days, today (since local
 * midnight), then the last 2 hours. Each is a complete, exact view of its own window. A rung that is not shorter than
 * the current window is skipped (so today is skipped in the two hours after midnight, and for a window already
 * shorter). Null when nothing shorter is left. */
export function nextLadderRung(currentSpanMs: number, now: Date = new Date()): LadderRung | null {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const todayIso = midnight.toISOString();
  const candidates: Array<{ spanMs: number; rung: LadderRung }> = [
    { spanMs: 7 * DAY_MS, rung: { label: "the last 7 days", from: new Date(nowMs - 7 * DAY_MS).toISOString(), to: nowIso, selector: { from: "now-7d", to: "now" } } },
    { spanMs: nowMs - midnight.getTime(), rung: { label: "today", from: todayIso, to: nowIso, selector: { from: todayIso, to: nowIso } } },
    { spanMs: 2 * HOUR_MS, rung: { label: "the last 2 hours", from: new Date(nowMs - 2 * HOUR_MS).toISOString(), to: nowIso, selector: { from: "now-2h", to: "now" } } },
  ];
  for (const { spanMs, rung } of candidates) if (spanMs < currentSpanMs && spanMs >= 2 * HOUR_MS - 1) return rung;
  return null;
}

/** "14 days", "7 days", "2 hours": a span in words, for the notice that says which window is shown. */
export function spanLabel(spanMs: number): string {
  const days = Math.round(spanMs / DAY_MS);
  if (spanMs >= DAY_MS) return `${days} ${days === 1 ? "day" : "days"}`;
  const hours = Math.max(1, Math.round(spanMs / HOUR_MS));
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}
