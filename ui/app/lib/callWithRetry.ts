// One more try for a call the platform stopped, while a second try can still finish.
//
// A 540 / 541 on a busy tenant is often the queue, not the request: the same call then finishes.
// It is tried once more after a short pause. Not when the first try already ran long (a second
// try that long would only make the customer wait twice as long for the same failure), not for a
// failure that a retry cannot change (bad input, no permission), and not after the caller gave up.

export interface RetryPolicy {
  /** True for a failure a second try can change. */
  isRetryable: (error: unknown) => boolean;
  /** No second try when the first one took longer than this. */
  latestRetryAfterMs: number;
  pauseMs: number;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function callWithRetry<T>(call: () => Promise<T>, policy: RetryPolicy): Promise<T> {
  const now = policy.now ?? Date.now;
  const started = now();
  try {
    return await call();
  } catch (error) {
    if (policy.signal?.aborted || !policy.isRetryable(error) || now() - started > policy.latestRetryAfterMs) throw error;
    await (policy.sleep ?? realSleep)(policy.pauseMs);
    if (policy.signal?.aborted) throw error;
    return call();
  }
}
