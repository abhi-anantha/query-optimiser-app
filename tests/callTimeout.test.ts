import test from "node:test";
import assert from "node:assert/strict";
import { withCallTimeout, CallTimeoutError, CALL_TIMEOUT_MS } from "../ui/app/lib/callTimeout";
import { callWithRetry } from "../ui/app/lib/callWithRetry";
import { describeFunctionFailure } from "../ui/app/lib/functionFailure";

const never = () => new Promise<never>(() => {});

test("withCallTimeout passes a result through and leaves no timer behind", async () => {
  const started = Date.now();
  // A long ceiling with a fast call: the test ends at once only if the timer was cleared.
  assert.equal(await withCallTimeout(async () => 7, new AbortController().signal, 60_000), 7);
  await assert.rejects(withCallTimeout(async () => Promise.reject(new Error("boom")), new AbortController().signal, 60_000), /boom/);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(CALL_TIMEOUT_MS, 125_000);
});

test("withCallTimeout fails a call that does not answer in time and cancels it", async () => {
  let seen: AbortSignal | undefined;
  const error = await withCallTimeout((signal) => ((seen = signal), never()), new AbortController().signal, 20).catch((e: unknown) => e);
  assert.ok(error instanceof CallTimeoutError);
  assert.equal(error.name, "CallTimeoutError");
  assert.equal(error.message, "The request did not finish within 0 s (timed out).");
  assert.equal(new CallTimeoutError(125_000).message, "The request did not finish within 125 s (timed out).");
  assert.equal(seen?.aborted, true);
});

test("withCallTimeout rejects with an AbortError when the caller gives up, and cancels the call", async () => {
  const parent = new AbortController();
  let seen: AbortSignal | undefined;
  const pending = withCallTimeout((signal) => ((seen = signal), never()), parent.signal, 60_000);
  parent.abort();
  const error = await pending.catch((e: unknown) => e);
  assert.ok(error instanceof DOMException);
  assert.equal(error.name, "AbortError");
  assert.equal(seen?.aborted, true);
});

test("withCallTimeout does not start a call whose caller already gave up", async () => {
  const parent = new AbortController();
  parent.abort();
  let calls = 0;
  const error = await withCallTimeout(async () => (calls++, 1), parent.signal, 60_000).catch((e: unknown) => e);
  assert.equal((error as DOMException).name, "AbortError");
  assert.equal(calls, 0);
});

test("a call that timed out is not tried a second time", async () => {
  // The retry policy appFunctionCache uses: a timeout is a platform stop, but it returns after the 45 s cut-off.
  let t = 0;
  let calls = 0;
  const isPlatformStop = (e: unknown) => describeFunctionFailure(e as Error, "").stoppedByPlatform;
  await assert.rejects(
    callWithRetry(
      async () => {
        calls++;
        t += CALL_TIMEOUT_MS;
        throw new CallTimeoutError(CALL_TIMEOUT_MS);
      },
      { isRetryable: isPlatformStop, latestRetryAfterMs: 45_000, pauseMs: 0, now: () => t, sleep: async () => {} }
    ),
    CallTimeoutError
  );
  assert.equal(calls, 1);
});
