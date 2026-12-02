import { queryExecutionClient } from "@dynatrace-sdk/client-query";
import type { QueryResult } from "@dynatrace-sdk/client-query";
import { InvalidInputError, parseInput, type InvalidInputFailure } from "./inputValidation";
import { isCeilingFailure } from "./adaptiveSlices";
import { currentCallAgeMs } from "./stageTimer";

const INITIAL_TIMEOUT_MS = 10_000;
const POLL_TIMEOUT_MS = 10_000;
const MAX_POLL_ATTEMPTS = 12; // 12 * 10s = 120s ceiling before giving up

/**
 * Executes a DQL query and waits for its final result, polling if Grail
 * doesn't finish within the initial request window. App Functions have no
 * implicit timeframe the way Notebook cells do — every query must be scoped
 * either by an explicit inline `filter timestamp > ...`, or (Bug #2 fix) by
 * passing a `timeRange`, applied via the request-level defaultTimeframeStart/
 * defaultTimeframeEnd parameters. Confirmed via a real 400 INVALID_TIMESTAMP
 * response that these (and DQL's own `fetch ..., from:, to:`) only accept
 * ISO-8601/RFC3339 absolute timestamps, never a relative string like
 * "now-30d" — resolveTimeRange always resolves to absolute ISO before this
 * is called.
 */
export interface RunDqlOptions {
  maxResultRecords?: number;
}

export async function runDql(
  query: string,
  timeRange?: TimeRange,
  options?: RunDqlOptions
): Promise<QueryResult> {
  try {
    return await executeDql(query, timeRange, options);
  } catch (err) {
    throw toSafeDqlError(err);
  }
}

async function executeDql(query: string, timeRange?: TimeRange, options?: RunDqlOptions): Promise<QueryResult> {
  let response = await queryExecutionClient.queryExecute({
    body: {
      query,
      requestTimeoutMilliseconds: INITIAL_TIMEOUT_MS,
      ...(options?.maxResultRecords && { maxResultRecords: options.maxResultRecords }),
      ...(timeRange && {
        defaultTimeframeStart: timeRange.from,
        defaultTimeframeEnd: timeRange.to,
      }),
    },
  });

  let attempts = 0;
  while (response.state === "RUNNING" || response.state === "NOT_STARTED") {
    if (attempts >= MAX_POLL_ATTEMPTS) {
      throw new DqlQueryError("Query timed out", { detail: `${attempts} polls, state ${response.state}` });
    }
    if (!response.requestToken) {
      throw new DqlQueryError("Query failed", { detail: `state ${response.state}, no request token` });
    }
    response = await queryExecutionClient.queryPoll({
      requestToken: response.requestToken,
      requestTimeoutMilliseconds: POLL_TIMEOUT_MS,
    });
    attempts += 1;
  }

  if (response.state !== "SUCCEEDED" || !response.result) {
    throw new DqlQueryError("Query failed", { detail: `state ${response.state}` });
  }

  return response.result;
}

/**
 * Q20-S: the only error shape runDql/runDqlWithRetry ever throw. Its message is built
 * solely from a fixed category, the HTTP status, Grail's error type code and the query
 * id — never the DQL text, Grail's own (free-text) message, `queryString`, or any record
 * value — because these errors can reach the HTTP response (directly, or as a census
 * `reason`). `status` and `retryAfterSeconds` are kept so isTransientPlatformError /
 * retryDelayMs classify it exactly as they would the original SDK error.
 */
export class DqlQueryError extends Error {
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  readonly errorType?: string;
  readonly queryId?: string;
  constructor(
    category: string,
    info: { status?: number; retryAfterSeconds?: number; errorType?: string; queryId?: string; detail?: string } = {}
  ) {
    const parts = [
      info.status !== undefined ? `HTTP ${info.status}` : undefined,
      info.errorType,
      info.queryId ? `queryId ${info.queryId}` : undefined,
      info.detail,
    ].filter((part): part is string => !!part);
    super(parts.length > 0 ? `${category} (${parts.join(", ")})` : category);
    this.name = "DqlQueryError";
    this.status = info.status;
    this.retryAfterSeconds = info.retryAfterSeconds;
    this.errorType = info.errorType;
    this.queryId = info.queryId;
  }
}

