import test from "node:test";
import assert from "node:assert/strict";
import { isCeilingFailure, runAdaptive, splitRange } from "../api/lib/adaptiveSlices";
import { createScheduler } from "../ui/app/lib/callScheduler";
import { callWithRetry } from "../ui/app/lib/callWithRetry";
import { DAY_MS, HOUR_MS, halveSlice, isSettled, nextLadderRung, planSlices } from "../ui/app/lib/windowSlices";

const iso = (ms: number) => new Date(ms).toISOString();
const T0 = Date.parse("2026-11-01T00:00:00.000Z");

test("splitRange cuts on a mark, never below the floor", () => {
  const halves = splitRange({ from: iso(T0), to: iso(T0 + 14 * DAY_MS) }, 6 * HOUR_MS);
  assert.ok(halves);
  assert.equal(halves[0].to, halves[1].from);
  assert.equal(halves[0].from, iso(T0));
  assert.equal(halves[1].to, iso(T0 + 14 * DAY_MS));
  assert.equal(Date.parse(halves[0].to) % (30 * 60_000), 0);
  assert.equal(splitRange({ from: iso(T0), to: iso(T0 + 8 * HOUR_MS) }, 6 * HOUR_MS), null);
  assert.equal(splitRange({ from: iso(T0), to: iso(T0) }, 1), null);
});

test("isCeilingFailure matches only the Grail ceiling", () => {
  assert.equal(isCeilingFailure(new Error("Query failed (state RUNNING, no request token)")), true);
  assert.equal(isCeilingFailure(new Error("Query timed out (12 polls)")), true);
  assert.equal(isCeilingFailure(new Error("Query not permitted (HTTP 403)")), false);
  assert.equal(isCeilingFailure(undefined), false);
});

test("runAdaptive cuts a failing slice until its parts finish, and covers the window exactly once", async () => {
  const ceiling = new Error("Query failed (state RUNNING, no request token)");
  const window = { from: iso(T0), to: iso(T0 + 14 * DAY_MS) };
  const seen: Array<[string, string]> = [];
  const results = await runAdaptive(
    window,
    async (range) => {
      if (Date.parse(range.to) - Date.parse(range.from) > 4 * DAY_MS) throw ceiling;
      seen.push([range.from, range.to]);
      return range;
    },
    { minMs: 6 * HOUR_MS }
  );
  assert.ok(results.length >= 4);
  assert.equal(results[0].from, window.from);
  assert.equal(results[results.length - 1].to, window.to);
  for (let i = 1; i < results.length; i++) assert.equal(results[i].from, results[i - 1].to);
});

test("runAdaptive throws at the floor and for any other failure, never dropping a slice", async () => {
  const ceiling = new Error("no request token");
  await assert.rejects(runAdaptive({ from: iso(T0), to: iso(T0 + 8 * HOUR_MS) }, async () => Promise.reject(ceiling), { minMs: 6 * HOUR_MS }), ceiling);
  const other = new Error("Query not permitted");
  let calls = 0;
  await assert.rejects(runAdaptive({ from: iso(T0), to: iso(T0 + DAY_MS) }, async () => (calls++, Promise.reject(other)), { minMs: HOUR_MS }), other);
  assert.equal(calls, 1);
});

test("scheduler never runs more than its limit, in arrival order, and frees a slot on failure", async () => {
  const scheduler = createScheduler(2);
  let running = 0;
  let peak = 0;
  const order: number[] = [];
  const task = (n: number, fail = false) => () =>
    new Promise<number>((resolve, reject) => {
      running += 1;
      peak = Math.max(peak, running);
      order.push(n);
      setTimeout(() => {
        running -= 1;
        fail ? reject(new Error("x")) : resolve(n);
      }, 5);
    });
  const settled = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => scheduler.run(task(n, n === 2))));
  assert.equal(peak, 2);
  assert.deepEqual(order, [1, 2, 3, 4, 5]);
  assert.equal(settled[1].status, "rejected");
  assert.equal(settled[4].status, "fulfilled");
  assert.equal(scheduler.active, 0);
  assert.equal(scheduler.queued, 0);
});

