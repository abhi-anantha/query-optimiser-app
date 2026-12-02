// The Prioritise summary, loaded automatically in up to two lanes (see laneState.ts for the rules). This hook only
// runs the calls and feeds their outcomes to the reducer; it returns a result shaped like useCachedAppFunction's, so
// every page that reads the shared summary keeps working unchanged, plus which window is on screen and why.

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useCachedAppFunction, type CachedAppFunctionResult } from "./appFunctionCache";
import {
  UPGRADE_NOTICE_MS,
  extendingTarget,
  failedWindows as failedWindowsOf,
  retryingWindows as retryingWindowsOf,
  initialLaneState,
  lanePhase,
  laneReducer,
  lanesInFlight,
  slotRuns,
  switchChoices as switchChoicesOf,
  type LaneEvent,
  type LanePhase,
  type LaneRun,
  type LaneState,
} from "./laneState";
import { isNetworkError } from "./functionFailure";
import { createBrowserPaceStore, pickLanes, recordObservation, rungsFor, type PaceStore, type WindowRung } from "./windowPlan";
import type { AssetWorkspaceSummaryResult } from "../types/assetWorkspace";

export const PACE_SCOPE = "summary";
const FUNCTION_NAME = "assetWorkspaceSummary";
/** The key an idle slot subscribes to: never requested (the slot is disabled). */
const IDLE_DATA = { idle: true };

export interface SummaryLanesInput {
  requested: { from: string; to: string; selector: { from: string; to: string } };
  /** The summary is wanted at all. */
  enabled: boolean;
  /** Two lanes may run (the new view's Prioritise tab is open); otherwise only the plan's first lane. */
  multiLane: boolean;
  /** Do not swap the shown window for a longer one now; the swap is applied when this clears. */
  hold: boolean;
}

export interface SummaryLanes {
  /** The SHOWN window's data, in useCachedAppFunction's shape. */
  result: CachedAppFunctionResult<AssetWorkspaceSummaryResult>;
  shown: WindowRung | null;
  target: WindowRung;
  phase: LanePhase;
  lanesInFlight: WindowRung[];
  /** The longer window offered while the shorter one stays on screen (phase "ready"), else null. */
  ready: WindowRung | null;
  /** The longer window phase "extending" waits for (still loading, or finished and held), else null. */
  extendingTo: WindowRung | null;
  /** True for a few seconds after a longer window replaced the shown one (automatically or on acceptUpgrade). */
  justUpgraded: boolean;
  /** Show the offered longer window (the status line's button). */
  acceptUpgrade: () => void;
  /** Keep the shown window: the longer one is no longer swapped in, only offered if it still finishes. */
  stopExtending: () => void;
  /** Load the longer window again (after stopExtending, or after it failed). */
  loadLonger: () => void;
  /** Forget everything and plan again. */
  retry: () => void;
  /** With nothing on screen and something loading: up to two shorter windows the user may switch to, else []. */
  switchChoices: Array<{ id: string; label: string }>;
  /** Drop what is loading and load this shorter window instead (one of switchChoices). */
  switchTo: (id: string) => void;
  /** Labels of the windows that did not finish for this request, in the order they ended. */
  failedWindows: string[];
  /** With nothing on screen: labels of the windows whose automatic retry is waiting to start (a few seconds), else []. */
  retrying: string[];
}

type Summary = AssetWorkspaceSummaryResult;
type Lane = CachedAppFunctionResult<Summary>;

/** What a slot has seen of its current run. */
interface Seen {
  token: string | null;
  sawLoading: boolean;
  startedAt: number | undefined;
  reportedData: unknown;
  reportedError: unknown;
  refetchedIncomplete: boolean;
  forcedStarted: boolean;
}

const freshSeen = (token: string | null): Seen => ({
  token,
  sawLoading: false,
  startedAt: undefined,
  reportedData: undefined,
  reportedError: undefined,
  refetchedIncomplete: false,
  forcedStarted: false,
});

const requestKeyOf = (r: { from: string; to: string }) => `${r.from}|${r.to}`;

