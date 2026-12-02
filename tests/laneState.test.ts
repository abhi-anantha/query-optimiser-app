import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_RETRY_DELAY_MS,
  NETWORK_RETRY_DELAY_MS,
  SWAP_ASK_AFTER_MS,
  activeRuns,
  extendingTarget,
  failedWindows,
  initialLaneState,
  lanePhase,
  laneReducer,
  lanesInFlight,
  retryingWindows,
  slotRuns,
  swapDecision,
  switchChoices,
  type LaneEvent,
  type LaneState,
} from "../ui/app/lib/laneState";
import { SECOND_LANE_DELAY_MS, pickLanes, rungsFor, type PaceObservation } from "../ui/app/lib/windowPlan";
import { DAY_MS } from "../ui/app/lib/windowSlices";

// 21:00 local time, so "today" is exactly 21 hours long whatever the machine's time zone.
const NOW = new Date(2026, 10, 9, 21, 0, 0, 0);
const NOW_MS = NOW.getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const REQUESTED = { from: iso(NOW_MS - 14 * DAY_MS), to: iso(NOW_MS), selector: { from: "now-14d", to: "now" } };
const RUNGS = rungsFor(REQUESTED, NOW);
const obs = (spanMs: number, seconds: number): PaceObservation => ({ spanMs, seconds, finished: true, at: NOW_MS - 60_000 });

type D = { id: string };
type S = LaneState<D>;

function planned(history: PaceObservation[], opts: { multiLane?: boolean; hold?: boolean } = {}): S {
  return laneReducer<D>(initialLaneState<D>(), {
    type: "plan",
    requestKey: "k14",
    rungs: RUNGS,
    plan: pickLanes(RUNGS, history, NOW_MS),
    nowMs: NOW_MS,
    multiLane: opts.multiLane ?? true,
    hold: opts.hold ?? false,
  });
}

const tokenOf = (state: S, id: string) => {
  const run = [...state.runs].reverse().find((r) => r.rung.id === id);
  assert.ok(run, `no run for ${id}`);
  return run.token;
};
const ok = (state: S, id: string, seconds: number | null = 10, at = NOW_MS): S =>
  laneReducer(state, { type: "finished", token: tokenOf(state, id), ok: true, data: { id }, seconds, nowMs: at });
const fail = (state: S, id: string, incomplete = true, seconds: number | null = 108, at = NOW_MS): S =>
  laneReducer(state, { type: "finished", token: tokenOf(state, id), ok: false, incomplete, seconds, nowMs: at } as LaneEvent<D>);
/** The run ends because the connection dropped ("Failed to fetch"). */
const failNet = (state: S, id: string, seconds: number | null = 108, at = NOW_MS): S =>
  laneReducer(state, { type: "finished", token: tokenOf(state, id), ok: false, incomplete: false, network: true, error: new TypeError("Failed to fetch"), seconds, nowMs: at });
const due = (state: S, id: string, at: number): S => laneReducer(state, { type: "due", token: tokenOf(state, id), nowMs: at });
const running = (state: S) => lanesInFlight(state).map((r) => r.id);

