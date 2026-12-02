// Which summary windows are loading, and which one is on screen (pure; no React, no I/O).
//
// The page loads at most two windows at once ("lanes"), each a full, exact call for its own window (the summary's
// thresholds are window-wide, so windows are never added together). The longest window that finished is shown (or,
// when the shorter one has been on screen for a while, offered with a button: swapDecision), a shorter one never
// replaces it, and when every lane of the plan ends unfinished the next shorter rungs are tried,
// then one automatic retry of the shortest, then the page says it failed. useSummaryLanes.ts runs the calls; this
// module only decides.
//
// A dropped connection (`network`) says nothing about the window's size: it records no observation and never steps
// down to shorter windows. With nothing shown it gets one quiet retry of the longest window it hit (after
// NETWORK_RETRY_DELAY_MS), then the page says it failed; with a window shown, a longer one lost that way is not retried
// by itself (phase "unreachable"). `stop` keeps the shown window; `load` asks for the requested one again (after stop,
// tooLarge or unreachable). `switch` lets the user, with nothing on screen, drop what is loading for a shorter window
// (switchChoices); a failure then steps down below the chosen window. `failed` lists every window that did not finish.

import { lanesBelow, type LanePlan, type PaceObservation, type WindowRung } from "./windowPlan";

/** The one automatic retry of the shortest rung starts this long after everything else failed. */
export const AUTO_RETRY_DELAY_MS = 5_000;
/** The one quiet retry after a dropped connection (nothing shown) starts this long after it. */
export const NETWORK_RETRY_DELAY_MS = 3_000;
/** How long `justUpgraded` stays true after a longer window replaced the shown one. */
export const UPGRADE_NOTICE_MS = 6_000;
/** A shorter window on screen for longer than this is being read: a longer one is offered, not swapped in. */
export const SWAP_ASK_AFTER_MS = 20_000;

/** Whether a finished longer window replaces the shorter one on screen by itself ("swap") or is offered with a button
 * ("ask"). `shownSinceMs`: when the shorter window went on screen; `readyAtMs`: when the swap would be applied (the
 * longer window finished, or a hold on the swap cleared). Used by Prioritise (here) and the Query Explorer. */
export function swapDecision({ shownSinceMs, readyAtMs }: { shownSinceMs: number; readyAtMs: number }): "swap" | "ask" {
  return readyAtMs - shownSinceMs <= SWAP_ASK_AFTER_MS ? "swap" : "ask";
}

/** ready: a finished longer window is offered (shown on a click) while the shorter one stays on screen.
 * stopped: the user chose to keep the shorter window for good; a longer one that still finishes is held back, neither swapped in nor offered (`load` shows it).
 * unreachable: like tooLarge, but the longer window was lost to a dropped connection, not to its size. */
export type LanePhase = "loading" | "extending" | "ready" | "stopped" | "settled" | "unreachable" | "tooLarge" | "failed";
export type LaneSlot = 0 | 1;
/** waiting: not started yet (delayed, or a second lane while only one may run); running: its call may be in flight;
 * ok / notFinished: ended; dropped: superseded before it ended (a refresh or a cascade replaced it). */
export type RunStatus = "waiting" | "running" | "ok" | "notFinished" | "dropped";

export interface LaneRun {
  token: string;
  slot: LaneSlot;
  rung: WindowRung;
  /** Position of `rung` in the state's rungs (0 = the requested window). */
  rungIndex: number;
  /** Earliest time it may start (epoch ms). */
  startAtMs: number;
  /** Must make a new request even when a result for this window is cached (refresh, automatic retry). */
  forced: boolean;
  status: RunStatus;
  /** An observation was already queued for this run. */
  recorded: boolean;
  /** Set when it ends: true when it ended unfinished because the connection dropped. */
  network?: boolean;
}

export interface ShownWindow<D> {
  rung: WindowRung;
  data: D;
}

