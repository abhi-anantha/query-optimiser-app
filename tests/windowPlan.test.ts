import test from "node:test";
import assert from "node:assert/strict";
import {
  DEADLINE_SECONDS,
  HISTORY_TTL_MS,
  SECOND_LANE_DELAY_MS,
  createBrowserPaceStore,
  createMemoryPaceStore,
  lanesBelow,
  paceCurve,
  pickLanes,
  predictSeconds,
  recordObservation,
  rungsFor,
  type PaceObservation,
} from "../ui/app/lib/windowPlan";
import { DAY_MS, HOUR_MS } from "../ui/app/lib/windowSlices";

// 21:00 local time, so "today" is exactly 21 hours long whatever the machine's time zone.
const NOW = new Date(2026, 10, 9, 21, 0, 0, 0);
const NOW_MS = NOW.getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const window = (spanMs: number, selectorFrom: string) => ({ from: iso(NOW_MS - spanMs), to: iso(NOW_MS), selector: { from: selectorFrom, to: "now" } });
const RUNGS = rungsFor(window(14 * DAY_MS, "now-14d"), NOW);
const ids = (plan: { lanes: Array<{ id: string }> }) => plan.lanes.map((l) => l.id);
const obs = (spanMs: number, seconds: number, ageMs = 60_000, finished = true): PaceObservation => ({ spanMs, seconds, finished, at: NOW_MS - ageMs });

test("rungsFor: requested window first, then 7 days, today and 2 hours", () => {
  assert.deepEqual(
    RUNGS.map((r) => [r.id, r.label, r.spanMs]),
    [
      ["requested", "the last 14 days", 14 * DAY_MS],
      ["7d", "the last 7 days", 7 * DAY_MS],
      ["today", "today", 21 * HOUR_MS],
      ["2h", "the last 2 hours", 2 * HOUR_MS],
    ]
  );
  assert.deepEqual(RUNGS[0].selector, { from: "now-14d", to: "now" });
});

test("rungsFor: a window shorter than 7 days keeps today when long enough, and 2 hours", () => {
  assert.deepEqual(
    rungsFor(window(DAY_MS, "now-24h"), NOW).map((r) => r.id),
    ["requested", "today", "2h"]
  );
  assert.deepEqual(
    rungsFor(window(3 * DAY_MS, "now-3d"), NOW).map((r) => r.id),
    ["requested", "today", "2h"]
  );
  // today (21 h) is not shorter than a 12-hour window, so it is skipped.
  assert.deepEqual(
    rungsFor(window(12 * HOUR_MS, "now-12h"), NOW).map((r) => r.id),
    ["requested", "2h"]
  );
});

test("rungsFor: a window of 2 hours or less is a single rung", () => {
  assert.deepEqual(rungsFor(window(2 * HOUR_MS, "now-2h"), NOW).map((r) => r.id), ["requested"]);
  assert.deepEqual(rungsFor(window(HOUR_MS, "now-1h"), NOW).map((r) => r.id), ["requested"]);
});

test("paceCurve: anchors, interpolation, and the ends", () => {
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  close(paceCurve(2 * HOUR_MS), 0.105);
  close(paceCurve(21 * HOUR_MS), 0.21);
  close(paceCurve(168 * HOUR_MS), 0.49);
  close(paceCurve(336 * HOUR_MS), 1);
  close(paceCurve(252 * HOUR_MS), 0.745); // halfway between 7 and 14 days
  close(paceCurve(11.5 * HOUR_MS), 0.1575); // halfway between 2 h and 21 h
  close(paceCurve(94.5 * HOUR_MS), 0.35); // halfway between 21 h and 7 days
  close(paceCurve(HOUR_MS), 0.0525);
  close(paceCurve(30 * 60_000), 0.05); // floor
  close(paceCurve(672 * HOUR_MS), 2);
});

test("predictSeconds: newest fresh observation, scaled; none or stale -> null", () => {
  assert.equal(predictSeconds(7 * DAY_MS, [], NOW_MS), null);
  assert.equal(predictSeconds(7 * DAY_MS, [obs(14 * DAY_MS, 100, HISTORY_TTL_MS + 1)], NOW_MS), null);
  const p = predictSeconds(7 * DAY_MS, [obs(14 * DAY_MS, 100)], NOW_MS);
  assert.ok(p !== null && Math.abs(p - 49) < 1e-9);
  // the newest wins over an older one
  const q = predictSeconds(14 * DAY_MS, [obs(14 * DAY_MS, 100, 2 * HOUR_MS), obs(14 * DAY_MS, 20, HOUR_MS)], NOW_MS);
  assert.equal(q, 20);
});

