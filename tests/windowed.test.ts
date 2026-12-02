import test from "node:test";
import assert from "node:assert/strict";
import { mergeQueriesBilled } from "../ui/app/lib/mergeQueriesBilled";
import { loadWindowed, type WindowedProgress } from "../ui/app/lib/windowedLoad";
import { createMemorySliceStore, saltOf, sliceKey, SLICE_MAX_ENTRIES, SLICE_TTL_MS } from "../ui/app/lib/sliceStore";
import { DAY_MS, HOUR_MS, planSlices, type Slice } from "../ui/app/lib/windowSlices";
import type { QueriesBilledResult, QueriesBilledRow } from "../ui/app/types/queriesBilled";

const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.parse("2026-11-09T12:00:00.000Z");
const WINDOW = { from: iso(NOW - 14 * DAY_MS), to: iso(NOW) };

function row(key: string, over: Partial<QueriesBilledRow> = {}): QueriesBilledRow {
  return {
    queryKey: key, queryText: `text ${key}`, queryTextTruncated: false, textKey: `id-${key}`, realQueryStatus: "not_applicable",
    assetType: "Dashboard", assetId: "a", sourceContext: "", documentId: "a", appType: "dashboard", appContext: "ctx", deepLink: null,
    unattributed: false, table: "logs", dataType: "Logs", user: "u***", executions: 1, billedGiB: 1, billedCost: 1, ...over,
  } as QueriesBilledRow;
}
function result(rows: QueriesBilledRow[], over: Partial<QueriesBilledResult> = {}): QueriesBilledResult {
  return {
    from: WINDOW.from, to: WINDOW.to, rows, totals: { rows: rows.length, billedGiB: 0, billedCost: 0 }, truncated: false, truncatedBy: null,
    limit: { maxResultRecords: 100000, maxResponseBytes: 4500000 }, diagnostics: { totalMs: 10, stagesMs: { billingChunks: 5 } }, ...over,
  };
}

test("merging slices equals the whole window: sums add, distinct rows are recounted, text is kept", () => {
  const whole = result([row("a", { executions: 5, billedGiB: 7, billedCost: 3.5 }), row("b", { executions: 2, billedGiB: 1, billedCost: 9 }), row("c", { executions: 1, billedGiB: 2, billedCost: 1 })]);
  const s1 = result([row("a", { executions: 2, billedGiB: 3, billedCost: 1.5 }), row("b", { executions: 2, billedGiB: 1, billedCost: 9 })]);
  const s2 = result([row("a", { executions: 3, billedGiB: 4, billedCost: 2 }), row("c", { executions: 1, billedGiB: 2, billedCost: 1 })]);
  const merged = mergeQueriesBilled([s2, s1], WINDOW);
  assert.deepEqual(merged.rows.map((r) => [r.queryKey, r.executions, r.billedGiB, r.billedCost]), whole.rows.map((r) => [r.queryKey, r.executions, r.billedGiB, r.billedCost]).sort((x, y) => (y[3] as number) - (x[3] as number)));
  assert.equal(merged.totals.rows, 3);
  assert.equal(merged.totals.billedCost, 13.5);
  assert.equal(merged.totals.billedGiB, 10);
  assert.equal(merged.truncatedBy, null);
  assert.deepEqual(merged.diagnostics?.stagesMs, { billingChunks: 10 });
});

test("a row missing its text in one slice takes it from another; a Grail cut is never hidden", () => {
  const merged = mergeQueriesBilled(
    [result([row("a", { queryText: null, textKey: "", table: null })]), result([row("a", { realQueryStatus: "resolved", realQueryCandidateCount: 1, realQueryPreview: "p" })], { truncatedBy: "grail", truncated: true })],
    WINDOW
  );
  assert.equal(merged.rows[0].queryText, "text a");
  assert.equal(merged.rows[0].realQueryCandidateCount, 1);
  assert.equal(merged.truncatedBy, "grail");
  assert.equal(merged.rows[0].executions, 2);
});

// A fake slice call: the rows of a slice are one row per whole day it covers, so any cut of the window sums back to the same figures.
function fakeFetch(log: Slice[], failFor?: (slice: Slice) => boolean) {
  return async (slice: Slice): Promise<QueriesBilledResult> => {
    log.push(slice);
    if (failFor?.(slice)) throw new Error("Execution crashed 541");
    const hours = (Date.parse(slice.to) - Date.parse(slice.from)) / HOUR_MS;
    return result([row("q", { executions: hours, billedGiB: hours, billedCost: hours })]);
  };
}
const splittable = (e: unknown) => /541|crashed/.test((e as Error).message);
const base = (over: object) => ({
  fn: "queriesBilled", window: WINDOW, sliceMs: DAY_MS, minSliceMs: 6 * HOUR_MS, userId: "u1", rateCardSalt: "r1",
  store: createMemorySliceStore(() => NOW), merge: mergeQueriesBilled, isSplittable: splittable, now: () => NOW, ...over,
});

test("a sliced load returns the same figures as one call over the window", async () => {
  const log: Slice[] = [];
  const merged = await loadWindowed<QueriesBilledResult>({ ...base({}), fetchSlice: fakeFetch(log) } as never);
  assert.equal(merged.rows[0].executions, 14 * 24);
  assert.equal(merged.from, WINDOW.from);
  assert.equal(merged.to, WINDOW.to);
  assert.ok(log.length >= 14);
});

