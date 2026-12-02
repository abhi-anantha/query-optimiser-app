import { InvalidInputError } from "./inputValidation";
import { isCeilingFailure } from "./adaptiveSlices";
import { FUNCTION_LIMIT_MS, type StageTimer } from "./stageTimer";

/** A stage that failed is tried once more only while the retry still fits in the function's time limit: a call is
 * killed outright (HTTP 541) at 120 s, which is worse than the incomplete result a failed stage gives. Started by
 * 45 s, a retry of one stage (the slowest took about 60 s when run alone on a large tenant) is not guaranteed to
 * finish, so the deadline is a judgement and not a proof; the stage timings returned as `diagnostics` are there to
 * tune it. */
export const RETRY_LATEST_START_MS = 45_000;
export const RETRY_PAUSE_MS = 750;

/** Runs `task` as a timed stage of `timer`, once more if it failed in a way a retry can change. Not retried: bad input
 * (the caller's to fix), a failure past the deadline, and a Grail ceiling failure (the query layer has already tried
 * it again, or cut its window, before it got here: a third try would only repeat the wait). */
export async function retriedOnce<T>(
  timer: StageTimer,
  label: string,
  task: () => Promise<T>,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): Promise<T> {
  return timer.time(label, async () => {
    try {
      return await task();
    } catch (err) {
      if (err instanceof InvalidInputError || isCeilingFailure(err) || timer.elapsedMs() > RETRY_LATEST_START_MS) throw err;
      await pause(RETRY_PAUSE_MS);
      return task();
    }
  });
}

/** A stage is given up on this long before the platform's limit, so the call can still return what it has. */
export const DEADLINE_MARGIN_MS = 12_000;

/** Thrown for a stage still running when the call's deadline came. */
export class StageDeadlineError extends Error {
  constructor(label: string) {
    super(`Stage ${label} did not finish before the call's deadline`);
    this.name = "StageDeadlineError";
  }
}

/** Resolves like `stage`, or rejects with StageDeadlineError once the call is DEADLINE_MARGIN_MS from the platform's
 * limit. The stage keeps running unobserved; the call returns without it, as an incomplete result the page reports
 * and can retry, instead of being killed (HTTP 541) with nothing. */
export function withDeadline<T>(timer: StageTimer, label: string, stage: Promise<T>): Promise<T> {
  const remaining = Math.max(0, FUNCTION_LIMIT_MS - DEADLINE_MARGIN_MS - timer.elapsedMs());
  return new Promise<T>((resolve, reject) => {
    const handle = setTimeout(() => reject(new StageDeadlineError(label)), remaining);
    stage.then(
      (value) => {
        clearTimeout(handle);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(handle);
        reject(error instanceof Error ? error : new Error("Stage failed"));
      }
    );
  });
}
