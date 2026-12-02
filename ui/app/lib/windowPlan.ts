// Choosing which time windows to start loading, from how long earlier loads took (pure, apart from the optional
// browser store). The user never has to know past durations or click a shorter window: the plan starts the longest
// window that is expected to finish in time, and a shorter one beside it when that one looks slow.

import { HOUR_MS, LadderRung, nextLadderRung, spanLabel } from "./windowSlices";

/** A window that can be loaded: the requested one, or a fixed rung of the ladder. */
export interface WindowRung extends LadderRung {
  /** "requested" | "7d" | "today" | "2h" */
  id: string;
  spanMs: number;
}

/** A load that is expected to finish within this many seconds is started. */
export const FIT_SECONDS = 90;
/** A load expected to take longer than this gets a shorter window started beside it. */
export const SLOW_SECONDS = 40;
/** The backend gives up at this point; an unfinished load counts as at least this long. */
export const DEADLINE_SECONDS = 108;
/** Observations older than this are ignored. */
export const HISTORY_TTL_MS = 24 * 3600 * 1000;
/** With no usable history, the second lane starts this long after the first. */
export const SECOND_LANE_DELAY_MS = 10_000;

const KEEP_OBSERVATIONS = 6;
const STORAGE_PREFIX = "queryOptimiser.pace.";

const RUNG_IDS: Record<string, string> = { "the last 7 days": "7d", today: "today", "the last 2 hours": "2h" };

/** The requested window first, then every shorter fixed rung, longest first. */
export function rungsFor(requested: { from: string; to: string; selector: { from: string; to: string } }, now: Date = new Date()): WindowRung[] {
  const spanMs = Date.parse(requested.to) - Date.parse(requested.from);
  const rungs: WindowRung[] = [
    { id: "requested", label: `the last ${spanLabel(spanMs)}`, from: requested.from, to: requested.to, selector: { ...requested.selector }, spanMs },
  ];
  let current = spanMs;
  for (let rung = nextLadderRung(current, now); rung; rung = nextLadderRung(current, now)) {
    const rungSpan = Date.parse(rung.to) - Date.parse(rung.from);
    if (!(rungSpan < current)) break; // guard: the ladder must always get shorter
    rungs.push({ ...rung, id: RUNG_IDS[rung.label] ?? rung.label, spanMs: rungSpan });
    current = rungSpan;
  }
  return rungs;
}

/** One finished (or abandoned) load: how long a window of `spanMs` took, and when (`at`, epoch ms). */
export interface PaceObservation {
  spanMs: number;
  seconds: number;
  finished: boolean;
  at: number;
}

export interface PaceStore {
  read(scope: string): PaceObservation[];
  write(scope: string, observations: PaceObservation[]): void;
}

export function createMemoryPaceStore(): PaceStore {
  const data = new Map<string, PaceObservation[]>();
  return {
    read: (scope) => (data.get(scope) ?? []).map((o) => ({ ...o })),
    write: (scope, observations) => {
      data.set(
        scope,
        observations.map((o) => ({ ...o }))
      );
    },
  };
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isObservation(value: unknown): value is PaceObservation {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.spanMs === "number" &&
    Number.isFinite(o.spanMs) &&
    typeof o.seconds === "number" &&
    Number.isFinite(o.seconds) &&
    typeof o.finished === "boolean" &&
    typeof o.at === "number" &&
    Number.isFinite(o.at)
  );
}

function defaultStorage(): StorageLike | undefined {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage;
  } catch {
    return undefined;
  }
}

/** Kept in localStorage under `queryOptimiser.pace.<scope>`. Every access is guarded: when storage is unavailable,
 * throws, or holds bad JSON, the store keeps working from memory. `storage` is for tests. */
export function createBrowserPaceStore(storage?: StorageLike): PaceStore {
  const memory = createMemoryPaceStore();
  const target = (): StorageLike | undefined => storage ?? defaultStorage();
  return {
    read(scope) {
      try {
        const store = target();
        if (!store) return memory.read(scope);
        const raw = store.getItem(STORAGE_PREFIX + scope);
        if (raw === null) return memory.read(scope);
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return memory.read(scope);
        return parsed.filter(isObservation).map((o) => ({ spanMs: o.spanMs, seconds: o.seconds, finished: o.finished, at: o.at }));
      } catch {
        return memory.read(scope);
      }
    },
    write(scope, observations) {
      memory.write(scope, observations);
      try {
        target()?.setItem(STORAGE_PREFIX + scope, JSON.stringify(observations));
      } catch {
        // memory already holds it
      }
    },
  };
}

