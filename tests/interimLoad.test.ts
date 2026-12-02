import test from "node:test";
import assert from "node:assert/strict";
import { interimWindowOf, loadWithInterim, type LoadWindow } from "../ui/app/lib/interimLoad";
import { loadWindowed, type WindowedProgress } from "../ui/app/lib/windowedLoad";
import { mergeQueriesBilled } from "../ui/app/lib/mergeQueriesBilled";
import { createMemorySliceStore } from "../ui/app/lib/sliceStore";
import { DAY_MS, HOUR_MS, type Slice } from "../ui/app/lib/windowSlices";
import type { QueriesBilledResult, QueriesBilledRow } from "../ui/app/types/queriesBilled";

const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.parse("2026-11-09T12:34:00.000Z");
const windowOf = (days: number): LoadWindow => ({ from: iso(NOW - days * DAY_MS), to: iso(NOW) });
const W14 = windowOf(14);
const W7 = windowOf(7);
const noSleep = async () => undefined;

const span = (w: LoadWindow) => Date.parse(w.to) - Date.parse(w.from);

test("a 14-day window loads its last 7 days first, reports them, then loads and returns the full window", async () => {
  const events: string[] = [];
  const result = await loadWithInterim<string>({
    window: W14,
    loadWindow: async (w) => {
      events.push(`load ${span(w) / DAY_MS}`);
      return `result ${span(w) / DAY_MS}`;
    },
    onInterim: (r, w) => {
      events.push(`interim ${r}`);
      assert.deepEqual(w, W7);
    },
    sleep: noSleep,
  });
  assert.equal(result, "result 14");
  assert.deepEqual(events, ["load 7", "interim result 7", "load 14"]);
});

test("the interim window ends where the requested one ends, and is exactly the interim span long", () => {
  const w = interimWindowOf(W14);
  assert.ok(w);
  assert.equal(w.to, W14.to);
  assert.equal(span(w), 7 * DAY_MS);
  assert.equal(interimWindowOf(windowOf(30), 3 * DAY_MS)?.from, iso(NOW - 3 * DAY_MS));
});

test("windows not at least a day longer than the interim span load once, with no interim", async () => {
  for (const w of [windowOf(7), windowOf(7.9), windowOf(2), { from: iso(NOW - 2 * HOUR_MS), to: iso(NOW) }]) {
    const loads: LoadWindow[] = [];
    let interims = 0;
    await loadWithInterim<number>({ window: w, loadWindow: async (x) => (loads.push(x), 1), onInterim: () => (interims += 1), sleep: noSleep });
    assert.deepEqual(loads, [w]);
    assert.equal(interims, 0);
  }
  assert.ok(interimWindowOf(windowOf(8)));
  assert.equal(interimWindowOf({ from: "bad", to: "input" }), null);
});

test("an interim that fails falls through to the full window, with no interim and no retry of the full one", async () => {
  const loads: number[] = [];
  let interims = 0;
  const result = await loadWithInterim<string>({
    window: W14,
    loadWindow: async (w) => {
      loads.push(span(w) / DAY_MS);
      if (span(w) === 7 * DAY_MS) throw new Error("interim boom");
      return "full";
    },
    onInterim: () => (interims += 1),
    sleep: noSleep,
  });
  assert.equal(result, "full");
  assert.deepEqual(loads, [7, 14]);
  assert.equal(interims, 0);

  // ...and when the full one then fails too, its error is thrown at once (nothing was shown, so nothing to protect).
  const loads2: number[] = [];
  await assert.rejects(
    loadWithInterim<string>({
      window: W14,
      loadWindow: async (w) => {
        loads2.push(span(w) / DAY_MS);
        throw new Error(`fail ${span(w) / DAY_MS}`);
      },
      onInterim: () => undefined,
      sleep: noSleep,
    }),
    /fail 14/
  );
  assert.deepEqual(loads2, [7, 14]);
});

test("a full load that fails after the interim is shown is tried once more after the pause", async () => {
  const pauses: number[] = [];
  let fullTries = 0;
  const result = await loadWithInterim<string>({
    window: W14,
    retryPauseMs: 1234,
    loadWindow: async (w) => {
      if (span(w) === 7 * DAY_MS) return "interim";
      fullTries += 1;
      if (fullTries === 1) throw new Error("first full failed");
      return "full";
    },
    onInterim: () => undefined,
    sleep: async (ms) => void pauses.push(ms),
  });
  assert.equal(result, "full");
  assert.equal(fullTries, 2);
  assert.deepEqual(pauses, [1234]);
});

test("a full load that fails twice after the interim throws the second error", async () => {
  let fullTries = 0;
  let interim: string | undefined;
  await assert.rejects(
    loadWithInterim<string>({
      window: W14,
      loadWindow: async (w) => {
        if (span(w) === 7 * DAY_MS) return "interim";
        fullTries += 1;
        throw new Error(`full failed ${fullTries}`);
      },
      onInterim: (r) => (interim = r),
      sleep: noSleep,
    }),
    /full failed 2/
  );
  assert.equal(fullTries, 2);
  assert.equal(interim, "interim");
});