test("callWithRetry: one retry for a retryable failure that came early", async () => {
  let calls = 0;
  const slept: number[] = [];
  const value = await callWithRetry(async () => (++calls === 1 ? Promise.reject(new Error("541")) : "ok"), {
    isRetryable: () => true,
    latestRetryAfterMs: 60_000,
    pauseMs: 1500,
    sleep: async (ms) => void slept.push(ms),
  });
  assert.equal(value, "ok");
  assert.deepEqual(slept, [1500]);
});

test("callWithRetry: no retry when slow, not retryable, aborted, and a second failure is thrown", async () => {
  const fail = async () => Promise.reject(new Error("541"));
  let t = 0;
  const slow = { isRetryable: () => true, latestRetryAfterMs: 60_000, pauseMs: 1, sleep: async () => {}, now: () => (t += 90_000) };
  let calls = 0;
  await assert.rejects(callWithRetry(async () => (calls++, fail()), slow));
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(callWithRetry(async () => (calls++, fail()), { isRetryable: () => false, latestRetryAfterMs: 1e9, pauseMs: 1, sleep: async () => {} }));
  assert.equal(calls, 1);
  calls = 0;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(callWithRetry(async () => (calls++, fail()), { isRetryable: () => true, latestRetryAfterMs: 1e9, pauseMs: 1, sleep: async () => {}, signal: controller.signal }));
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(callWithRetry(async () => (calls++, fail()), { isRetryable: () => true, latestRetryAfterMs: 1e9, pauseMs: 1, sleep: async () => {} }));
  assert.equal(calls, 2);
});

test("planSlices is contiguous, UTC-day aligned inside, and covers exactly the window", () => {
  const from = iso(T0 + 5 * HOUR_MS);
  const to = iso(T0 + 3 * DAY_MS + 7 * HOUR_MS);
  const slices = planSlices(from, to, DAY_MS);
  assert.equal(slices.length, 4);
  assert.equal(slices[0].from, from);
  assert.equal(slices[3].to, to);
  for (let i = 1; i < slices.length; i++) {
    assert.equal(slices[i].from, slices[i - 1].to);
    assert.equal(Date.parse(slices[i].from) % DAY_MS, 0);
  }
  assert.deepEqual(planSlices(to, from, DAY_MS), []);
});

test("halveSlice, isSettled and the ladder", () => {
  const slice = { from: iso(T0), to: iso(T0 + DAY_MS) };
  const halves = halveSlice(slice, HOUR_MS);
  assert.ok(halves);
  assert.equal(halves[0].to, halves[1].from);
  assert.equal(halveSlice({ from: iso(T0), to: iso(T0 + HOUR_MS) }, HOUR_MS), null);
  assert.equal(isSettled(slice, T0 + DAY_MS + HOUR_MS), false);
  assert.equal(isSettled(slice, T0 + DAY_MS + 3 * HOUR_MS), true);
  const noon = new Date(2026, 10, 9, 12, 0, 0);
  assert.equal(nextLadderRung(14 * DAY_MS, noon)?.label, "the last 7 days");
  assert.equal(nextLadderRung(7 * DAY_MS, noon)?.label, "today");
  assert.equal(nextLadderRung(12 * HOUR_MS - 1, noon)?.label, "the last 2 hours");
  assert.equal(nextLadderRung(2 * HOUR_MS, noon), null);
  assert.equal(nextLadderRung(30 * DAY_MS, noon)?.label, "the last 7 days");
  // Just after midnight "today" is shorter than 2 hours, so it is skipped.
  assert.equal(nextLadderRung(7 * DAY_MS, new Date(2026, 10, 9, 1, 0, 0))?.label, "the last 2 hours");
  const rung = nextLadderRung(7 * DAY_MS, noon);
  assert.ok(rung && Date.parse(rung.to) - Date.parse(rung.from) === 12 * HOUR_MS);
});
