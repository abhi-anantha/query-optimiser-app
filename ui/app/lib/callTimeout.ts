// A ceiling on how long one backend call may take.
//
// The platform stops an app function at 120 s, but a call whose answer never arrives (a dropped
// connection the browser has not noticed, a proxy that holds the request) would otherwise leave
// the page loading forever. Past this ceiling the call is cancelled and fails with a timeout.

/** A little over the platform's own 120 s limit, so a function it stops is reported as its stop, not as ours. */
export const CALL_TIMEOUT_MS = 125_000;

export class CallTimeoutError extends Error {
  constructor(ms: number) {
    // "timed out" is what functionFailure's platform-stop pattern recognises: a call this long is shown as one the
    // platform could not finish.
    super(`The request did not finish within ${Math.round(ms / 1000)} s (timed out).`);
    this.name = "CallTimeoutError";
  }
}

const abortError = () => new DOMException("Aborted", "AbortError");

/** Runs `run` with a signal that is aborted when `parent` aborts or `ms` pass; rejects with CallTimeoutError on the
 * timer and with an AbortError when `parent` aborts. */
export function withCallTimeout<T>(run: (signal: AbortSignal) => Promise<T>, parent: AbortSignal, ms = CALL_TIMEOUT_MS): Promise<T> {
  if (parent.aborted) return Promise.reject(abortError());
  const child = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      parent.removeEventListener("abort", onParentAbort);
      settle();
    };
    const onParentAbort = () => {
      child.abort();
      finish(() => reject(abortError()));
    };
    const timer = setTimeout(() => {
      const error = new CallTimeoutError(ms);
      // Cancels the request underneath, so it does not keep a connection (or a queue slot's work) going.
      child.abort(error);
      finish(() => reject(error));
    }, ms);
    parent.addEventListener("abort", onParentAbort);
    // The call's own result or failure is passed on unchanged (the SDK's errors, fetch's TypeError) by resolving with
    // it; a synchronous throw from `run` arrives the same way.
    const running = new Promise<T>((start) => start(run(child.signal)));
    const settle = () => finish(() => resolve(running));
    running.then(settle, settle);
  });
}