/** Only identifier-shaped values pass — anything that could be free text is dropped. */
function safeToken(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

/** Converts any failure from the Query SDK into a DqlQueryError (see above). */
export function toSafeDqlError(err: unknown): DqlQueryError {
  if (err instanceof DqlQueryError) return err;
  const status = platformErrorStatus(err);
  const candidate = err as {
    retryAfterSeconds?: unknown;
    body?: { error?: { retryAfterSeconds?: unknown; details?: { errorType?: unknown; queryId?: unknown } } };
  } | null;
  const details = candidate?.body?.error?.details;
  const retryAfter = candidate?.retryAfterSeconds ?? candidate?.body?.error?.retryAfterSeconds;
  const message = (err as { message?: unknown } | null)?.message;
  const tooMany = status === 429 || (typeof message === "string" && TOO_MANY_REQUESTS_MESSAGE.test(message));
  const category = tooMany
    ? "Too many requests"
    : status === 504 || status === 408
      ? "Query timed out"
      : status === 401 || status === 403
        ? "Query not permitted"
        : status !== undefined && status >= 500
          ? "Query service unavailable"
          : "Query failed";
  return new DqlQueryError(category, {
    status,
    retryAfterSeconds: typeof retryAfter === "number" ? retryAfter : undefined,
    errorType: safeToken(details?.errorType, /^[A-Z][A-Z0-9_]{0,63}$/),
    queryId: safeToken(details?.queryId, /^[A-Za-z0-9-]{1,64}$/),
  });
}

// Phase 27d, Part C — real, live-confirmed error shape for the "too many parallel
// requests" failure (induced live at 100 concurrent `queryExecute` calls): the SDK
// throws a real `ApiGatewayError` object with `.code === 429` and
// `.isApiGatewayError === true` — not a generic Error, and not something `runDql`'s own
// polling-timeout branch above already throws. A 5xx (`.code >= 500`) is the platform's
// own generic "try again" signal.
//
// Q20-P: widened to every place a platform error carries its HTTP status (ApiGatewayError
// `.code`, ClientRequestError `.response.status`) plus the platform's own "too many
// (parallel) requests" message, and shared with api/lib/realQueryText.ts's document
// fetches, so both DQL and Document-service calls classify a transient failure the same
// way.
const TOO_MANY_REQUESTS_MESSAGE = /too many (parallel )?requests/i;

/** The HTTP status a platform SDK error carries, or undefined when it carries none. */
export function platformErrorStatus(err: unknown): number | undefined {
  const candidate = err as { code?: unknown; status?: unknown; response?: { status?: unknown } } | null;
  if (typeof candidate?.code === "number") return candidate.code;
  if (typeof candidate?.response?.status === "number") return candidate.response.status;
  if (typeof candidate?.status === "number") return candidate.status;
  return undefined;
}

/** True for a failure worth retrying: 429, any 5xx, or the platform's "too many
 * requests" message. Never true for a permanent failure (malformed query, 403, 404). */
export function isTransientPlatformError(err: unknown): boolean {
  const status = platformErrorStatus(err);
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === "string" && TOO_MANY_REQUESTS_MESSAGE.test(message);
}

/** Exponential backoff with jitter: base * 2^(attempt-1), scaled by a random factor in
 * [0.5, 1.5) so concurrent callers that failed together do not retry together. A
 * platform-provided `retryAfterSeconds` raises the delay, capped at MAX_RETRY_AFTER_MS. */
const MAX_RETRY_AFTER_MS = 3000;
export function retryDelayMs(err: unknown, attempt: number, baseDelayMs: number): number {
  const jittered = baseDelayMs * 2 ** (attempt - 1) * (0.5 + Math.random());
  const retryAfter = (err as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
  const retryAfterMs = typeof retryAfter === "number" && retryAfter > 0 ? Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS) : 0;
  return Math.max(jittered, retryAfterMs);
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
}

/** Runs `task` with bounded retry for transient platform failures only (see
 * isTransientPlatformError). `maxAttempts` total attempts (default 3); `baseDelayMs`
 * backoff base (default 400ms — jittered ~200-600ms, then ~400-1200ms). */
export async function withTransientRetry<T>(task: () => Promise<T>, options?: RetryOptions): Promise<T> {
  const maxAttempts = options?.maxAttempts ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 400;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await task();
    } catch (err) {
      lastError = err;
      if (!isTransientPlatformError(err) || attempt === maxAttempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(err, attempt, baseDelayMs)));
    }
  }
  throw lastError;
}