export interface LaneFailure {
  rung: WindowRung;
  /** The call's own error, or one that says the backend came back incomplete. */
  error: Error;
  incomplete: boolean;
  /** The connection dropped (not a timeout or an incomplete answer). */
  network: boolean;
}

export interface LaneState<D> {
  /** The requested window this state belongs to; null before the first plan (or after a reset). */
  requestKey: string | null;
  rungs: WindowRung[];
  /** Every run for this request, oldest first. A slot's current run is the last one in it. */
  runs: LaneRun[];
  shown: ShownWindow<D> | null;
  /** When the shown window went on screen (epoch ms); fresher figures for the same window keep it. */
  shownSinceMs: number | null;
  /** A longer finished window held back while `hold` is on. */
  pending: ShownWindow<D> | null;
  /** A longer finished window offered with a button (swapDecision said "ask"); shown only on `accept`. */
  ready: ShownWindow<D> | null;
  hold: boolean;
  multiLane: boolean;
  /** The user chose to keep the shorter window on screen (the status line's "Keep …" button). */
  stopped: boolean;
  /** The automatic retry was already scheduled. */
  retried: boolean;
  /** The quiet retry after a dropped connection was already scheduled. */
  networkRetried: boolean;
  /** No rung and no retry are left. */
  exhausted: boolean;
  /** The windows whose run ended unfinished (for any reason) in this request, each once, in the order they ended. */
  failed: WindowRung[];
  /** Runs before this index are ignored by the dropped-connection rule (its retry, or a switch, starts afresh). */
  networkFrom: number;
  /** Runs before this index are ignored when the cascade looks for the shortest unfinished rung (a switch starts afresh). */
  cascadeFrom: number;
  /** Counts automatic upgrades (never reset, so a change always means a new upgrade). */
  upgrades: number;
  lastFailure: LaneFailure | null;
  /** Observations to record, each once (by `seq`). */
  outbox: Array<{ seq: number; observation: PaceObservation }>;
  /** Monotonic counter for tokens and outbox entries. */
  seq: number;
}

export type LaneEvent<D> =
  /** A plan for a (new) requested window: resets everything else. */
  | { type: "plan"; requestKey: string; rungs: WindowRung[]; plan: LanePlan; nowMs: number; multiLane: boolean; hold: boolean }
  /** A waiting run's delay has elapsed. */
  | { type: "due"; token: string; nowMs: number }
  /** A run ended. `seconds` is null when no request was seen running (a cached answer): nothing is recorded then. */
  | { type: "finished"; token: string; ok: true; data: D; seconds: number | null; nowMs: number }
  /** `network`: the connection dropped; nothing is recorded and no shorter window is tried for it. */
  | { type: "finished"; token: string; ok: false; incomplete: boolean; network?: boolean; error?: Error; seconds: number | null; nowMs: number }
  | { type: "inputs"; hold: boolean; multiLane: boolean; nowMs: number }
  /** Fresh figures for what is on screen (a rate-card change). With nothing shown it is a reset. */
  | { type: "refresh"; nowMs: number }
  /** The user asked for the offered longer window (the status line's button). */
  | { type: "accept"; nowMs: number }
  /** The user keeps the shown window: a longer one is no longer swapped in or offered (it keeps loading; `load` shows it). */
  | { type: "stop" }
  /** The user wants the longer window again (after "stop", or after it failed): resumes it, or starts it afresh. */
  | { type: "load"; nowMs: number }
  /** With nothing shown, the user picks a shorter window (switchChoices): what is loading is dropped, that one starts. */
  | { type: "switch"; rungId: string; nowMs: number }
  /** Forget everything; the next plan starts over (Retry). */
  | { type: "reset" };

const OUTBOX_KEEP = 12;