test("a second load reads closed slices from the store and fetches only what is new", async () => {
  const store = createMemorySliceStore(() => NOW);
  const first: Slice[] = [];
  await loadWindowed<QueriesBilledResult>({ ...base({ store }), fetchSlice: fakeFetch(first) } as never);
  const second: Slice[] = [];
  const progress: WindowedProgress[] = [];
  const merged = await loadWindowed<QueriesBilledResult>({ ...base({ store }), fetchSlice: fakeFetch(second), onProgress: (p: WindowedProgress) => progress.push(p) } as never);
  assert.equal(merged.rows[0].executions, 14 * 24);
  // Only the slice that ended inside the settle margin (the current day) is fetched again.
  assert.equal(second.length, 1);
  assert.equal(Date.parse(second[0].to), NOW);
  assert.equal(progress[progress.length - 1].done, progress[progress.length - 1].total);
  assert.equal(progress[progress.length - 1].fromStore, first.length - 1);
});

test("a changed rate card or user never reads another's slices", async () => {
  const store = createMemorySliceStore(() => NOW);
  await loadWindowed<QueriesBilledResult>({ ...base({ store }), fetchSlice: fakeFetch([]) } as never);
  for (const change of [{ rateCardSalt: "r2" }, { userId: "u2" }]) {
    const log: Slice[] = [];
    await loadWindowed<QueriesBilledResult>({ ...base({ store, ...change }), fetchSlice: fakeFetch(log) } as never);
    assert.ok(log.length >= 14);
  }
});

test("a slice that fails is cut in half and the load still returns the exact window", async () => {
  const log: Slice[] = [];
  const merged = await loadWindowed<QueriesBilledResult>({
    ...base({}),
    fetchSlice: fakeFetch(log, (s) => Date.parse(s.to) - Date.parse(s.from) > 12 * HOUR_MS),
  } as never);
  assert.equal(merged.rows[0].executions, 14 * 24);
  assert.ok(log.some((s) => Date.parse(s.to) - Date.parse(s.from) <= 12 * HOUR_MS));
});

test("a slice that cannot finish at the floor fails the whole load: no partial window is returned", async () => {
  await assert.rejects(loadWindowed<QueriesBilledResult>({ ...base({}), fetchSlice: fakeFetch([], () => true) } as never), /541/);
  await assert.rejects(
    loadWindowed<QueriesBilledResult>({ ...base({}), fetchSlice: async () => Promise.reject(new Error("permission denied")) } as never),
    /permission/
  );
});

test("once a slice has failed for good, the other slices start no new call and no cut", async () => {
  const log: Slice[] = [];
  const permission = new Error("permission denied");
  const fetchSlice = async (slice: Slice): Promise<QueriesBilledResult> => {
    log.push(slice);
    // The newest slice fails first and cannot be cut; every other one fails a moment later with a cuttable error.
    const newest = Date.parse(slice.to) === NOW;
    await new Promise((resolve) => setTimeout(resolve, newest ? 2 : 6));
    if (newest) throw permission;
    throw new Error("Execution crashed 541");
  };
  await assert.rejects(loadWindowed<QueriesBilledResult>({ ...base({}), fetchSlice } as never), /permission/);
  await new Promise((resolve) => setTimeout(resolve, 30));
  // Every planned slice was started before the failure; none was cut afterwards (each would be two more calls).
  assert.equal(log.length, planSlices(WINDOW.from, WINDOW.to, DAY_MS).length);
});

test("a call still queued when the load fails is told not to start", async () => {
  // One call at a time, like the page's queue: each queued call checks `lost` when its turn comes.
  let chain = Promise.resolve();
  const started: Slice[] = [];
  const fetchSlice = (slice: Slice, lost: AbortSignal): Promise<QueriesBilledResult> => {
    const turn = chain.then(async () => {
      if (lost.aborted) throw new Error("not started");
      started.push(slice);
      await new Promise((resolve) => setTimeout(resolve, 1));
      throw new Error("permission denied");
    });
    chain = turn.then(
      () => undefined,
      () => undefined
    );
    return turn;
  };
  await assert.rejects(loadWindowed<QueriesBilledResult>({ ...base({}), fetchSlice } as never), /permission/);
  await chain;
  assert.equal(started.length, 1);
});

test("the current day is never stored", async () => {
  const store = createMemorySliceStore(() => NOW);
  await loadWindowed<QueriesBilledResult>({ ...base({ store }), fetchSlice: fakeFetch([]) } as never);
  const today = { from: iso(Math.floor(NOW / DAY_MS) * DAY_MS), to: iso(NOW) };
  assert.equal(await store.get(sliceKey({ fn: "queriesBilled", ...today, userId: "u1", rateCardSalt: "r1" })), undefined);
});

test("the store expires old entries and stays bounded; the salt is stable and sensitive", async () => {
  let t = NOW;
  const store = createMemorySliceStore(() => t);
  await store.put("k", 1);
  assert.equal(await store.get("k"), 1);
  t += SLICE_TTL_MS + 1;
  assert.equal(await store.get("k"), undefined);
  for (let i = 0; i < SLICE_MAX_ENTRIES + 5; i++) await store.put(`k${i}`, i);
  assert.equal(await store.get("k0"), undefined);
  assert.equal(await store.get(`k${SLICE_MAX_ENTRIES + 4}`), SLICE_MAX_ENTRIES + 4);
  assert.equal(saltOf({ a: 1 }), saltOf({ a: 1 }));
  assert.notEqual(saltOf({ a: 1 }), saltOf({ a: 2 }));
});

test("unidentified callers fetch each slice without reading or writing persistent storage", async () => {
  const store = {
    get: () => { throw new Error("unexpected cache read"); },
    put: () => { throw new Error("unexpected cache write"); },
  };
  const calls: Slice[] = [];
  const result = await loadWindowed<QueriesBilledResult>({
    ...base({ store, userId: null }), fetchSlice: fakeFetch(calls),
  });
  assert.ok(calls.length > 0);
  assert.equal(result.rows[0].executions, 14 * 24);
});
