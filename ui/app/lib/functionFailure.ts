// Plain-language wording for a failed app-function call.
//
// The platform answers a call that ran past its execution limit (or died in the runtime) with
// HTTP 541, and one that threw with 540, both with a generic message ("Execution crashed" and
// the like). Shown raw, that reads as a fault in the customer's data or in the app. It is
// neither: a 541 is a request too large for one call, and a 540 has been seen when the tenant
// was busy with other queries and one of this request's own queries was refused. This module
// recognises those answers and says what is true of both: the platform stopped the request.

export interface FunctionFailureText {
  title: string;
  description: string;
  /** True when the platform stopped the call (HTTP 540 / 541): a retry or a shorter timeframe can help. */
  stoppedByPlatform: boolean;
  /** True when the browser could not reach the app at all (a lost connection or sign-in), not an answer from it. */
  unreachable: boolean;
}

/** The platform's answer for a function killed by its runtime (541) or one that crashed (540). */
const PLATFORM_STOP_PATTERN = /\b54[01]\b|execution crashed|runtime error|uncaught_exception|timed? ?out|timeout/i;

/** What the SDK error carries that can name the failure: its message, and its numeric code or status. The SDK's
 * `functions.call` throws `Error("Function <name> has failed", { cause: response })`, so a 540 / 541 is only on
 * `cause.status`. */
function failureSignature(error: unknown): string {
  const candidate = error as {
    message?: unknown;
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown };
    cause?: { status?: unknown } | null;
  } | null;
  return [candidate?.message, candidate?.code, candidate?.status, candidate?.response?.status, candidate?.cause?.status]
    .filter((part): part is string | number => typeof part === "string" || typeof part === "number")
    .join(" ");
}

/** What browsers say when a fetch never got an answer: Chrome, Firefox, Safari, React Native and Chrome net errors. */
const NETWORK_MESSAGE_PATTERN = /failed to fetch|networkerror|network request failed|load failed|network error|err_connection|err_network/i;

/** True when the call never reached the app: the request itself failed, so there is no answer to show. The SDK's
 * `functions.call` awaits `fetch` without a catch, so a dropped connection arrives as fetch's own TypeError, unwrapped,
 * with the browser's wording (matched below; a TypeError from a bug in our code does not match, so it stays a plain
 * failure); a wrapper of ours may still carry it on `cause`, so that chain is followed. Any answer from the app (an HTTP status,
 * a platform stop) is not this, and neither is a call the page itself cancelled (AbortError). */
export function isNetworkError(error: unknown): boolean {
  if (PLATFORM_STOP_PATTERN.test(failureSignature(error))) return false;
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current != null; depth++) {
    if (hasHttpStatus(current) || isAbortError(current)) return false;
    if (current instanceof Error && NETWORK_MESSAGE_PATTERN.test(current.message)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function hasHttpStatus(error: unknown): boolean {
  const candidate = error as { status?: unknown; response?: { status?: unknown } | null; cause?: { status?: unknown } | null };
  return [candidate.status, candidate.response?.status, candidate.cause?.status].some((status) => typeof status === "number");
}

const isAbortError = (error: unknown) => (error as { name?: unknown }).name === "AbortError";

export function describeFunctionFailure(error: Error | undefined, whatFailed: string): FunctionFailureText {
  const signature = failureSignature(error);
  if (PLATFORM_STOP_PATTERN.test(signature)) {
    return {
      // Starts the title, so "the Quadrant" reads "The Quadrant could not be finished".
      title: `${whatFailed.charAt(0).toUpperCase()}${whatFailed.slice(1)} could not be finished`,
      description:
        "The platform stopped this request before it finished, usually because the timeframe is large or " +
        "the tenant is busy with other queries. Nothing is wrong with your data. Retry, or choose a shorter timeframe.",
      stoppedByPlatform: true,
      unreachable: false,
    };
  }
  if (isNetworkError(error)) {
    return {
      title: "Can't reach the app",
      description: "The connection to the app was lost. Check your connection or sign-in, then retry.",
      stoppedByPlatform: false,
      unreachable: true,
    };
  }
  return {
    title: `Failed to load ${whatFailed}`,
    description: error?.message ?? "The request failed.",
    stoppedByPlatform: false,
    unreachable: false,
  };
}