export function initialLaneState<D>(): LaneState<D> {
  return {
    requestKey: null,
    rungs: [],
    runs: [],
    shown: null,
    shownSinceMs: null,
    pending: null,
    ready: null,
    hold: false,
    multiLane: false,
    stopped: false,
    retried: false,
    networkRetried: false,
    exhausted: false,
    failed: [],
    networkFrom: 0,
    cascadeFrom: 0,
    upgrades: 0,
    lastFailure: null,
    outbox: [],
    seq: 0,
  };
}

/** Runs that are in flight or still to start. A waiting second-slot run counts only while two lanes may run. */
export function activeRuns<D>(state: LaneState<D>): LaneRun[] {
  return state.runs.filter((r) => r.status === "running" || (r.status === "waiting" && (r.slot === 0 || state.multiLane)));
}

/** The current run of each slot (the newest one), or null. */
export function slotRuns<D>(state: LaneState<D>): [LaneRun | null, LaneRun | null] {
  let s0: LaneRun | null = null;
  let s1: LaneRun | null = null;
  for (const r of state.runs) {
    if (r.slot === 0) s0 = r;
    else s1 = r;
  }
  return [s0, s1];
}

/** The windows whose calls are running now. */
export function lanesInFlight<D>(state: LaneState<D>): WindowRung[] {
  return state.runs.filter((r) => r.status === "running").map((r) => r.rung);
}

export function lanePhase<D>(state: LaneState<D>): LanePhase {
  const { shown, pending } = state;
  if (!shown) return state.exhausted && activeRuns(state).length === 0 ? "failed" : "loading";
  if (state.rungs.length > 0 && shown.rung.spanMs >= state.rungs[0].spanMs) return "settled";
  // Keeping the shorter window is final: a longer one that finished meanwhile is held back, never offered as ready.
  if (state.stopped) return "stopped";
  if (state.ready && state.ready.rung.spanMs > shown.rung.spanMs) return "ready";
  if (pending && pending.rung.spanMs > shown.rung.spanMs) return "extending";
  if (activeRuns(state).some((r) => r.rung.spanMs > shown.rung.spanMs)) return "extending";
  const failure = state.lastFailure;
  if (failure?.network && failure.rung.spanMs > shown.rung.spanMs) return "unreachable";
  return "tooLarge";
}

/** With nothing shown: the windows of the automatic retries that are still waiting to start (the next try is a few
 * seconds away, so nothing is running); [] otherwise. */
export function retryingWindows<D>(state: LaneState<D>): WindowRung[] {
  if (state.shown) return [];
  return state.runs.filter((r) => r.status === "waiting" && r.slot === 0 && r.forced).map((r) => r.rung);
}

/** The windows that did not finish in this request (timed out, incomplete, or lost to a dropped connection), each once,
 * in the order they ended. */
export function failedWindows<D>(state: LaneState<D>): WindowRung[] {
  return state.failed;
}

/** With nothing shown and something loading: up to two windows shorter than the shortest one loading, nearest first
 * (what `switch` may pick); [] otherwise. */
export function switchChoices<D>(state: LaneState<D>): WindowRung[] {
  if (state.shown) return [];
  const active = activeRuns(state);
  if (active.length === 0) return [];
  const shortest = Math.min(...active.map((r) => r.rung.spanMs));
  return state.rungs.filter((r) => r.spanMs < shortest).slice(0, 2);
}

/** The window phase "extending" is waiting for: the longest of a held finished window and the runs still to end that are
 * longer than the shown one; null when nothing longer is coming (or nothing is shown). */
export function extendingTarget<D>(state: LaneState<D>): WindowRung | null {
  const { shown, pending } = state;
  if (!shown) return null;
  let best: WindowRung | null = pending && pending.rung.spanMs > shown.rung.spanMs ? pending.rung : null;
  for (const run of activeRuns(state)) {
    if (run.rung.spanMs > (best ?? shown.rung).spanMs) best = run.rung;
  }
  return best;
}

