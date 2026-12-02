import test from "node:test";
import assert from "node:assert/strict";
import { quadrantViewState } from "../ui/app/lib/quadrantViewState";
import { describeFunctionFailure } from "../ui/app/lib/functionFailure";
import { createStageTimer } from "../api/lib/stageTimer";

test("quadrantViewState never reports a failed pricing as a data problem", () => {
  const base = { hasError: false, hasData: true, incomplete: false, degenerate: false };
  assert.equal(quadrantViewState({ ...base, hasError: true }), "error");
  assert.equal(quadrantViewState({ ...base, hasData: false }), "loading");
  assert.equal(quadrantViewState({ ...base, degenerate: true }), "degenerate");
  assert.equal(quadrantViewState({ ...base, degenerate: true, incomplete: true }), "incomplete");
  assert.equal(quadrantViewState({ ...base, incomplete: true }), "ready");
  assert.equal(quadrantViewState(base), "ready");
});

test("describeFunctionFailure words a platform stop plainly and leaves other errors as they are", () => {
  for (const msg of ["Request failed with status 541", "Execution crashed", "Runtime Error occurred", "code 540 UNCAUGHT_EXCEPTION", "Query timed out"]) {
    assert.equal(describeFunctionFailure(new Error(msg), "x").stoppedByPlatform, true, msg);
  }
  assert.equal(describeFunctionFailure(Object.assign(new Error("boom"), { status: 541 }), "x").stoppedByPlatform, true);
  // What @dynatrace-sdk/app-utils functions.call throws for a non-2xx answer: the status is only on the cause (the Response).
  for (const status of [540, 541]) {
    const sdkError = new Error("Function assetWorkspaceSummary has failed", { cause: { status, ok: false } });
    assert.equal(describeFunctionFailure(sdkError, "x").stoppedByPlatform, true, String(status));
  }
  assert.equal(describeFunctionFailure(new Error("Function x has failed", { cause: { status: 400 } }), "x").stoppedByPlatform, false);
  assert.equal(describeFunctionFailure(new Error("Execution crashed"), "the Quadrant").title, "The Quadrant could not be finished");
  const other = describeFunctionFailure(new Error("Invalid timeframe"), "the Quadrant");
  assert.equal(other.stoppedByPlatform, false);
  assert.equal(other.title, "Failed to load the Quadrant");
});

test("createStageTimer records wall time, also for a stage that throws, and adds repeated labels", async () => {
  let t = 0;
  const timer = createStageTimer(() => t);
  await timer.time("a", async () => void (t += 100));
  await assert.rejects(timer.time("b", async () => ((t += 50), Promise.reject(new Error("x")))));
  await timer.time("a", async () => void (t += 25));
  assert.deepEqual(timer.snapshot().stagesMs, { a: 125, b: 50 });
  assert.equal(timer.snapshot().totalMs, 175);
});

import { InvalidInputError } from "../api/lib/inputValidation";
import { retriedOnce, RETRY_LATEST_START_MS } from "../api/lib/stageRetry";

test("retriedOnce tries a failed stage once more, but not bad input, a Grail ceiling failure, or past the deadline", async () => {
  const noPause = async () => {};
  let t = 0;
  const timer = () => createStageTimer(() => t);
  let calls = 0;
  const value = await retriedOnce(timer(), "s", async () => (++calls === 1 ? Promise.reject(new Error("boom")) : "ok"), noPause);
  assert.equal(value, "ok");
  assert.equal(calls, 2);

  for (const err of [new InvalidInputError("bad"), new Error("Query failed (state RUNNING, no request token)")]) {
    calls = 0;
    await assert.rejects(retriedOnce(timer(), "s", async () => (calls++, Promise.reject(err)), noPause));
    assert.equal(calls, 1);
  }

  calls = 0;
  const late = createStageTimer(() => t);
  t = 0;
  await assert.rejects(
    retriedOnce(late, "s", async () => ((t += RETRY_LATEST_START_MS + 1), calls++, Promise.reject(new Error("boom"))), noPause)
  );
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(retriedOnce(timer(), "s", async () => (calls++, Promise.reject(new Error("boom"))), noPause));
  assert.equal(calls, 2);
});