test("plan with no history: the requested window at once, 7 days waiting 10 s, phase loading", () => {
  let s = planned([]);
  assert.deepEqual(running(s), ["requested"]);
  assert.equal(lanePhase(s), "loading");
  const [s0, s1] = slotRuns(s);
  assert.equal(s0?.rung.id, "requested");
  assert.equal(s1?.rung.id, "7d");
  assert.equal(s1?.status, "waiting");
  assert.equal(s1?.startAtMs, NOW_MS + SECOND_LANE_DELAY_MS);
  // a due event before its time does nothing
  assert.deepEqual(running(due(s, "7d", NOW_MS + 5_000)), ["requested"]);
  s = due(s, "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  assert.deepEqual(running(s), ["requested", "7d"]);
});

test("the shorter window shows first, the longer replaces it automatically, phase settles", () => {
  let s = due(planned([]), "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  s = ok(s, "7d", 18);
  assert.equal(s.shown?.rung.id, "7d");
  assert.equal(lanePhase(s), "extending");
  s = ok(s, "requested", 36);
  assert.equal(s.shown?.rung.id, "requested");
  assert.equal(s.upgrades, 1);
  assert.equal(lanePhase(s), "settled");
});

test("a shorter window never replaces a longer one", () => {
  let s = due(planned([]), "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  s = ok(s, "requested", 30);
  s = ok(s, "7d", 32);
  assert.equal(s.shown?.rung.id, "requested");
  assert.equal(s.upgrades, 0);
  assert.equal(lanePhase(s), "settled");
});

test("incomplete or failed results are never shown", () => {
  let s = due(planned([]), "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  s = fail(s, "requested", true);
  assert.equal(s.shown, null);
  assert.equal(lanePhase(s), "loading");
  assert.equal(s.lastFailure?.incomplete, true);
  assert.ok(s.lastFailure?.error instanceof Error);
  s = fail(s, "7d", false);
  assert.equal(s.shown, null);
});

test("the requested window not finishing while a shorter one shows is tooLarge", () => {
  let s = planned([obs(14 * DAY_MS, 60)]); // requested + 7d, both at once
  assert.deepEqual(running(s), ["requested", "7d"]);
  s = ok(s, "7d", 20);
  s = fail(s, "requested", true, 108);
  assert.equal(s.shown?.rung.id, "7d");
  assert.equal(lanePhase(s), "tooLarge");
  assert.equal(activeRuns(s).length, 0); // nothing more is started
});

test("a slow history plans 7 days and today at once; today shows, 7 days replaces it, 14 days never starts", () => {
  let s = planned([obs(14 * DAY_MS, 107)]);
  assert.deepEqual(running(s), ["7d", "today"]);
  s = ok(s, "today", 8);
  assert.equal(s.shown?.rung.id, "today");
  assert.equal(lanePhase(s), "extending");
  s = ok(s, "7d", 18);
  assert.equal(s.shown?.rung.id, "7d");
  // the requested window was never planned, so the 7 days is final: tooLarge
  assert.equal(lanePhase(s), "tooLarge");
  assert.ok(!s.runs.some((r) => r.rung.id === "requested"));
});

test("hold defers the swap to a longer window until it clears; nothing shown is shown at once", () => {
  let s = planned([obs(14 * DAY_MS, 107)], { hold: true });
  s = ok(s, "today", 8);
  assert.equal(s.shown?.rung.id, "today"); // first result shows even while held
  s = ok(s, "7d", 18);
  assert.equal(s.shown?.rung.id, "today");
  assert.equal(s.pending?.rung.id, "7d");
  assert.equal(lanePhase(s), "extending");
  s = laneReducer(s, { type: "inputs", hold: false, multiLane: true, nowMs: NOW_MS });
  assert.equal(s.shown?.rung.id, "7d");
  assert.equal(s.pending, null);
  assert.equal(s.upgrades, 1);
});

test("extendingTarget names the longer window coming: the one loading, or the one in but held", () => {
  // No history: 14 days loading, 7 days shown.
  let s = due(planned([]), "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  assert.equal(extendingTarget(s), null); // nothing shown yet
  s = ok(s, "7d", 18);
  assert.equal(extendingTarget(s)?.id, "requested");
  // 14 days finishes while a details panel holds the swap: nothing is running any more, the held window is coming.
  s = laneReducer(s, { type: "inputs", hold: true, multiLane: true, nowMs: NOW_MS });
  s = ok(s, "requested", 36);
  assert.equal(lanePhase(s), "extending");
  assert.deepEqual(running(s), []);
  assert.equal(extendingTarget(s)?.id, "requested");
  s = laneReducer(s, { type: "inputs", hold: false, multiLane: true, nowMs: NOW_MS });
  assert.equal(lanePhase(s), "settled");
  assert.equal(extendingTarget(s), null);
});

test("every observation is queued once per run, with its seconds and whether it finished", () => {
  let s = planned([obs(14 * DAY_MS, 107)]);
  s = ok(s, "today", 8, NOW_MS + 8_000);
  s = fail(s, "7d", true, 108, NOW_MS + 108_000);
  assert.deepEqual(
    s.outbox.map((o) => o.observation),
    [
      { spanMs: RUNGS[2].spanMs, seconds: 8, finished: true, at: NOW_MS + 8_000 },
      { spanMs: 7 * DAY_MS, seconds: 108, finished: false, at: NOW_MS + 108_000 },
    ]
  );
  // a cached answer (no seconds) records nothing; a repeat for the same run records nothing more
  const t = ok(planned([]), "requested", null);
  assert.equal(t.outbox.length, 0);
  const u = ok(ok(planned([]), "requested", 5), "requested", 6);
  assert.equal(u.outbox.length, 1);
});

test("cascade: every planned lane unfinished starts the next two rungs together, then a retry after 5 s, then failed", () => {
  let s = due(planned([]), "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  s = fail(s, "requested");
  s = fail(s, "7d");
  assert.deepEqual(running(s), ["today", "2h"]);
  assert.equal(lanePhase(s), "loading");
  s = fail(s, "today");
  assert.deepEqual(running(s), ["2h"]);
  s = fail(s, "2h", false);
  // no rungs left: one retry of the shortest, after 5 s
  const [retry] = slotRuns(s);
  assert.equal(retry?.rung.id, "2h");
  assert.equal(retry?.status, "waiting");
  assert.equal(retry?.forced, true);
  assert.equal(retry?.startAtMs, NOW_MS + AUTO_RETRY_DELAY_MS);
  assert.equal(lanePhase(s), "loading");
  s = due(s, "2h", NOW_MS + AUTO_RETRY_DELAY_MS);
  assert.deepEqual(running(s), ["2h"]);
  s = fail(s, "2h", false);
  assert.equal(lanePhase(s), "failed");
  assert.equal(s.exhausted, true);
  assert.deepEqual(running(s), []);
});

test("cascade does not start while a planned lane is still waiting to start", () => {
  let s = planned([]);
  s = fail(s, "requested", false, 3);
  assert.deepEqual(running(s), []);
  assert.equal(lanePhase(s), "loading"); // the 7 days is still to start
  s = due(s, "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  assert.deepEqual(running(s), ["7d"]);
});

test("a successful automatic retry is shown", () => {
  let s = planned([obs(14 * DAY_MS, 5000)]); // nothing fits: 2 hours alone
  assert.deepEqual(running(s), ["2h"]);
  s = fail(s, "2h");
  s = due(s, "2h", NOW_MS + AUTO_RETRY_DELAY_MS);
  s = ok(s, "2h", 4);
  assert.equal(s.shown?.rung.id, "2h");
  assert.equal(lanePhase(s), "tooLarge");
});

test("single lane: only the plan's first lane runs; the cascade goes one rung at a time", () => {
  let s = planned([], { multiLane: false });
  assert.deepEqual(running(s), ["requested"]);
  // the second lane stays dormant even when due
  s = due(s, "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  assert.deepEqual(running(s), ["requested"]);
  assert.equal(activeRuns(s).length, 1);
  s = fail(s, "requested");
  assert.deepEqual(running(s), ["7d"]);
  s = fail(s, "7d");
  assert.deepEqual(running(s), ["today"]);
});

test("switching to two lanes starts a second lane whose delay has passed", () => {
  let s = planned([], { multiLane: false });
  s = laneReducer(s, { type: "inputs", hold: false, multiLane: true, nowMs: NOW_MS + 30_000 });
  assert.deepEqual(running(s), ["requested", "7d"]);
});

test("a new plan resets everything (the requested window changed)", () => {
  let s = ok(planned([obs(14 * DAY_MS, 107)]), "today", 8);
  const rungs7 = rungsFor({ from: iso(NOW_MS - 7 * DAY_MS), to: iso(NOW_MS), selector: { from: "now-7d", to: "now" } }, NOW);
  s = laneReducer(s, { type: "plan", requestKey: "k7", rungs: rungs7, plan: pickLanes(rungs7, [], NOW_MS), nowMs: NOW_MS, multiLane: true, hold: false });
  assert.equal(s.requestKey, "k7");
  assert.equal(s.shown, null);
  assert.equal(s.pending, null);
  assert.equal(s.lastFailure, null);
  assert.deepEqual(running(s), ["requested"]);
  assert.equal(lanePhase(s), "loading");
});

test("refresh refetches the shown window (and a longer one in flight), keeping the shown data until it returns", () => {
  let s = due(planned([]), "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  s = ok(s, "7d", 18);
  s = laneReducer(s, { type: "refresh", nowMs: NOW_MS + 20_000 });
  const [s0, s1] = slotRuns(s);
  assert.equal(s0?.rung.id, "7d");
  assert.equal(s0?.forced, true);
  assert.equal(s0?.status, "running");
  assert.equal(s1?.rung.id, "requested");
  assert.equal(s1?.forced, true);
  assert.deepEqual(s.shown?.data, { id: "7d" });
  assert.equal(lanePhase(s), "extending");
  // fresh figures for the same window replace the old ones even while held (not a swap)
  s = laneReducer(s, { type: "inputs", hold: true, multiLane: true, nowMs: NOW_MS });
  s = laneReducer(s, { type: "finished", token: tokenOf(s, "7d"), ok: true, data: { id: "7d-fresh" }, seconds: 17, nowMs: NOW_MS });
  assert.deepEqual(s.shown?.data, { id: "7d-fresh" });
  assert.equal(s.upgrades, 0);
});

test("refresh with nothing shown is a reset; reset keeps the upgrade counter", () => {
  let s = due(planned([]), "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  s = ok(ok(s, "7d"), "requested");
  const upgrades = s.upgrades;
  const r = laneReducer(planned([]), { type: "refresh", nowMs: NOW_MS });
  assert.equal(r.requestKey, null);
  const reset = laneReducer(s, { type: "reset" });
  assert.equal(reset.requestKey, null);
  assert.equal(reset.shown, null);
  assert.equal(reset.upgrades, upgrades);
});

test("events for a run of an earlier plan are ignored", () => {
  const old = planned([]);
  const oldToken = tokenOf(old, "requested");
  const rungs7 = rungsFor({ from: iso(NOW_MS - 7 * DAY_MS), to: iso(NOW_MS), selector: { from: "now-7d", to: "now" } }, NOW);
  const s = laneReducer(old, { type: "plan", requestKey: "k7", rungs: rungs7, plan: pickLanes(rungs7, [], NOW_MS), nowMs: NOW_MS, multiLane: true, hold: false });
  const after = laneReducer(s, { type: "finished", token: oldToken, ok: true, data: { id: "old" }, seconds: 30, nowMs: NOW_MS });
  assert.equal(after, s);
});

// ---- Swap or ask: a shorter window the user has been reading is not swapped without notice ----

test("swapDecision: up to SWAP_ASK_AFTER_MS on screen swaps, a moment longer asks", () => {
  assert.equal(SWAP_ASK_AFTER_MS, 20_000);
  assert.equal(swapDecision({ shownSinceMs: 10_000, readyAtMs: 20_000 }), "swap");
  assert.equal(swapDecision({ shownSinceMs: 10_000, readyAtMs: 30_000 }), "swap"); // exactly 20 s
  assert.equal(swapDecision({ shownSinceMs: 10_000, readyAtMs: 30_001 }), "ask"); // 20.001 s
  assert.equal(swapDecision({ shownSinceMs: 10_000, readyAtMs: 45_000 }), "ask");
});

/** 7 days on screen at +10 s, the requested 14 days finishing at +`doneAfterS` s. */
function sevenDaysThen14(doneAfterS: number, opts: { hold?: boolean } = {}): S {
  let s = due(planned([], opts), "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  s = ok(s, "7d", 10, NOW_MS + 10_000);
  return ok(s, "requested", doneAfterS, NOW_MS + doneAfterS * 1000);
}

test("the longer window finishing 10 s after the shorter went on screen swaps by itself", () => {
  const s = sevenDaysThen14(20);
  assert.equal(s.shown?.rung.id, "requested");
  assert.equal(s.ready, null);
  assert.equal(s.upgrades, 1);
  assert.equal(s.shownSinceMs, NOW_MS + 20_000);
  assert.equal(lanePhase(s), "settled");
});

test("the longer window finishing 35 s after the shorter went on screen is offered: ready, no swap, no upgrade", () => {
  const s = sevenDaysThen14(45);
  assert.equal(s.shown?.rung.id, "7d");
  assert.deepEqual(s.shown?.data, { id: "7d" });
  assert.equal(s.ready?.rung.id, "requested");
  assert.equal(s.upgrades, 0);
  assert.equal(s.shownSinceMs, NOW_MS + 10_000);
  assert.equal(lanePhase(s), "ready");
});

test("accept shows the offered window and counts one upgrade; with nothing offered it does nothing", () => {
  let s = sevenDaysThen14(45);
  s = laneReducer(s, { type: "accept", nowMs: NOW_MS + 60_000 });
  assert.equal(s.shown?.rung.id, "requested");
  assert.deepEqual(s.shown?.data, { id: "requested" });
  assert.equal(s.ready, null);
  assert.equal(s.upgrades, 1);
  assert.equal(s.shownSinceMs, NOW_MS + 60_000);
  assert.equal(lanePhase(s), "settled");
  assert.equal(laneReducer(s, { type: "accept", nowMs: NOW_MS + 61_000 }), s);
});

test("a held swap is decided when the hold clears: soon after showing swaps, long after is offered", () => {
  const held = sevenDaysThen14(15, { hold: true });
  assert.equal(held.shown?.rung.id, "7d");
  assert.equal(held.pending?.rung.id, "requested");
  assert.equal(lanePhase(held), "extending");
  const soon = laneReducer(held, { type: "inputs", hold: false, multiLane: true, nowMs: NOW_MS + 25_000 });
  assert.equal(soon.shown?.rung.id, "requested");
  assert.equal(soon.upgrades, 1);
  const late = laneReducer(held, { type: "inputs", hold: false, multiLane: true, nowMs: NOW_MS + 60_000 });
  assert.equal(late.shown?.rung.id, "7d");
  assert.equal(late.pending, null);
  assert.equal(late.ready?.rung.id, "requested");
  assert.equal(late.upgrades, 0);
  assert.equal(lanePhase(late), "ready");
});

test("an offer stays through a hold and a refresh, and is cleared by a new requested window", () => {
  let s = sevenDaysThen14(45);
  s = laneReducer(s, { type: "inputs", hold: true, multiLane: true, nowMs: NOW_MS + 50_000 });
  s = laneReducer(s, { type: "inputs", hold: false, multiLane: true, nowMs: NOW_MS + 55_000 });
  assert.equal(s.ready?.rung.id, "requested");
  assert.equal(s.shown?.rung.id, "7d");
  // A refresh refetches the shown window and the offered one; the offer stays, then gets the fresh figures.
  s = laneReducer(s, { type: "refresh", nowMs: NOW_MS + 56_000 });
  const [s0, s1] = slotRuns(s);
  assert.equal(s0?.rung.id, "7d");
  assert.equal(s1?.rung.id, "requested");
  assert.equal(lanePhase(s), "ready");
  s = laneReducer(s, { type: "finished", token: tokenOf(s, "requested"), ok: true, data: { id: "requested-fresh" }, seconds: 30, nowMs: NOW_MS + 57_000 });
  assert.equal(s.shown?.rung.id, "7d");
  assert.deepEqual(s.ready?.data, { id: "requested-fresh" });
  const rungs7 = rungsFor({ from: iso(NOW_MS - 7 * DAY_MS), to: iso(NOW_MS), selector: { from: "now-7d", to: "now" } }, NOW);
  s = laneReducer(s, { type: "plan", requestKey: "k7", rungs: rungs7, plan: pickLanes(rungs7, [], NOW_MS), nowMs: NOW_MS + 58_000, multiLane: true, hold: false });
  assert.equal(s.shown, null);
  assert.equal(s.ready, null);
  assert.equal(s.shownSinceMs, null);
  assert.equal(lanePhase(s), "loading");
  assert.equal(laneReducer(sevenDaysThen14(45), { type: "reset" }).ready, null);
});

test("a still longer window finishing while one is offered is offered instead; a shorter one is ignored", () => {
  let s = planned([obs(14 * DAY_MS, 107)]); // 7 days and today
  s = ok(s, "today", 8, NOW_MS + 8_000);
  s = ok(s, "7d", 40, NOW_MS + 40_000);
  assert.equal(s.shown?.rung.id, "today");
  assert.equal(s.ready?.rung.id, "7d");
  // A third window still running beside the offer (injected: the plan itself runs at most two).
  s = { ...s, runs: [...s.runs, { token: "run-x", slot: 1, rung: RUNGS[0], rungIndex: 0, startAtMs: NOW_MS, forced: false, status: "running", recorded: false }] };
  s = laneReducer(s, { type: "finished", token: "run-x", ok: true, data: { id: "requested" }, seconds: 50, nowMs: NOW_MS + 50_000 });
  assert.equal(s.shown?.rung.id, "today");
  assert.equal(s.ready?.rung.id, "requested");
  assert.equal(s.upgrades, 0);
  assert.equal(lanePhase(s), "ready");
  s = laneReducer(s, { type: "accept", nowMs: NOW_MS + 51_000 });
  assert.equal(s.shown?.rung.id, "requested");
  assert.equal(lanePhase(s), "settled");
});

// 7 days on screen, the requested window still loading (history says 7 days is quick, 14 days slow).
function sevenShownFourteenLoading(): S {
  let s = planned([]);
  s = due(s, "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  return ok(s, "7d", 10, NOW_MS + 12_000);
}

test("stop while the longer window loads: phase stopped, the shown window stays", () => {
  let s = sevenShownFourteenLoading();
  assert.equal(lanePhase(s), "extending");
  s = laneReducer(s, { type: "stop" });
  assert.equal(lanePhase(s), "stopped");
  assert.equal(s.shown?.rung.id, "7d");
});

test("stop with nothing longer coming (or nothing shown) does nothing", () => {
  assert.equal(laneReducer(planned([]), { type: "stop" }).stopped, false);
  let s = sevenShownFourteenLoading();
  s = fail(s, "requested");
  assert.equal(lanePhase(s), "tooLarge");
  assert.equal(laneReducer(s, { type: "stop" }).stopped, false);
});

test("stopped, the longer window that still finishes is not offered: the phase stays stopped, 7 days stay on screen", () => {
  let s = laneReducer(sevenShownFourteenLoading(), { type: "stop" });
  s = ok(s, "requested", 15, NOW_MS + 13_000);
  assert.equal(lanePhase(s), "stopped");
  assert.equal(s.shown?.rung.id, "7d");
  assert.equal(s.upgrades, 0);
  // a stray accept does not show it either
  assert.equal(laneReducer(s, { type: "accept", nowMs: NOW_MS + 14_000 }).shown?.rung.id, "7d");
});

test("stopped, then load after the longer window finished meanwhile: it is shown at once, no new request", () => {
  let s = laneReducer(sevenShownFourteenLoading(), { type: "stop" });
  s = ok(s, "requested", 15, NOW_MS + 13_000);
  const before = s.runs.length;
  s = laneReducer(s, { type: "load", nowMs: NOW_MS + 20_000 });
  assert.equal(s.shown?.rung.id, "requested");
  assert.equal(s.ready, null);
  assert.equal(s.stopped, false);
  assert.equal(s.runs.length, before);
  assert.equal(lanePhase(s), "settled");
});

test("load after stop, with the longer window still running: it resumes, no second request", () => {
  let s = laneReducer(sevenShownFourteenLoading(), { type: "stop" });
  const before = s.runs.length;
  s = laneReducer(s, { type: "load", nowMs: NOW_MS + 20_000 });
  assert.equal(lanePhase(s), "extending");
  assert.equal(s.runs.length, before);
});

test("load after stop when the longer window failed meanwhile, or after tooLarge: a fresh forced request", () => {
  let s = laneReducer(sevenShownFourteenLoading(), { type: "stop" });
  s = fail(s, "requested");
  assert.equal(lanePhase(s), "stopped");
  s = laneReducer(s, { type: "load", nowMs: NOW_MS + 30_000 });
  assert.equal(lanePhase(s), "extending");
  const run = slotRuns(s)[0];
  assert.equal(run?.rung.id, "requested");
  assert.equal(run?.forced, true);
  assert.equal(run?.status, "running");

  let t = fail(sevenShownFourteenLoading(), "requested");
  assert.equal(lanePhase(t), "tooLarge");
  t = laneReducer(t, { type: "load", nowMs: NOW_MS + 30_000 });
  assert.equal(lanePhase(t), "extending");
  // and when that one fails too, the page is back at "too large" (no loop)
  t = fail(t, "requested", true, 108, NOW_MS + 100_000);
  assert.equal(lanePhase(t), "tooLarge");
});

test("load does nothing when the page is not stopped or too large", () => {
  const s = sevenShownFourteenLoading();
  assert.equal(laneReducer(s, { type: "load", nowMs: NOW_MS + 20_000 }), s);
});

test("a held longer window finishing while stopped is not offered when the hold clears", () => {
  let s = planned([], { hold: true });
  s = due(s, "7d", NOW_MS + SECOND_LANE_DELAY_MS);
  s = ok(s, "7d", 10, NOW_MS + 12_000);
  s = laneReducer(s, { type: "stop" });
  s = ok(s, "requested", 15, NOW_MS + 13_000);
  s = laneReducer(s, { type: "inputs", hold: false, multiLane: true, nowMs: NOW_MS + 14_000 });
  assert.equal(lanePhase(s), "stopped");
  assert.equal(s.shown?.rung.id, "7d");
});

test("retryingWindows: the quiet network retry and the automatic retry wait with nothing shown; not once running or shown", () => {
  let s = bothRunning();
  assert.deepEqual(retryingWindows(s), []);
  s = failNet(s, "7d");
  s = failNet(s, "requested");
  assert.deepEqual(retryingWindows(s).map((r) => r.id), ["requested"]);
  s = due(s, "requested", NOW_MS + NETWORK_RETRY_DELAY_MS);
  assert.deepEqual(retryingWindows(s), []);
  // and with a window on screen it says nothing
  assert.deepEqual(retryingWindows(sevenShownFourteenLoading()), []);
});

// ---- A dropped connection ("Failed to fetch") is not a window that is too large ----

/** The requested 14 days and the 7 days both running (no history, the 7 days' delay passed). */
const bothRunning = (): S => due(planned([]), "7d", NOW_MS + SECOND_LANE_DELAY_MS);

test("a network failure records no observation, even with seconds; lastFailure says network", () => {
  let s = planned([obs(14 * DAY_MS, 107)]); // 7 days and today
  s = failNet(s, "7d", 108, NOW_MS + 108_000);
  assert.equal(s.outbox.length, 0);
  assert.equal(s.runs.find((r) => r.rung.id === "7d")?.recorded, false);
  assert.equal(s.runs.find((r) => r.rung.id === "7d")?.network, true);
  assert.equal(s.lastFailure?.network, true);
  assert.equal(s.lastFailure?.error.message, "Failed to fetch");
});

test("platform failures (no network flag) still record, say network false, and cascade as before", () => {
  let s = bothRunning();
  s = fail(s, "requested", true, 108);
  assert.equal(s.lastFailure?.network, false);
  assert.equal(s.outbox.length, 1);
  s = fail(s, "7d", false, 108);
  assert.deepEqual(running(s), ["today", "2h"]);
  assert.equal(s.networkRetried, false);
});

test("every lane lost to the network: no cascade, one quiet forced retry of the longest after 3 s, then failed", () => {
  let s = bothRunning();
  s = failNet(s, "7d");
  s = failNet(s, "requested");
  assert.deepEqual(running(s), []);
  assert.ok(!s.runs.some((r) => r.rung.id === "today" || r.rung.id === "2h"));
  assert.equal(s.networkRetried, true);
  const retry = s.runs[s.runs.length - 1];
  assert.equal(retry.rung.id, "requested");
  assert.equal(retry.slot, 0);
  assert.equal(retry.forced, true);
  assert.equal(retry.status, "waiting");
  assert.equal(retry.startAtMs, NOW_MS + NETWORK_RETRY_DELAY_MS);
  assert.equal(NETWORK_RETRY_DELAY_MS, 3_000);
  assert.equal(lanePhase(s), "loading");
  s = due(s, "requested", NOW_MS + NETWORK_RETRY_DELAY_MS);
  assert.deepEqual(running(s), ["requested"]);
  s = failNet(s, "requested");
  assert.equal(lanePhase(s), "failed");
  assert.equal(s.exhausted, true);
  assert.equal(s.lastFailure?.network, true);
  assert.deepEqual(running(s), []);
  assert.equal(s.outbox.length, 0);
});

test("the network retry succeeding is shown", () => {
  let s = failNet(failNet(bothRunning(), "7d"), "requested");
  s = due(s, "requested", NOW_MS + NETWORK_RETRY_DELAY_MS);
  s = ok(s, "requested", 30);
  assert.equal(s.shown?.rung.id, "requested");
  assert.equal(lanePhase(s), "settled");
});

test("the network retry ending with a platform failure cascades below the retried window", () => {
  let s = failNet(failNet(bothRunning(), "7d"), "requested");
  s = due(s, "requested", NOW_MS + NETWORK_RETRY_DELAY_MS);
  s = fail(s, "requested", true, 108);
  // the 7 days only lost its connection, so it is tried again for real
  assert.deepEqual(running(s), ["7d", "today"]);
  s = fail(s, "7d");
  s = fail(s, "today");
  assert.deepEqual(running(s), ["2h"]);
});

test("a dormant second lane is dropped when the network rule retries", () => {
  let s = planned([], { multiLane: false });
  s = failNet(s, "requested");
  assert.equal(s.runs.find((r) => r.rung.id === "7d")?.status, "dropped");
  assert.equal(slotRuns(s)[0]?.rung.id, "requested");
  assert.equal(slotRuns(s)[0]?.forced, true);
});

test("a mix of network and platform failures: the network rule wins (no cascade), the longest network window is retried", () => {
  // 7 days times out first (14 days still running), then 14 days loses its connection
  let s = fail(bothRunning(), "7d");
  assert.deepEqual(running(s), ["requested"]);
  s = failNet(s, "requested");
  assert.deepEqual(running(s), []);
  assert.ok(!s.runs.some((r) => r.rung.id === "today"));
  assert.equal(slotRuns(s)[0]?.rung.id, "requested");
  assert.equal(slotRuns(s)[0]?.startAtMs, NOW_MS + NETWORK_RETRY_DELAY_MS);
  // the retry then times out: the cascade goes below the 7 days, which did time out
  s = due(s, "requested", NOW_MS + NETWORK_RETRY_DELAY_MS);
  s = fail(s, "requested");
  assert.deepEqual(running(s), ["today", "2h"]);

  // the other order: 14 days times out, 7 days loses its connection; the 7 days is retried
  let t = fail(bothRunning(), "requested");
  t = failNet(t, "7d");
  assert.equal(slotRuns(t)[0]?.rung.id, "7d");
  assert.equal(slotRuns(t)[0]?.forced, true);
  assert.equal(lanePhase(t), "loading");
});

test("a longer window lost to the network while a shorter one shows: unreachable, nothing retried by itself", () => {
  let s = sevenShownFourteenLoading();
  const before = s.runs.length;
  s = failNet(s, "requested");
  assert.equal(lanePhase(s), "unreachable");
  assert.equal(s.runs.length, before);
  assert.equal(activeRuns(s).length, 0);
  assert.equal(s.networkRetried, false);
  // load asks again: a forced run of the requested window
  s = laneReducer(s, { type: "load", nowMs: NOW_MS + 30_000 });
  assert.equal(lanePhase(s), "extending");
  assert.equal(slotRuns(s)[0]?.rung.id, "requested");
  assert.equal(slotRuns(s)[0]?.forced, true);
  assert.equal(slotRuns(s)[0]?.status, "running");
  // a load while it is coming starts nothing more
  assert.equal(laneReducer(s, { type: "load", nowMs: NOW_MS + 31_000 }).runs.length, s.runs.length);
  // it times out: too large; asked again and lost to the network: unreachable again
  s = fail(s, "requested", true, 108, NOW_MS + 100_000);
  assert.equal(lanePhase(s), "tooLarge");
  s = laneReducer(s, { type: "load", nowMs: NOW_MS + 110_000 });
  assert.equal(lanePhase(s), "extending");
  s = failNet(s, "requested", 5, NOW_MS + 115_000);
  assert.equal(lanePhase(s), "unreachable");
});

test("a shorter window lost to the network does not make the page unreachable", () => {
  let s = planned([obs(14 * DAY_MS, 107)]); // 7 days and today
  s = failNet(s, "today");
  s = ok(s, "7d", 18);
  assert.equal(s.shown?.rung.id, "7d");
  assert.equal(lanePhase(s), "tooLarge");
});

test("stopped beats unreachable", () => {
  let s = laneReducer(sevenShownFourteenLoading(), { type: "stop" });
  s = failNet(s, "requested");
  assert.equal(lanePhase(s), "stopped");
  s = laneReducer(s, { type: "load", nowMs: NOW_MS + 30_000 });
  assert.equal(lanePhase(s), "extending");
  assert.equal(slotRuns(s)[0]?.forced, true);
});

// ---- Which windows did not finish ----

test("failedWindows: each window once, in the order they ended, for any reason", () => {
  let s = bothRunning();
  s = fail(s, "7d", false);
  s = fail(s, "requested", true);
  assert.deepEqual(failedWindows(s).map((r) => r.id), ["7d", "requested"]);
  s = fail(s, "today");
  s = failNet(s, "2h");
  // the network retry of the 2 hours fails again: still listed once
  s = due(s, "2h", NOW_MS + NETWORK_RETRY_DELAY_MS);
  s = failNet(s, "2h");
  assert.equal(lanePhase(s), "failed");
  assert.deepEqual(failedWindows(s).map((r) => r.id), ["7d", "requested", "today", "2h"]);
  assert.deepEqual(failedWindows(laneReducer(s, { type: "reset" })), []);
  const rungs7 = rungsFor({ from: iso(NOW_MS - 7 * DAY_MS), to: iso(NOW_MS), selector: { from: "now-7d", to: "now" } }, NOW);
  const replanned = laneReducer(s, { type: "plan", requestKey: "k7", rungs: rungs7, plan: pickLanes(rungs7, [], NOW_MS), nowMs: NOW_MS, multiLane: true, hold: false });
  assert.deepEqual(failedWindows(replanned), []);
});

test("failedWindows is kept by refresh, stop, load, accept and inputs", () => {
  let s = fail(sevenShownFourteenLoading(), "requested");
  assert.deepEqual(failedWindows(s).map((r) => r.id), ["requested"]);
  s = laneReducer(s, { type: "load", nowMs: NOW_MS + 20_000 });
  s = laneReducer(s, { type: "stop" });
  s = laneReducer(s, { type: "inputs", hold: true, multiLane: true, nowMs: NOW_MS + 21_000 });
  s = laneReducer(s, { type: "refresh", nowMs: NOW_MS + 22_000 });
  s = laneReducer(s, { type: "accept", nowMs: NOW_MS + 23_000 });
  assert.deepEqual(failedWindows(s).map((r) => r.id), ["requested"]);
});

// ---- Switching to a shorter window while nothing is on screen ----

test("switchChoices: the two windows below the shortest one loading; [] when shown or nothing loads", () => {
  assert.deepEqual(switchChoices(bothRunning()).map((r) => r.id), ["today", "2h"]);
  // single lane: 14 days, then 7 days failed; today alone runs
  let one = planned([], { multiLane: false });
  one = fail(fail(one, "requested"), "7d");
  assert.deepEqual(running(one), ["today"]);
  assert.deepEqual(switchChoices(one).map((r) => r.id), ["2h"]);
  const shortest = planned([obs(14 * DAY_MS, 5000)]); // 2 hours alone
  assert.deepEqual(running(shortest), ["2h"]);
  assert.deepEqual(switchChoices(shortest), []);
  assert.deepEqual(switchChoices(sevenShownFourteenLoading()), []);
  let failed = failNet(failNet(bothRunning(), "7d"), "requested");
  failed = failNet(due(failed, "requested", NOW_MS + NETWORK_RETRY_DELAY_MS), "requested");
  assert.equal(lanePhase(failed), "failed");
  assert.deepEqual(switchChoices(failed), []);
});

test("switch drops what is loading and starts the chosen window; late results of the dropped runs are ignored", () => {
  const before = bothRunning();
  const oldToken = tokenOf(before, "requested");
  let s = laneReducer(before, { type: "switch", rungId: "today", nowMs: NOW_MS + 30_000 });
  assert.deepEqual(running(s), ["today"]);
  assert.ok(before.runs.every((r) => s.runs.find((x) => x.token === r.token)?.status === "dropped"));
  const [s0] = slotRuns(s);
  assert.equal(s0?.rung.id, "today");
  assert.equal(s0?.forced, false);
  assert.equal(s0?.startAtMs, NOW_MS + 30_000);
  assert.equal(lanePhase(s), "loading");
  const late = laneReducer(s, { type: "finished", token: oldToken, ok: true, data: { id: "requested" }, seconds: 40, nowMs: NOW_MS + 40_000 });
  assert.equal(late, s);
  s = ok(s, "today", 8);
  assert.equal(s.shown?.rung.id, "today");
});

test("switch is ignored with a window shown or an unknown window", () => {
  const shown = sevenShownFourteenLoading();
  assert.equal(laneReducer(shown, { type: "switch", rungId: "2h", nowMs: NOW_MS }), shown);
  const s = bothRunning();
  assert.equal(laneReducer(s, { type: "switch", rungId: "30d", nowMs: NOW_MS }), s);
});

test("switch from the failed page starts afresh", () => {
  let s = failNet(failNet(bothRunning(), "7d"), "requested");
  s = failNet(due(s, "requested", NOW_MS + NETWORK_RETRY_DELAY_MS), "requested");
  assert.equal(lanePhase(s), "failed");
  s = laneReducer(s, { type: "switch", rungId: "today", nowMs: NOW_MS + 60_000 });
  assert.equal(s.exhausted, false);
  assert.deepEqual(running(s), ["today"]);
  assert.equal(lanePhase(s), "loading");
});

test("the chosen window failing steps down below it, not below what failed before the switch", () => {
  let s = bothRunning();
  s = laneReducer(s, { type: "switch", rungId: "7d", nowMs: NOW_MS + 30_000 });
  s = fail(s, "7d");
  assert.deepEqual(running(s), ["today", "2h"]);
  // An earlier failure shorter than the chosen window is not where the cascade continues from.
  let t = fail(bothRunning(), "7d"); // the 14 days still runs
  t = laneReducer(t, { type: "switch", rungId: "requested", nowMs: NOW_MS + 30_000 });
  t = fail(t, "requested");
  assert.deepEqual(running(t), ["7d", "today"]);
});

test("after a switch, an earlier network failure no longer blocks the cascade", () => {
  let s = failNet(bothRunning(), "requested"); // the 7 days still runs
  s = laneReducer(s, { type: "switch", rungId: "today", nowMs: NOW_MS + 30_000 });
  s = fail(s, "today");
  assert.deepEqual(running(s), ["2h"]);
  assert.equal(s.networkRetried, false);
});
