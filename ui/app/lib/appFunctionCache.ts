import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { functions } from "@dynatrace-sdk/app-utils";
import { getCurrentUserDetails } from "@dynatrace-sdk/app-environment";
import { createScheduler } from "./callScheduler";
import { callWithRetry } from "./callWithRetry";
import { withCallTimeout } from "./callTimeout";
import { describeFunctionFailure } from "./functionFailure";
import { loadTrendBaseline } from "./loadTrendBaseline";
import type { TrendByBucketResponse, QueryDailyTrendRow } from "../types/overview";
import { mergeQueriesBilled } from "./mergeQueriesBilled";
import { createBrowserSliceStore, saltOf } from "./sliceStore";
import { DAY_MS, HOUR_MS } from "./windowSlices";
import { loadWithInterim, type LoadWindow } from "./interimLoad";
import { loadWindowed, type WindowedProgress } from "./windowedLoad";
import type { QueriesBilledResult } from "../types/queriesBilled";

// Q20 P5 — a session-wide, in-memory cache for App Function results, keyed by
// `{functionName, JSON(data)}` (so a `{from, to}` timeframe is part of the key).
//
// Why this exists: Strato's `Tabs` unmounts every non-selected tab panel, and
// `useAppFunction` (@dynatrace-sdk/react-hooks) keeps its result in per-instance React
// state only — so every tab switch re-ran every App Function on that tab, and two tabs
// asking for the same function (the 5 finding types on Recommendations and Query
// Inventory) each ran it separately. With this cache, a remounted tab reads the result
// it already has for the same timeframe, and two hook instances with the same key share
// one request (an in-flight request is shared, not duplicated).
//
// The returned object mirrors the fields of `useAppFunction`'s own return value that
// this app uses (data/error/isError/isLoading/isSuccess/status/refetch), with the same
// loading semantics: data is cleared while a (re)fetch is in flight, exactly like
// react-hooks' default `setLoading`.

export type CachedStatus = "not-requested" | "loading" | "success" | "error";

export interface CachedAppFunctionResult<T> {
  data: T | undefined;
  error: Error | undefined;
  isError: boolean;
  isLoading: boolean;
  isSuccess: boolean;
  status: CachedStatus;
  /** Forces a new request for the current key (all hook instances sharing it update). */
  refetch: () => Promise<T | undefined>;
  /** When the request in flight started (ms since epoch); undefined when nothing is loading. */
  startedAt: number | undefined;
  /** Slices loaded so far, for a call that loads a long window slice by slice (of the load in flight: the interim
   * window's, then the requested one's). */
  progress: WindowedProgress | undefined;
  /** A complete result for a shorter, newer window (the last 7 days), delivered while the requested window loads; kept
   * while it loads and when it fails, and gone once `data` is in. Only the billed-queries call sets it. */
  interim?: { data: T; window: LoadWindow };
}

interface Snapshot {
  status: CachedStatus;
  data: unknown;
  error: Error | undefined;
  startedAt?: number;
  progress?: WindowedProgress;
  interim?: { data: unknown; window: LoadWindow };
}

interface Entry {
  snapshot: Snapshot;
  /** Set by invalidateAppFunctionCache — the next hook that mounts on this key refetches. */
  stale: boolean;
  promise: Promise<unknown> | undefined;
  controller: AbortController | undefined;
  listeners: Set<() => void>;
}

const NOT_REQUESTED: Snapshot = { status: "not-requested", data: undefined, error: undefined };
const LOADING: Snapshot = { status: "loading", data: undefined, error: undefined };

// Bounded so switching through many timeframes in one session cannot grow memory
// without limit; only entries nobody is currently subscribed to are evicted (oldest first).
const MAX_ENTRIES = 120;
const cache = new Map<string, Entry>();

function getEntry(key: string): Entry {
  let entry = cache.get(key);
  if (!entry) {
    entry = { snapshot: NOT_REQUESTED, stale: false, promise: undefined, controller: undefined, listeners: new Set() };
    cache.set(key, entry);
    evict();
  }
  return entry;
}

function evict() {
  if (cache.size <= MAX_ENTRIES) return;
  for (const [key, entry] of cache) {
    if (cache.size <= MAX_ENTRIES) break;
    if (entry.listeners.size === 0 && entry.snapshot.status !== "loading") cache.delete(key);
  }
}

function setSnapshot(entry: Entry, snapshot: Snapshot) {
  entry.snapshot = snapshot;
  for (const listener of entry.listeners) listener();
}

// How this page calls the backend. Reads that run Grail queries go through one shared queue of a few
// calls at a time (the platform limits a user's parallel Grail requests, and calls beyond it only wait
// inside Grail until they are dropped); a call the platform stops early gets one more try; and the
// billed-queries call, which grows with the window, is loaded in slices (see windowedLoad.ts).
const HEAVY_CALL_LIMIT = 3;
const heavyCalls = createScheduler(HEAVY_CALL_LIMIT);
/** A second try is worth making only if the first one came back early enough to leave room for it. */
const RETRY_LATEST_AFTER_MS = 45_000;
const RETRY_PAUSE_MS = 1_500;