test("an abort stops the staging: no fall-through, no retry, no interim delivered after it", async () => {
  // Aborted while the interim loads: its failure is thrown, the full window is never loaded.
  const c1 = new AbortController();
  const loads1: number[] = [];
  await assert.rejects(
    loadWithInterim<string>({
      window: W14,
      signal: c1.signal,
      loadWindow: async (w) => {
        loads1.push(span(w) / DAY_MS);
        c1.abort();
        throw new Error("aborted underneath");
      },
      onInterim: () => assert.fail("no interim"),
      sleep: noSleep,
    }),
    /aborted underneath/
  );
  assert.deepEqual(loads1, [7]);

  // Aborted just as the interim resolves: it is not delivered.
  const c2 = new AbortController();
  await assert.rejects(
    loadWithInterim<string>({
      window: W14,
      signal: c2.signal,
      loadWindow: async () => {
        c2.abort();
        return "late";
      },
      onInterim: () => assert.fail("no interim after abort"),
      sleep: noSleep,
    }),
    /Abort/
  );

  // Aborted during the pause before the retry: the default pause rejects and the retry never runs.
  const c3 = new AbortController();
  let fullTries = 0;
  const pending = loadWithInterim<string>({
    window: W14,
    signal: c3.signal,
    retryPauseMs: 60_000,
    loadWindow: async (w) => {
      if (span(w) === 7 * DAY_MS) return "interim";
      fullTries += 1;
      throw new Error("full failed");
    },
    onInterim: () => setTimeout(() => c3.abort(), 5),
  });
  await assert.rejects(pending, /Abort/);
  assert.equal(fullTries, 1);
});

test("progress is reported with the window of the load in flight: the interim's, then the full one's", async () => {
  const seen: Array<[number, number]> = [];
  await loadWithInterim<string, number>({
    window: W14,
    loadWindow: async (w, onProgress) => {
      onProgress(1);
      onProgress(2);
      return "ok";
    },
    onInterim: () => undefined,
    onProgress: (p, w) => seen.push([p, span(w) / DAY_MS]),
    sleep: noSleep,
  });
  assert.deepEqual(seen, [
    [1, 7],
    [2, 7],
    [1, 14],
    [2, 14],
  ]);
});

// With the real sliced loader: the interim and the full result are each exact for their own window, and the full
// load reads the closed slices the interim stored instead of fetching them again.
function row(over: Partial<QueriesBilledRow>): QueriesBilledRow {
  return {
    queryKey: "q", queryText: "t", queryTextTruncated: false, textKey: "id", realQueryStatus: "not_applicable", assetType: "Dashboard",
    assetId: "a", sourceContext: "", documentId: "a", appType: "dashboard", appContext: "ctx", deepLink: null, unattributed: false,
    table: "logs", dataType: "Logs", user: "u***", executions: 1, billedGiB: 1, billedCost: 1, ...over,
  } as QueriesBilledRow;
}
const fakeFetch = (log: Slice[]) => async (slice: Slice): Promise<QueriesBilledResult> => {
  log.push(slice);
  const minutes = (Date.parse(slice.to) - Date.parse(slice.from)) / 60_000;
  return {
    from: slice.from, to: slice.to, rows: [row({ executions: minutes, billedGiB: minutes, billedCost: minutes })],
    totals: { rows: 1, billedGiB: minutes, billedCost: minutes }, truncated: false, truncatedBy: null,
    limit: { maxResultRecords: 100000, maxResponseBytes: 4500000 },
  } as QueriesBilledResult;
};

test("with the sliced loader: both results are exact for their windows and closed interim slices are reused", async () => {
  const store = createMemorySliceStore(() => NOW);
  const log: Slice[] = [];
  const progress: Array<[WindowedProgress, number]> = [];
  let interim: QueriesBilledResult | undefined;
  const loadWindow = (w: LoadWindow, onProgress: (p: WindowedProgress) => void) =>
    loadWindowed<QueriesBilledResult>({
      fn: "queriesBilled", window: w, sliceMs: 2 * DAY_MS, minSliceMs: 6 * HOUR_MS, userId: "u", rateCardSalt: "r", store,
      fetchSlice: fakeFetch(log), merge: mergeQueriesBilled, isSplittable: () => false, onProgress, now: () => NOW,
    });
  const full = await loadWithInterim<QueriesBilledResult, WindowedProgress>({
    window: W14, loadWindow, onInterim: (r) => (interim = r), onProgress: (p, w) => progress.push([p, span(w) / DAY_MS]), sleep: noSleep,
  });
  assert.ok(interim);
  assert.equal(interim.rows[0].executions, 7 * 24 * 60);
  assert.equal(interim.totals.billedCost, 7 * 24 * 60);
  assert.equal(full.rows[0].executions, 14 * 24 * 60);
  assert.equal(full.totals.billedGiB, 14 * 24 * 60);
  assert.equal(full.from, W14.from);
  // Fully closed interim slices were read from the store by the full load.
  const fullProgress = progress.filter(([, d]) => d === 14).map(([p]) => p);
  assert.ok(fullProgress[fullProgress.length - 1].fromStore >= 2);
  const interimSlices = log.filter((s) => Date.parse(s.from) >= Date.parse(W7.from));
  const refetched = interimSlices.filter((s, i) => interimSlices.findIndex((x) => x.from === s.from && x.to === s.to) !== i);
  assert.ok(refetched.every((s) => Date.parse(s.to) > NOW - 2 * HOUR_MS), "only the still-open newest slice is fetched twice");
});
