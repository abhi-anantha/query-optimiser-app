// Per-stage timing for the heavy app functions (Phase 0 of the resilient-loading work).
//
// An app function dies at the platform's 120 s execution limit (HTTP 541) with no record of where
// the time went. Measured on a production tenant, the same call ran 2 to 6 times slower than on
// the dev server, so the stage that matters can only be found by measuring where it runs. Each
// heavy function therefore wraps its stages in a StageTimer and returns the result as
// `diagnostics` (numbers and fixed stage names only: never query text, users or asset names).
//
// The same clock answers "how much of the budget is left" (`elapsedMs`), which the retry in
// api/assetWorkspaceSummary.function.ts uses so a retry can never push a call past the limit.

/** Timing of one call: the total and each named stage, in milliseconds. */
export interface CallDiagnostics {
  /** Wall time from the start of the call to the moment `snapshot()` ran. */
  totalMs: number;
  /** Wall time of each named stage. Stages overlap when they run in parallel, so they need not add up to totalMs. */
  stagesMs: Record<string, number>;
}

export interface StageTimer {
  /** Runs `task`, records its wall time under `label` (also when it throws), and returns its outcome unchanged. */
  time<T>(label: string, task: () => Promise<T>): Promise<T>;
  /** Milliseconds since the timer was created. */
  elapsedMs(): number;
  snapshot(): CallDiagnostics;
}

/** The hard execution limit of an app function (platform runtime), in milliseconds. */
export const FUNCTION_LIMIT_MS = 120_000;

/** When the current call's timer was created (one call per process on the dev server, one per isolate deployed), so code
 * far from the entry point (the query layer) can ask how old the call is without every function passing a clock down. */
let currentCallStartedAt: number | undefined;

/** Milliseconds since the current call's timer was created; 0 when this call has no timer (a small function). */
export function currentCallAgeMs(now: () => number = Date.now): number {
  return currentCallStartedAt === undefined ? 0 : now() - currentCallStartedAt;
}

export function createStageTimer(now: () => number = Date.now): StageTimer {
  const startedAt = now();
  currentCallStartedAt = startedAt;
  const stagesMs: Record<string, number> = {};
  return {
    async time(label, task) {
      const stageStart = now();
      try {
        return await task();
      } finally {
        // The same label used twice (a retry) adds up: the figure is the time spent in that stage.
        stagesMs[label] = (stagesMs[label] ?? 0) + (now() - stageStart);
      }
    },
    elapsedMs: () => now() - startedAt,
    snapshot: () => ({ totalMs: now() - startedAt, stagesMs: { ...stagesMs } }),
  };
}