/**
 * Runs a DQL query with bounded retry + jittered exponential backoff for TRANSIENT
 * failures only (429 rate-limit, 5xx, "too many requests") — never for a permanent
 * failure (malformed query, permission denied, not found), which would just fail
 * identically on every retry and waste real latency. Phase 27d: added once concurrency
 * increases made hitting the platform's real per-user concurrent-request ceiling
 * (api/lib/concurrency.ts) more likely. Q20-P: jitter added and used by every finding-
 * type and inventory function, not only the censuses.
 */
/** No second try for a ceiling failure once the call is this old: a retry can last another ~20 s, and a call is killed
 * outright at 120 s, which is worse than a stage that failed and was reported. Only calls with a timer (the heavy ones)
 * have an age. */
const CEILING_RETRY_LATEST_CALL_AGE_MS = 40_000;

export async function runDqlWithRetry(
  query: string,
  timeRange?: TimeRange,
  options?: RunDqlOptions & RetryOptions & { ceilingRetry?: boolean }
): Promise<QueryResult> {
  const run = () => withTransientRetry(() => runDql(query, timeRange, options), options);
  if (options?.ceilingRetry === false) return run();
  // Grail drops a query still running at about 20 s ("no request token"). On a busy tenant that
  // is often the queue, not the query: the same query then finishes. Tried once more, and only
  // for that failure. A caller that can cut its window instead (api/lib/adaptiveSlices.ts) passes
  // `ceilingRetry: false`, because a shorter window is the better second attempt.
  try {
    return await run();
  } catch (err) {
    if (!isCeilingFailure(err) || currentCallAgeMs() > CEILING_RETRY_LATEST_CALL_AGE_MS) throw err;
    return run();
  }
}

/** A failure's message for diagnostics (never shown verbatim to the customer). */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : "Unknown error";
}

/** Q20-P: true when Grail reports it cut the result short (records limit or bytes limit)
 * — a truncated aggregate must never be presented as a complete figure. */
export function isResultTruncated(result: QueryResult): boolean {
  const notifications = (result.metadata?.grail?.notifications ?? []) as Array<{ notificationType?: unknown; severity?: unknown }>;
  return notifications.some(
    (n) => typeof n.notificationType === "string" && /LIMIT|TRUNCAT/i.test(n.notificationType) && n.severity !== "INFO"
  );
}

/**
 * Grail serializes numeric fields as strings over the wire in some execution
 * contexts (confirmed separately from the DQL-side toDouble() fix, which
 * only protects against integer-truncated division inside the query itself).
 * Coerce defensively at the App Function boundary before any arithmetic.
 */
export function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

/**
 * Safely stringifies a Grail record field, which is typed as ResultRecordValue
 * (a union that includes non-primitive shapes) even for fields that are always
 * strings in practice. Avoids relying on Object's default toString().
 */
export function toStr(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/**
 * Coerces a Grail array-valued field (e.g. `collectDistinct(...)`) to a real
 * string[], defensively — used by the Phase 6 governance findings, whose
 * queries collect distinct users/document IDs alongside their count fields.
 */
export function toStrArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => toStr(item)).filter((item) => item.length > 0);
}