/** Feeds one slot's call outcomes to the reducer. */
function useSlotReporter(
  run: LaneRun | null,
  lane: Lane,
  enabled: boolean,
  dispatch: (event: LaneEvent<Summary>) => void
): void {
  const seen = useRef<Seen>(freshSeen(null));
  // A forced run (refresh, automatic retry) makes its own request; its slot is disabled so the cache does not start a
  // second one beside it.
  useEffect(() => {
    if (!run || run.status !== "running" || !run.forced || !enabled) return;
    if (seen.current.token !== run.token) seen.current = freshSeen(run.token);
    if (seen.current.forcedStarted) return;
    seen.current.forcedStarted = true;
    void lane.refetch();
    // `lane.refetch` is bound to the run's window, which the token fixes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.token, run?.status, enabled]);

  useEffect(() => {
    if (!run || (run.status !== "running" && run.status !== "ok" && run.status !== "notFinished")) return;
    if (seen.current.token !== run.token) seen.current = freshSeen(run.token);
    const s = seen.current;
    if (lane.status === "loading") {
      s.sawLoading = true;
      if (lane.startedAt !== undefined) s.startedAt = lane.startedAt;
      return;
    }
    const seconds = s.sawLoading && s.startedAt !== undefined ? (Date.now() - s.startedAt) / 1000 : null;
    if (lane.status === "success" && lane.data && lane.data !== s.reportedData) {
      // A forced run ignores what was cached before its own request.
      if (run.forced && !s.sawLoading) return;
      if (lane.data.incomplete && !s.sawLoading) {
        // A cached incomplete answer is never trusted: ask once more before counting it.
        if (!s.refetchedIncomplete && enabled) {
          s.refetchedIncomplete = true;
          void lane.refetch();
        }
        if (s.refetchedIncomplete) return;
      }
      s.reportedData = lane.data;
      if (lane.data.incomplete) {
        dispatch({ type: "finished", token: run.token, ok: false, incomplete: true, seconds, nowMs: Date.now() });
      } else {
        dispatch({ type: "finished", token: run.token, ok: true, data: lane.data, seconds, nowMs: Date.now() });
      }
      return;
    }
    // An error is counted only for a request this run saw running (a stored one is a previous attempt's).
    if (lane.status === "error" && lane.error && lane.error !== s.reportedError && s.sawLoading) {
      s.reportedError = lane.error;
      dispatch({ type: "finished", token: run.token, ok: false, incomplete: false, network: isNetworkError(lane.error), error: lane.error, seconds, nowMs: Date.now() });
    }
  }, [run, lane.status, lane.data, lane.error, lane.startedAt, enabled, dispatch, lane]);
}

export function useSummaryLanes({ requested, enabled, multiLane, hold }: SummaryLanesInput): SummaryLanes {
  const storeRef = useRef<PaceStore | null>(null);
  const store = () => (storeRef.current ??= createBrowserPaceStore());
  const [state, dispatch] = useReducer(
    laneReducer as (s: LaneState<Summary>, e: LaneEvent<Summary>) => LaneState<Summary>,
    undefined,
    () => initialLaneState<Summary>()
  );
  const requestKey = requestKeyOf(requested);
  // Before the plan for a new requested window is in, the old window's state is not reported.
  const current = state.requestKey === requestKey;

  const latest = useRef({ requested, multiLane, hold });
  latest.current = { requested, multiLane, hold };

  // Plan when the summary is wanted and the state is not for this requested window (first use, a new window, Retry).
  useEffect(() => {
    if (!enabled || current) return;
    const now = new Date();
    const rungs = rungsFor(latest.current.requested, now);
    const plan = pickLanes(rungs, store().read(PACE_SCOPE), now.getTime());
    dispatch({ type: "plan", requestKey, rungs, plan, nowMs: now.getTime(), multiLane: latest.current.multiLane, hold: latest.current.hold });
  }, [enabled, current, requestKey]);

  useEffect(() => {
    dispatch({ type: "inputs", hold, multiLane, nowMs: Date.now() });
  }, [hold, multiLane]);

  // Start each waiting run when its delay has passed.
  useEffect(() => {
    const timers = state.runs
      .filter((r) => r.status === "waiting")
      .map((r) => setTimeout(() => dispatch({ type: "due", token: r.token, nowMs: Date.now() }), Math.max(0, r.startAtMs - Date.now())));
    return () => timers.forEach(clearTimeout);
  }, [state.runs]);

  // Record each observation once.
  const recordedSeq = useRef(0);
  useEffect(() => {
    for (const entry of state.outbox) {
      if (entry.seq <= recordedSeq.current) continue;
      recordedSeq.current = entry.seq;
      recordObservation(store(), PACE_SCOPE, entry.observation);
    }
  }, [state.outbox]);

  const [run0, run1] = current ? slotRuns(state) : [null, null];
  const slotData = (run: LaneRun | null) => (run ? { from: run.rung.from, to: run.rung.to } : IDLE_DATA);
  const slotEnabled = (run: LaneRun | null) => enabled && !!run && run.status === "running" && !run.forced;
  // Two fixed instances (hooks are unconditional); each follows its slot's current run.
  const lane0 = useCachedAppFunction<Summary>({ name: FUNCTION_NAME, data: slotData(run0) }, { enabled: slotEnabled(run0) });
  const lane1 = useCachedAppFunction<Summary>({ name: FUNCTION_NAME, data: slotData(run1) }, { enabled: slotEnabled(run1) });
  useSlotReporter(run0, lane0, enabled, dispatch);
  useSlotReporter(run1, lane1, enabled, dispatch);

  // justUpgraded: on for UPGRADE_NOTICE_MS after each automatic upgrade.
  const [justUpgraded, setJustUpgraded] = useState(false);
  const firstUpgrades = useRef(state.upgrades);
  useEffect(() => {
    if (state.upgrades === firstUpgrades.current) return;
    setJustUpgraded(true);
    const timer = setTimeout(() => setJustUpgraded(false), UPGRADE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [state.upgrades]);

  const view = current ? state : null;
  const shown = view?.shown ?? null;
  const phase: LanePhase = view ? lanePhase(view) : "loading";
  const inFlight = useMemo(() => (view ? lanesInFlight(view) : []), [view]);
  const target = useMemo<WindowRung>(
    () =>
      view?.rungs[0] ?? {
        id: "requested",
        label: "the requested window",
        from: requested.from,
        to: requested.to,
        selector: { ...requested.selector },
        spanMs: Date.parse(requested.to) - Date.parse(requested.from),
      },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view?.rungs, requestKey]
  );

  const ready = phase === "ready" ? view?.ready?.rung ?? null : null;
  // While stopped, the window the user kept the shorter one over: the longest of the held finished one and the runs still going.
  const stoppedTo = phase === "stopped" && view ? [view.ready?.rung ?? null, extendingTarget(view)].reduce<WindowRung | null>((best, r) => (r && (!best || r.spanMs > best.spanMs) ? r : best), null) : null;
  const extendingTo = phase === "extending" && view ? extendingTarget(view) : stoppedTo;
  const retry = useCallback(() => dispatch({ type: "reset" }), []);
  const stopExtending = useCallback(() => dispatch({ type: "stop" }), []);
  const loadLonger = useCallback(() => dispatch({ type: "load", nowMs: Date.now() }), []);
  const acceptUpgrade = useCallback(() => dispatch({ type: "accept", nowMs: Date.now() }), []);
  const switchTo = useCallback((id: string) => dispatch({ type: "switch", rungId: id, nowMs: Date.now() }), []);
  const switchChoices = useMemo(() => (view ? switchChoicesOf(view).map((r) => ({ id: r.id, label: r.label })) : []), [view]);
  const failedWindows = useMemo(() => (view ? failedWindowsOf(view).map((r) => r.label) : []), [view]);
  const retrying = useMemo(() => (view ? retryingWindowsOf(view).map((r) => r.label) : []), [view]);
  const hasShown = !!shown;
  const refetch = useCallback(() => {
    dispatch(hasShown ? { type: "refresh", nowMs: Date.now() } : { type: "reset" });
    return Promise.resolve<Summary | undefined>(undefined);
  }, [hasShown]);

  const loading = enabled && !shown && phase === "loading";
  const failure = phase === "failed" ? view?.lastFailure ?? null : null;
  const startedAts = [run0?.status === "running" ? lane0.startedAt : undefined, run1?.status === "running" ? lane1.startedAt : undefined].filter(
    (t): t is number => t !== undefined
  );
  const startedAt = loading && startedAts.length > 0 ? Math.min(...startedAts) : undefined;

  const result = useMemo<CachedAppFunctionResult<Summary>>(
    () => ({
      data: shown?.data,
      error: failure?.error,
      isError: !!failure,
      isLoading: loading,
      isSuccess: !!shown,
      status: shown ? "success" : failure ? "error" : loading ? "loading" : "not-requested",
      refetch,
      startedAt,
      progress: undefined,
    }),
    [shown, failure, loading, refetch, startedAt]
  );

  return {
    result,
    shown: shown?.rung ?? null,
    target,
    phase,
    lanesInFlight: inFlight,
    ready,
    extendingTo,
    justUpgraded,
    acceptUpgrade,
    stopExtending,
    loadLonger,
    retry,
    switchChoices,
    switchTo,
    failedWindows,
    retrying,
  };
}