function newRun<D>(
  state: LaneState<D>,
  slot: LaneSlot,
  rung: WindowRung,
  startAtMs: number,
  nowMs: number,
  forced: boolean
): LaneRun {
  state.seq += 1;
  const mayRun = slot === 0 || state.multiLane;
  return {
    token: `run-${state.seq}`,
    slot,
    rung,
    rungIndex: Math.max(0, state.rungs.findIndex((r) => r.id === rung.id)),
    startAtMs,
    forced,
    status: startAtMs <= nowMs && mayRun ? "running" : "waiting",
    recorded: false,
  };
}

/** A longer window whose swap is due now: swapped in when the shown one went on screen recently (swapDecision),
 * otherwise offered. Once an offer stands, a still longer (or fresher) window replaces the offer, never the shown one. */
function swapOrOffer<D>(state: LaneState<D>, candidate: ShownWindow<D>, nowMs: number): void {
  const ask = state.stopped || !!state.ready || swapDecision({ shownSinceMs: state.shownSinceMs ?? nowMs, readyAtMs: nowMs }) === "ask";
  if (ask) {
    state.ready = candidate;
  } else {
    state.shown = candidate;
    state.shownSinceMs = nowMs;
    state.upgrades += 1;
  }
  if (state.pending && state.pending.rung.spanMs <= candidate.rung.spanMs) state.pending = null;
}

/** A finished-ok window: shown at once when nothing is, replaces the same window's data, and replaces (or is offered
 * instead of) a shorter shown window unless held. A shorter window never replaces a longer one, nor a longer offer. */
function accept<D>(state: LaneState<D>, candidate: ShownWindow<D>, nowMs: number): void {
  const { shown } = state;
  if (!shown) {
    state.shown = candidate;
    state.shownSinceMs = nowMs;
    return;
  }
  const span = candidate.rung.spanMs;
  if (span === shown.rung.spanMs) {
    // The same window with fresher figures is not a swap.
    state.shown = candidate;
    return;
  }
  if (span < shown.rung.spanMs) return;
  if (state.ready && span < state.ready.rung.spanMs) return;
  if (state.hold) {
    if (!state.pending || span >= state.pending.rung.spanMs) state.pending = candidate;
    return;
  }
  swapOrOffer(state, candidate, nowMs);
}

/** When the hold clears, the held window's swap is due now. */
function applyPending<D>(state: LaneState<D>, nowMs: number): void {
  const { pending, shown } = state;
  if (state.hold || !pending) return;
  state.pending = null;
  if (!shown) {
    state.shown = pending;
    state.shownSinceMs = nowMs;
    return;
  }
  if (pending.rung.spanMs <= shown.rung.spanMs) return;
  if (state.ready && pending.rung.spanMs < state.ready.rung.spanMs) return;
  swapOrOffer(state, pending, nowMs);
}

/** With nothing shown and nothing left running: the next shorter rungs, then one automatic retry, then failed.
 * A dropped connection among the runs since the last fresh start (a network retry or a switch) never steps down: one
 * quiet retry of the longest window it hit, then failed. */