const isHeavyCall = (name: string) => !/^get|^queryTextByKey$|^documentAccess$/.test(name);
const isPlatformStop = (error: unknown) => describeFunctionFailure(error as Error | undefined, "").stoppedByPlatform;

// The timer starts here, inside the queue slot, so waiting for a turn does not count against it. A timeout returns
// long after RETRY_LATEST_AFTER_MS, so callWithRetry does not try it again.
function callOnce(name: string, data: unknown, signal: AbortSignal): Promise<unknown> {
  return withCallTimeout(async (callSignal) => {
    const response = await functions.call(name, { data, abortSignal: callSignal });
    return response.json() as Promise<unknown>;
  }, signal);
}

/** `lost`: aborted when the caller no longer needs this call (a sliced load already failed); a call still waiting for
 * its turn in the queue then does not start. One already running is not stopped. */
function callFunction(name: string, data: unknown, signal: AbortSignal, lost?: AbortSignal): Promise<unknown> {
  const attempt = () =>
    lost?.aborted
      ? Promise.reject(new DOMException("Aborted", "AbortError"))
      : callWithRetry(() => callOnce(name, data, signal), {
          isRetryable: isPlatformStop,
          latestRetryAfterMs: RETRY_LATEST_AFTER_MS,
          pauseMs: RETRY_PAUSE_MS,
          signal,
        });
  return isHeavyCall(name) ? heavyCalls.run(attempt) : attempt();
}

/** Billed queries over a window, loaded as 2-day slices (closed ones are read from the browser's store). Measured
 * live at 14 days with 3 calls at a time: one call 18 s; 1-day slices 40 s (each call re-reads the query sources);
 * 2-day slices 24 s; 3-day slices 19 s. Two days keeps every call far inside the 120 s limit and re-fetches at most
 * two partial slices on a refresh. The merged slices equal the single call exactly (rows, executions, GiB, cost). */
const SLICE_MS = 2 * DAY_MS;
const MIN_SLICE_MS = 6 * HOUR_MS;
const sliceStore = createBrowserSliceStore();

function currentUserId(): string | null {
  try {
    const id = getCurrentUserDetails().id?.trim();
    return id && id !== "dt.missing.user.id" ? id : null;
  } catch {
    return null;
  }
}

/** The last 7 days are loaded first and delivered through `onInterim` (an exact view of that window), then the window
 * asked for (interimLoad.ts); the closed slices the first load stored are read back by the second. */
async function callQueriesBilled(
  data: unknown,
  signal: AbortSignal,
  onProgress: (p: WindowedProgress) => void,
  onInterim: (result: unknown, window: LoadWindow) => void
): Promise<unknown> {
  const window = data as { from?: string; to?: string };
  // Not a window this loader can cut (bad input): the backend answers it as before, and says why.
  if (typeof window?.from !== "string" || typeof window?.to !== "string") return callFunction("queriesBilled", data, signal);
  const rateCard = (await callFunction("getRateCard", {}, signal)) as { rates?: unknown; updatedAt?: unknown; source?: unknown } | undefined;
  const userId = currentUserId();
  const rateCardSalt = saltOf({ rates: rateCard?.rates, updatedAt: rateCard?.updatedAt, source: rateCard?.source });
  return loadWithInterim<QueriesBilledResult, WindowedProgress>({
    window: { from: window.from, to: window.to },
    loadWindow: (w, onWindowProgress) =>
      loadWindowed<QueriesBilledResult>({
        fn: "queriesBilled",
        window: w,
        sliceMs: SLICE_MS,
        minSliceMs: MIN_SLICE_MS,
        userId,
        rateCardSalt,
        store: sliceStore,
        fetchSlice: (slice, lost) => callFunction("queriesBilled", slice, signal, lost) as Promise<QueriesBilledResult>,
        merge: mergeQueriesBilled,
        isSplittable: isPlatformStop,
        onProgress: onWindowProgress,
        signal,
      }),
    onInterim,
    onProgress,
    signal,
  });
}