test("pickLanes: worked cases from one fresh 14-day observation", () => {
  const plan = (seconds: number) => pickLanes(RUNGS, [obs(14 * DAY_MS, seconds)], NOW_MS);
  // expected fast: the 7 days is only a backup, started if the 14 days runs 1.5 times its prediction (here 30 s)
  assert.deepEqual(ids(plan(20)), ["requested", "7d"]);
  assert.deepEqual(plan(20).delaysMs, [0, 30_000]);
  // a very fast prediction still waits at least 10 s; a prediction near the slow line waits at most 40 s
  assert.deepEqual(plan(4).delaysMs, [0, SECOND_LANE_DELAY_MS]);
  assert.deepEqual(plan(38).delaysMs, [0, 40_000]);
  assert.deepEqual(ids(plan(60)), ["requested", "7d"]);
  assert.deepEqual(plan(60).delaysMs, [0, 0]);
  assert.deepEqual(ids(plan(107)), ["7d", "today"]);
  assert.deepEqual(plan(107).delaysMs, [0, 0]);
  assert.deepEqual(ids(plan(200)), ["today", "2h"]);
  assert.deepEqual(plan(200).delaysMs, [0, 0]);
  // nothing fits: the shortest rung alone
  assert.deepEqual(ids(plan(5000)), ["2h"]);
});

test("pickLanes: no usable history starts the requested window and the next one 10 s later", () => {
  for (const history of [[], [obs(14 * DAY_MS, 20, HISTORY_TTL_MS + 60_000)]]) {
    const plan = pickLanes(RUNGS, history, NOW_MS);
    assert.deepEqual(ids(plan), ["requested", "7d"]);
    assert.deepEqual(plan.delaysMs, [0, SECOND_LANE_DELAY_MS]);
  }
  const single = rungsFor(window(2 * HOUR_MS, "now-2h"), NOW);
  assert.deepEqual(pickLanes(single, [], NOW_MS), { lanes: single, delaysMs: [0] });
});

test("pickLanes: an unfinished 14-day load counts as the deadline", () => {
  const store = createMemoryPaceStore();
  recordObservation(store, "s", obs(14 * DAY_MS, 30, 60_000, false));
  const history = store.read("s");
  assert.equal(history[0].seconds, DEADLINE_SECONDS);
  assert.deepEqual(ids(pickLanes(RUNGS, history, NOW_MS)), ["7d", "today"]);
});

test("pickLanes: a fresh 7-day observation of 17.7 s predicts the 14 days at ~36 s", () => {
  // 17.7 / 0.49 = 36.1 s: fits and is under SLOW_SECONDS, so the 14 days starts first and the 7 days is a backup at 40 s.
  const history = [obs(7 * DAY_MS, 17.7)];
  const p = predictSeconds(14 * DAY_MS, history, NOW_MS);
  assert.ok(p !== null && Math.abs(p - 36.12) < 0.01);
  const plan = pickLanes(RUNGS, history, NOW_MS);
  assert.deepEqual(ids(plan), ["requested", "7d"]);
  assert.deepEqual(plan.delaysMs, [0, 40_000]);
});

test("lanesBelow: up to two shorter rungs at once, null when none are left", () => {
  const below0 = lanesBelow(RUNGS, 0, [], NOW_MS);
  assert.deepEqual(below0 && ids(below0), ["7d", "today"]);
  assert.deepEqual(below0?.delaysMs, [0, 0]);
  const below2 = lanesBelow(RUNGS, 2, [], NOW_MS);
  assert.deepEqual(below2 && ids(below2), ["2h"]);
  assert.deepEqual(below2?.delaysMs, [0]);
  assert.equal(lanesBelow(RUNGS, 3, [], NOW_MS), null);
});

test("recordObservation keeps the newest six", () => {
  const store = createMemoryPaceStore();
  for (let i = 0; i < 9; i++) recordObservation(store, "s", { spanMs: DAY_MS, seconds: i, finished: true, at: 1000 + i });
  const kept = store.read("s");
  assert.equal(kept.length, 6);
  assert.deepEqual(
    kept.map((o) => o.seconds).sort((a, b) => a - b),
    [3, 4, 5, 6, 7, 8]
  );
  assert.deepEqual(store.read("other"), []);
});

test("browser store: uses its key, survives bad JSON and throwing storage", () => {
  const data = new Map<string, string>();
  const good = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  const store = createBrowserPaceStore(good);
  recordObservation(store, "prio", obs(DAY_MS, 7));
  assert.ok(data.has("queryOptimiser.pace.prio"));
  assert.equal(store.read("prio")[0].seconds, 7);

  data.set("queryOptimiser.pace.bad", "{not json");
  assert.deepEqual(store.read("bad"), []);

  const throwing = {
    getItem: (): string | null => {
      throw new Error("SecurityError");
    },
    setItem: (): void => {
      throw new Error("QuotaExceeded");
    },
  };
  const fallback = createBrowserPaceStore(throwing);
  assert.deepEqual(fallback.read("prio"), []);
  recordObservation(fallback, "prio", obs(DAY_MS, 9));
  assert.equal(fallback.read("prio")[0].seconds, 9);
});

test("browser store: works when the global localStorage getter throws or is absent", () => {
  const g = globalThis as Record<string, unknown>;
  const before = Object.getOwnPropertyDescriptor(g, "localStorage");
  try {
    Object.defineProperty(g, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    const store = createBrowserPaceStore();
    recordObservation(store, "x", obs(DAY_MS, 11));
    assert.equal(store.read("x")[0].seconds, 11);
    Object.defineProperty(g, "localStorage", { configurable: true, value: undefined });
    const absent = createBrowserPaceStore();
    recordObservation(absent, "x", obs(DAY_MS, 12));
    assert.equal(absent.read("x")[0].seconds, 12);
  } finally {
    if (before) Object.defineProperty(g, "localStorage", before);
    else delete g.localStorage;
  }
});