export interface TimeRange {
  from: string;
  to: string;
}

function defaultTimeRange(): TimeRange {
  const to = new Date();
  const from = new Date(to.getTime() - 14 * 24 * 60 * 60 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

// Security Fix Prompt S2, Part D3: S1 (Security_Findings.md, S-05) live-measured a
// 6-year-back timeframe taking ~20s against real Grail (vs. ~3s for a normal range)
// before failing — proving an arbitrarily large/extreme range is genuinely submitted
// to and processed by Grail, not rejected instantly, with no cap anywhere in this app.
// The user explicitly excluded per-user access control/throttling from this phase's
// scope — this is input validation (a real supported maximum range), not a rate limit:
// it rejects the SAME oversized request identically no matter who sends it or how
// often, before any DQL runs, so a rejected request costs nothing.
const MAX_TIMEFRAME_DAYS = 400;

function parseRequiredTimestamp(value: string, label: string): number {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new InvalidInputError(`Invalid timeframe: '${label}' is not a valid ISO-8601 timestamp.`);
  }
  return parsed;
}

/**
 * Extracts a {from, to} time range from an App Function's payload (the `data`
 * passed via useAppFunction), which the UI always sends as absolute ISO8601
 * strings (see App.tsx's toBackendRange). Falls back to a freshly-computed
 * last-14-days ISO range if payload is missing/malformed (e.g. a direct
 * curl call with no body), matching every query's previous hardcoded default
 * — computed fresh per call, not a module-load-time constant, so a
 * long-running dev server doesn't serve an increasingly-stale "now".
 *
 * R10 bug #25: the errors are InvalidInputError, and `to` equal to `from` is refused too;
 * functions call timeframeInputFailure first, so these become an INVALID_INPUT response.
 *
 * Security Fix Prompt S2, Part D3: a `from`/`to` that IS present but does not parse as
 * a real timestamp, or whose range exceeds MAX_TIMEFRAME_DAYS, now throws immediately
 * — before any DQL runs — rather than being passed through to Grail to fail there
 * (previously: any non-empty string was accepted as-is, including "not-a-date" or a
 * multi-decade range, both of which reached Grail and failed only after real query
 * time had elapsed; see Security_Findings.md S-05 for the live-measured cost of that).
 */
export function resolveTimeRange(payload: unknown): TimeRange {
  const fallback = defaultTimeRange();
  if (payload && typeof payload === "object") {
    const { from, to } = payload as { from?: unknown; to?: unknown };
    const resolvedFrom = typeof from === "string" && from.length > 0 ? from : fallback.from;
    const resolvedTo = typeof to === "string" && to.length > 0 ? to : fallback.to;
    const fromMs = parseRequiredTimestamp(resolvedFrom, "from");
    const toMs = parseRequiredTimestamp(resolvedTo, "to");
    if (toMs <= fromMs) {
      throw new InvalidInputError("Invalid timeframe: 'to' must be after 'from'.");
    }
    const rangeDays = (toMs - fromMs) / (24 * 60 * 60 * 1000);
    if (rangeDays > MAX_TIMEFRAME_DAYS) {
      throw new InvalidInputError(
        `Invalid timeframe: a range of ${Math.round(rangeDays)} days exceeds the maximum supported range of ${MAX_TIMEFRAME_DAYS} days.`
      );
    }
    return { from: resolvedFrom, to: resolvedTo };
  }
  return fallback;
}

/**
 * R10 bug #25 — the shared up-front check of every timeframe function: null when
 * resolveTimeRange accepts the payload (a missing body or missing from/to still falls back to
 * the last 14 days), else the INVALID_INPUT failure (api/lib/inputValidation.ts) to return
 * before any DQL runs: an unparsable date, `to` not after `from`, or a range over
 * MAX_TIMEFRAME_DAYS.
 */
export function timeframeInputFailure(payload: unknown): InvalidInputFailure | null {
  const parsed = parseInput(() => resolveTimeRange(payload));
  return parsed.ok === false ? parsed.failure : null;
}