/** Adds an observation, keeping the newest six. An unfinished load is stored as at least DEADLINE_SECONDS. */
export function recordObservation(store: PaceStore, scope: string, obs: PaceObservation): void {
  const stored: PaceObservation = { ...obs, seconds: obs.finished ? obs.seconds : Math.max(obs.seconds, DEADLINE_SECONDS) };
  const all = [...store.read(scope), stored].sort((a, b) => b.at - a.at).slice(0, KEEP_OBSERVATIONS);
  store.write(scope, all);
}

/** Fraction of the 14-day load time that a window of `spanMs` takes (measured anchors, linear between them). */
const CURVE: Array<[number, number]> = [
  [2, 0.105],
  [21, 0.21],
  [168, 0.49],
  [336, 1.0],
];

export function paceCurve(spanMs: number): number {
  const hours = spanMs / HOUR_MS;
  const [firstH, firstF] = CURVE[0];
  if (hours <= firstH) return Math.max(0.05, (firstF * hours) / firstH);
  const [lastH] = CURVE[CURVE.length - 1];
  if (hours >= lastH) return hours / lastH;
  for (let i = 1; i < CURVE.length; i++) {
    const [h1, f1] = CURVE[i];
    if (hours <= h1) {
      const [h0, f0] = CURVE[i - 1];
      return f0 + ((f1 - f0) * (hours - h0)) / (h1 - h0);
    }
  }
  return hours / lastH;
}

/** Expected seconds to load a window of `spanMs`, scaled from the newest observation of the last 24 hours; null when
 * there is none. */
export function predictSeconds(spanMs: number, history: PaceObservation[], nowMs: number): number | null {
  let newest: PaceObservation | undefined;
  for (const o of history) {
    if (!isObservation(o) || !(o.spanMs > 0) || nowMs - o.at > HISTORY_TTL_MS) continue;
    if (!newest || o.at > newest.at) newest = o;
  }
  if (!newest) return null;
  return (newest.seconds * paceCurve(spanMs)) / paceCurve(newest.spanMs);
}

/** The windows to start, and how long after the start each begins (0 = at once). */
export interface LanePlan {
  lanes: WindowRung[];
  delaysMs: number[];
}

export function pickLanes(rungs: WindowRung[], history: PaceObservation[], nowMs: number): LanePlan {
  if (rungs.length === 0) return { lanes: [], delaysMs: [] };
  if (predictSeconds(rungs[0].spanMs, history, nowMs) === null) {
    if (rungs.length === 1) return { lanes: [rungs[0]], delaysMs: [0] };
    return { lanes: [rungs[0], rungs[1]], delaysMs: [0, SECOND_LANE_DELAY_MS] };
  }
  const predictions = rungs.map((r) => predictSeconds(r.spanMs, history, nowMs) as number);
  const fits = predictions.findIndex((p) => p <= FIT_SECONDS);
  if (fits === -1) return { lanes: [rungs[rungs.length - 1]], delaysMs: [0] };
  if (fits + 1 >= rungs.length) return { lanes: [rungs[fits]], delaysMs: [0] };
  // Expected slow: the next shorter window starts with it. Otherwise it is a backup that starts only if the first one
  // is still running well past its prediction (1.5 times, between 10 s and 40 s), so a run slower than remembered
  // never leaves the page with one window and nothing to show.
  const backupAfterSeconds = predictions[fits] > SLOW_SECONDS ? 0 : Math.min(SLOW_SECONDS, Math.max(SECOND_LANE_DELAY_MS / 1000, predictions[fits] * 1.5));
  return { lanes: [rungs[fits], rungs[fits + 1]], delaysMs: [0, Math.round(backupAfterSeconds * 1000)] };
}

/** After the rung at `shortestFailedIndex` failed: up to two shorter rungs, both at once; null when none are left.
 * `history` and `nowMs` are accepted for a stable signature and are not used yet. */
export function lanesBelow(rungs: WindowRung[], shortestFailedIndex: number, history: PaceObservation[], nowMs: number): LanePlan | null {
  void history;
  void nowMs;
  const lanes = rungs.slice(shortestFailedIndex + 1, shortestFailedIndex + 3);
  if (lanes.length === 0) return null;
  return { lanes, delaysMs: lanes.map(() => 0) };
}