function cascade<D>(state: LaneState<D>, nowMs: number): void {
  if (state.shown || state.pending || state.exhausted) return;
  if (activeRuns(state).length > 0) return;
  const lost = state.runs.slice(state.networkFrom).filter((r) => r.status === "notFinished" && r.network);
  // A network failure says nothing about size, so it is not a rung that was tried.
  const tried = state.runs.slice(state.cascadeFrom).filter((r) => r.status === "notFinished" && !r.network);
  if (lost.length === 0 && tried.length === 0) return;
  // Dormant runs (a second lane that never got to start) are superseded by whatever comes next.
  state.runs = state.runs.map((r) => (r.status === "waiting" ? { ...r, status: "dropped" } : r));
  if (lost.length > 0) {
    if (state.networkRetried) {
      state.exhausted = true;
      return;
    }
    state.networkRetried = true;
    const longest = lost.reduce((a, b) => (b.rung.spanMs > a.rung.spanMs ? b : a)).rung;
    state.networkFrom = state.runs.length;
    state.runs.push(newRun(state, 0, longest, nowMs + NETWORK_RETRY_DELAY_MS, nowMs, true));
    return;
  }
  const deepest = Math.max(...tried.map((r) => r.rungIndex));
  const below = lanesBelow(state.rungs, deepest, [], nowMs);
  if (below) {
    const lanes = state.multiLane ? below.lanes : below.lanes.slice(0, 1);
    lanes.forEach((rung, i) => state.runs.push(newRun(state, i === 0 ? 0 : 1, rung, nowMs, nowMs, false)));
    return;
  }
  if (!state.retried) {
    state.retried = true;
    const shortest = state.rungs[state.rungs.length - 1];
    state.runs.push(newRun(state, 0, shortest, nowMs + AUTO_RETRY_DELAY_MS, nowMs, true));
    return;
  }
  state.exhausted = true;
}