function startFetch(key: string, name: string, data: unknown): Promise<unknown> {
  const entry = getEntry(key);
  entry.controller?.abort();
  const controller = new AbortController();
  entry.controller = controller;
  // A retry after a failure keeps the interim that was on screen (same key, so same window) until a new one is in;
  // a refetch after an invalidation does not (its figures may be priced with the old rate card).
  let interim = entry.snapshot.status === "error" && !entry.stale ? entry.snapshot.interim : undefined;
  let progress: WindowedProgress | undefined;
  entry.stale = false;
  const startedAt = Date.now();
  const loadingSnapshot = (): Snapshot => ({ status: "loading", data: undefined, error: undefined, startedAt, progress, interim });
  const onProgress = (next: WindowedProgress) => {
    progress = next;
    if (entry.promise === promise) setSnapshot(entry, loadingSnapshot());
  };
  const onInterim = (result: unknown, window: LoadWindow) => {
    interim = { data: result, window };
    if (entry.promise === promise) setSnapshot(entry, loadingSnapshot());
  };
  const fetchResult = (): Promise<unknown> => {
    if (name === "queriesBilled") return callQueriesBilled(data, controller.signal, onProgress, onInterim);
    if (name === "overviewComparisonTrend") {
      return loadTrendBaseline(data as LoadWindow,
        (slice, lost) => callFunction("overviewTrendByBucket", slice, controller.signal, lost) as Promise<TrendByBucketResponse>,
        (slice, lost) => callFunction("overviewQueryDailyTrend", slice, controller.signal, lost) as Promise<QueryDailyTrendRow[]>,
        sliceStore, controller.signal, isPlatformStop, onProgress);
    }
    return callFunction(name, data, controller.signal);
  };
  // A windowed load reports its initial progress synchronously.
  const promise = Promise.resolve().then(fetchResult);
  entry.promise = promise;
  setSnapshot(entry, loadingSnapshot());
  promise.then(
    (result) => {
      if (entry.promise !== promise) return;
      entry.promise = undefined;
      entry.controller = undefined;
      setSnapshot(entry, { status: "success", data: result, error: undefined });
    },
    (error: unknown) => {
      if (entry.promise !== promise) return;
      entry.promise = undefined;
      entry.controller = undefined;
      setSnapshot(entry, {
        status: "error",
        data: undefined,
        error: error instanceof Error ? error : new Error(String(error)),
        interim,
      });
    }
  );
  return promise;
}

/**
 * Marks every cached result stale (optionally except some function names): hooks that
 * are mounted keep showing what they have, and the next hook that mounts on a stale key
 * refetches it. Used after a rate-card save/reset, since cost figures change without
 * the timeframe changing.
 */
export function invalidateAppFunctionCache(options: { except?: string[] } = {}) {
  const except = new Set(options.except ?? []);
  for (const [key, entry] of cache) {
    const name = key.slice(0, key.indexOf("|"));
    if (!except.has(name)) entry.stale = true;
  }
}

/**
 * Cached replacement for `useAppFunction({ name, data })`. `enabled: false` behaves like
 * `autoFetch: false` + `autoFetchOnUpdate: false` (no request until enabled or until
 * `refetch()` is called).
 */
export function useCachedAppFunction<T>(
  { name, data }: { name: string; data: unknown },
  options: { enabled?: boolean } = {}
): CachedAppFunctionResult<T> {
  const enabled = options.enabled ?? true;
  const dataJson = JSON.stringify(data ?? {});
  const key = `${name}|${dataJson}`;

  const subscribe = useCallback(
    (listener: () => void) => {
      const entry = getEntry(key);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
      };
    },
    [key]
  );
  const getSnapshot = useCallback(() => cache.get(key)?.snapshot ?? NOT_REQUESTED, [key]);
  const stored = useSyncExternalStore(subscribe, getSnapshot);

  // Start (or restart) a request when this key has nothing usable: never requested,
  // marked stale by an invalidation, or a previous error (a remount retried an error
  // before this cache existed, so it still does).
  const needsFetch =
    enabled &&
    (stored.status === "not-requested" ||
      stored.status === "error" ||
      (cache.get(key)?.stale === true && stored.status !== "loading"));
  // The key a request was last started for by this hook: a stored error for a key not yet retried here is the
  // PREVIOUS attempt's, and is reported as loading for the render before the retry starts (otherwise a caller that
  // reacts to errors sees the old one the moment the key comes back, before anything has been retried).
  const attemptedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const entry = getEntry(key);
    const status = entry.snapshot.status;
    attemptedKey.current = key;
    if (status === "not-requested" || status === "error" || (entry.stale && status !== "loading")) {
      void startFetch(key, name, JSON.parse(dataJson));
    }
    // `name`/`dataJson` are fully captured by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);

  // Same as useAppFunction with autoFetch: report "loading" on the very first render of
  // a request that is about to start, rather than a one-frame "nothing requested" state.
  // (An interim already on screen stays on screen through that render, as it does through the retry itself.)
  const reportLoading = needsFetch && (stored.status === "not-requested" || (stored.status === "error" && attemptedKey.current !== key));
  const keepInterim = !!stored.interim && cache.get(key)?.stale !== true;
  const snapshot = useMemo(
    () => (reportLoading ? (keepInterim ? { ...LOADING, interim: stored.interim } : LOADING) : stored),
    [reportLoading, keepInterim, stored]
  );

  const refetch = useCallback(
    () => startFetch(key, name, JSON.parse(dataJson)) as Promise<T | undefined>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key]
  );

  return useMemo(
    () => ({
      data: snapshot.data as T | undefined,
      error: snapshot.error,
      isError: !!snapshot.error,
      isLoading: snapshot.status === "loading",
      isSuccess: snapshot.status === "success" && !!snapshot.data,
      status: snapshot.status,
      refetch,
      startedAt: snapshot.startedAt,
      progress: snapshot.progress,
      interim: snapshot.interim as { data: T; window: LoadWindow } | undefined,
    }),
    [snapshot, refetch]
  );
}