import { withDeadline, StageDeadlineError } from "../api/lib/stageRetry";
import { FUNCTION_LIMIT_MS } from "../api/lib/stageTimer";

test("withDeadline gives up on a stage that would pass the call's deadline, and passes results and errors through", async () => {
  const early = createStageTimer(() => 0);
  assert.equal(await withDeadline(early, "s", Promise.resolve(7)), 7);
  await assert.rejects(withDeadline(early, "s", Promise.reject(new Error("boom"))), /boom/);
  // A call already 20 s from the limit has less than the margin left: the stage is given up on at once.
  let t = 0;
  const late = createStageTimer(() => t);
  t = FUNCTION_LIMIT_MS - 1000;
  await assert.rejects(withDeadline(late, "census", new Promise(() => {})), StageDeadlineError);
});

import { isNetworkError } from "../ui/app/lib/functionFailure";
import { CallTimeoutError } from "../ui/app/lib/callTimeout";

test("isNetworkError tells a call that never reached the app from any answer it gave", () => {
  const dropped = new TypeError("Failed to fetch");
  assert.equal(isNetworkError(dropped), true);
  assert.equal(isNetworkError(new Error("Loading failed", { cause: dropped })), true);
  // What @dynatrace-sdk/app-utils functions.call rejects with when the connection drops: fetch's own TypeError, not
  // wrapped (Chrome, Firefox and Safari word it differently).
  for (const msg of ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed"]) {
    assert.equal(isNetworkError(new TypeError(msg)), true, msg);
  }
  assert.equal(isNetworkError(new Error("net::ERR_CONNECTION_RESET")), true);
  assert.equal(isNetworkError(new Error("Function x has failed", { cause: { status: 541 } })), false);
  assert.equal(isNetworkError(new Error("Function x has failed", { cause: { status: 401, ok: false } })), false);
  assert.equal(isNetworkError(new Error("Execution crashed")), false);
  assert.equal(isNetworkError(new TypeError("Execution crashed")), false);
  assert.equal(isNetworkError(new DOMException("Aborted", "AbortError")), false);
  assert.equal(isNetworkError(new Error("boom")), false);
  assert.equal(isNetworkError(undefined), false);
});

test("describeFunctionFailure words a lost connection plainly, after a platform stop and before anything else", () => {
  const lost = describeFunctionFailure(new TypeError("Failed to fetch"), "the Quadrant");
  assert.deepEqual(lost, {
    title: "Can't reach the app",
    description: "The connection to the app was lost. Check your connection or sign-in, then retry.",
    stoppedByPlatform: false,
    unreachable: true,
  });
  const stopped = describeFunctionFailure(new Error("Function x has failed", { cause: { status: 541 } }), "the Quadrant");
  assert.equal(stopped.stoppedByPlatform, true);
  assert.equal(stopped.unreachable, false);
  const other = describeFunctionFailure(new Error("Invalid timeframe"), "the Quadrant");
  assert.equal(other.unreachable, false);
  assert.equal(other.description, "Invalid timeframe");
  // A call that hit our own ceiling is shown as one the platform could not finish.
  const timedOut = describeFunctionFailure(new CallTimeoutError(125_000), "the Quadrant");
  assert.equal(timedOut.stoppedByPlatform, true);
  assert.equal(timedOut.unreachable, false);
});

test("a TypeError from a bug in our own code is not a lost connection", () => {
  assert.equal(isNetworkError(new TypeError("Cannot read properties of undefined (reading 'rows')")), false);
  assert.equal(describeFunctionFailure(new TypeError("x is not a function"), "the Quadrant").unreachable, false);
});