export function laneReducer<D>(state: LaneState<D>, event: LaneEvent<D>): LaneState<D> {
  switch (event.type) {
    case "plan": {
      const next: LaneState<D> = {
        ...initialLaneState<D>(),
        requestKey: event.requestKey,
        rungs: event.rungs,
        hold: event.hold,
        multiLane: event.multiLane,
        upgrades: state.upgrades,
        seq: state.seq,
        outbox: state.outbox,
      };
      const runs: LaneRun[] = [];
      event.plan.lanes.forEach((rung, i) => {
        if (i > 1) return;
        runs.push(newRun(next, i === 0 ? 0 : 1, rung, event.nowMs + (event.plan.delaysMs[i] ?? 0), event.nowMs, false));
      });
      next.runs = runs;
      return next;
    }
    case "due": {
      const run = state.runs.find((r) => r.token === event.token);
      if (!run || run.status !== "waiting" || event.nowMs < run.startAtMs) return state;
      if (run.slot === 1 && !state.multiLane) return state;
      return { ...state, runs: state.runs.map((r) => (r === run ? { ...r, status: "running" } : r)) };
    }
    case "inputs": {
      if (state.hold === event.hold && state.multiLane === event.multiLane) return state;
      const next: LaneState<D> = { ...state, hold: event.hold, multiLane: event.multiLane };
      if (event.multiLane) {
        next.runs = state.runs.map((r) => (r.status === "waiting" && r.startAtMs <= event.nowMs ? { ...r, status: "running" } : r));
      }
      applyPending(next, event.nowMs);
      // A dormant second lane no longer blocks the cascade once only one lane may run.
      cascade(next, event.nowMs);
      return next;
    }
    case "finished": {
      const run = state.runs.find((r) => r.token === event.token);
      if (!run || run.status === "waiting" || run.status === "dropped") return state;
      const next: LaneState<D> = { ...state, runs: [...state.runs], outbox: state.outbox };
      const network = !event.ok && !!event.network;
      const updated: LaneRun = { ...run, status: event.ok ? "ok" : "notFinished", network };
      // A dropped connection says nothing about how long the window takes: nothing is recorded for it.
      if (!run.recorded && event.seconds !== null && !network) {
        next.seq += 1;
        updated.recorded = true;
        const observation: PaceObservation = { spanMs: run.rung.spanMs, seconds: event.seconds, finished: event.ok, at: event.nowMs };
        next.outbox = [...state.outbox, { seq: next.seq, observation }].slice(-OUTBOX_KEEP);
      }
      next.runs[state.runs.indexOf(run)] = updated;
      if (event.ok) {
        accept(next, { rung: run.rung, data: event.data }, event.nowMs);
      } else {
        next.lastFailure = {
          rung: run.rung,
          incomplete: event.incomplete,
          network,
          error:
            event.error ??
            new Error("The backend timed out before the summary was complete (incomplete), so it was not shown."),
        };
        if (!state.failed.some((r) => r.id === run.rung.id)) next.failed = [...state.failed, run.rung];
        cascade(next, event.nowMs);
      }
      return next;
    }
    case "refresh": {
      if (!state.shown) return laneReducer(state, { type: "reset" });
      const shown = state.shown;
      // An offered window stays offered (with its old figures until the fresh ones replace them).
      const longer = state.ready
        ? state.ready.rung
        : state.pending && state.pending.rung.spanMs > shown.rung.spanMs
          ? state.pending.rung
          : activeRuns(state)
              .filter((r) => r.rung.spanMs > shown.rung.spanMs)
              .sort((a, b) => b.rung.spanMs - a.rung.spanMs)[0]?.rung;
      const next: LaneState<D> = {
        ...state,
        pending: null,
        runs: state.runs.map((r) => (r.status === "running" || r.status === "waiting" ? { ...r, status: "dropped" } : r)),
      };
      next.runs.push(newRun(next, 0, shown.rung, event.nowMs, event.nowMs, true));
      // The longer window is refreshed too, so its figures are fresh when it replaces the shown one.
      if (longer) next.runs.push({ ...newRun(next, 1, longer, event.nowMs, event.nowMs, true), status: "running" });
      return next;
    }
    case "accept": {
      const { ready, shown } = state;
      // While the user keeps the shorter window, only `load` brings the held longer one in.
      if (!ready || !shown || state.stopped || ready.rung.spanMs <= shown.rung.spanMs) return state;
      const next: LaneState<D> = { ...state, shown: ready, ready: null, shownSinceMs: event.nowMs, upgrades: state.upgrades + 1 };
      if (next.pending && next.pending.rung.spanMs <= ready.rung.spanMs) next.pending = null;
      return next;
    }
    case "stop":
      return state.shown && extendingTarget(state) ? { ...state, stopped: true } : state;
    case "load": {
      const { shown } = state;
      const phase = lanePhase(state);
      if (!shown || (!state.stopped && phase !== "tooLarge" && phase !== "unreachable")) return state;
      const next: LaneState<D> = { ...state, stopped: false, runs: [...state.runs] };
      // The longer window finished while the user kept the shorter one: loading it again shows it at once.
      if (state.ready && state.ready.rung.spanMs > shown.rung.spanMs) {
        next.shown = state.ready;
        next.ready = null;
        next.shownSinceMs = event.nowMs;
        next.upgrades = state.upgrades + 1;
        if (next.pending && next.pending.rung.spanMs <= state.ready.rung.spanMs) next.pending = null;
        return next;
      }
      const longer = state.rungs[0];
      // Nothing longer is coming (it failed, or ended): ask for the requested window again, as a fresh request.
      if (longer && longer.spanMs > shown.rung.spanMs && !state.ready && !state.pending && activeRuns(next).every((r) => r.rung.spanMs <= shown.rung.spanMs)) {
        next.runs.push(newRun(next, 0, longer, event.nowMs, event.nowMs, true));
      }
      return next;
    }
    case "switch": {
      const rung = state.rungs.find((r) => r.id === event.rungId);
      if (state.shown || !rung) return state;
      const next: LaneState<D> = {
        ...state,
        pending: null,
        exhausted: false,
        runs: state.runs.map((r) => (r.status === "running" || r.status === "waiting" ? { ...r, status: "dropped" } : r)),
      };
      // A fresh start: a failure of the chosen window steps down below it, whatever failed before.
      next.networkFrom = next.runs.length;
      next.cascadeFrom = next.runs.length;
      next.runs.push(newRun(next, 0, rung, event.nowMs, event.nowMs, false));
      return next;
    }
    case "reset":
      return { ...initialLaneState<D>(), hold: state.hold, multiLane: state.multiLane, upgrades: state.upgrades, seq: state.seq, outbox: state.outbox };
  }
}
