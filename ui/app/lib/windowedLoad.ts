// Loads a long window as day-sized slices, one small call each, and returns one complete result (pure of
// browser APIs: the call, the store and the clock are passed in, so the logic is tested directly).
//
// Why: one call over a long window runs into the platform's 120 s limit on a large tenant, and a failure is
// all-or-nothing. As slices, each call is small, a failed slice is cut in half and tried again (down to a
// floor) while the others carry on, a closed slice is read from the store instead of fetched, and the result
// is only returned once every slice is in: never a partial window. A slice that cannot be loaded at the floor
// fails the whole load, so a result is always exact for the window it names.
import type { Slice } from "./windowSlices";
import { halveSlice, isSettled, planSlices } from "./windowSlices";
import type { SliceStore } from "./sliceStore";
import { sliceKey } from "./sliceStore";

export interface WindowedProgress {
  /** Slices loaded (fetched or read from the store) out of the planned total. */
  done: number;
  total: number;
  /** Of `done`, how many came from the store. */
  fromStore: number;
}

export interface WindowedLoadOptions<R> {
  fn: string;
  window: { from: string; to: string };
  /** Slice length; the plan cuts on multiples of it from the UTC epoch. */
  sliceMs: number;
  /** A slice is never halved below this. */
  minSliceMs: number;
  /** Some aggregates can only be combined at UTC midnight. */
  split?: (slice: Slice, minMs: number) => [Slice, Slice] | null;
  userId: string | null;
  rateCardSalt: string;
  store: SliceStore;
  /** `lost` is aborted once the load has failed for good: a call still waiting for its turn should not start. */
  fetchSlice: (slice: Slice, lost: AbortSignal) => Promise<R>;
  /** Called with every slice's result (a halved slice's two halves each count as a result). */
  merge: (results: R[], window: { from: string; to: string }) => R;
  /** Which failures cut a slice in half: those a smaller slice can change. */
  isSplittable: (error: unknown) => boolean;
  onProgress?: (progress: WindowedProgress) => void;
  now?: () => number;
  signal?: AbortSignal;
}

export async function loadWindowed<R>(options: WindowedLoadOptions<R>): Promise<R> {
  const now = options.now ?? Date.now;
  const slices = planSlices(options.window.from, options.window.to, options.sliceMs);
  if (slices.length === 0) return options.merge([], options.window);
  const progress: WindowedProgress = { done: 0, total: slices.length, fromStore: 0 };
  const report = () => options.onProgress?.({ ...progress });
  report();
  // Set once a slice has failed for good: the load is lost, so the other slices start no new call and no cut (calls
  // already running finish; `lost` tells the ones still queued not to start), instead of keeping the tenant and the
  // page's call queue busy for nothing.
  let failed: Error | undefined = undefined;
  const lost = new AbortController();
  const fail = (error: unknown): never => {
    if (failed === undefined) {
      failed = error instanceof Error ? error : new Error(String(error));
      lost.abort();
    }
    throw error;
  };
  /** The failure that lost the load (read through a call: it can change while a slice's call is awaited). */
  const lostTo = (): Error | undefined => failed;

  // Fetches one slice; a splittable failure cuts it in half and loads both halves. A cut slice is not stored as
  // one entry (its halves are the same data); each half is stored on its own if it is settled.
  const loadPiece = async (slice: Slice): Promise<R[]> => {
    if (options.signal?.aborted) throw new Error("Aborted");
    const lostBefore = lostTo();
    if (lostBefore) throw lostBefore;
    try {
      const result = await options.fetchSlice(slice, lost.signal);
      if (options.userId && isSettled(slice, now())) {
        await options.store.put(sliceKey({ fn: options.fn, ...slice, userId: options.userId, rateCardSalt: options.rateCardSalt }), result);
      }
      return [result];
    } catch (error) {
      const lostMeanwhile = lostTo();
      if (lostMeanwhile) throw lostMeanwhile;
      if (!options.isSplittable(error)) return fail(error);
      const halves = (options.split ?? halveSlice)(slice, options.minSliceMs);
      if (!halves) return fail(error);
      const [first, second] = await Promise.all(halves.map(loadPiece));
      return [...first, ...second];
    }
  };

  const loadSlice = async (slice: Slice): Promise<R[]> => {
    if (options.userId && isSettled(slice, now())) {
      const stored = await options.store.get(sliceKey({ fn: options.fn, ...slice, userId: options.userId, rateCardSalt: options.rateCardSalt }));
      if (stored !== undefined) {
        progress.fromStore += 1;
        return [stored as R];
      }
    }
    return loadPiece(slice);
  };

  // Newest slices first: they are the ones a refresh has to fetch, and the likeliest to be slow.
  const ordered = [...slices].reverse();
  const results = await Promise.all(
    ordered.map(async (slice) => {
      const pieces = await loadSlice(slice);
      progress.done += 1;
      report();
      return pieces;
    })
  );
  return options.merge(results.flat(), options.window);
}
