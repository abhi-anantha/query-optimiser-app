// R2 — rate card model: the 13 capability keys, error codes and messages, connection
// identifier validation, current-quote selection and key mapping. Pure (no SDK, no network),
// so api/rateCard.ts can use it without pulling the vault client into every function bundle.
// The fetch chain is in api/lib/rateCardFetch.ts.

export type DataType = "logs" | "events" | "traces" | "metrics";
export type Capability = "ingest" | "query" | "retain" | "retainIncludedQueries";

/** The only keys R2 reads (user direction 2026-10-27). Infrastructure, DEM etc. are excluded. */
export const CAPABILITY_MAP = {
  LOG_MANAGEMENT_INGEST: { dataType: "logs", capability: "ingest" },
  LOG_MANAGEMENT_ANALYZE: { dataType: "logs", capability: "query" },
  LOG_MANAGEMENT_RETAIN: { dataType: "logs", capability: "retain" },
  LOG_MANAGEMENT_RETAIN_QUERY_INCLUDED: { dataType: "logs", capability: "retainIncludedQueries" },
  BUSINESS_EVENTS_INGEST: { dataType: "events", capability: "ingest" },
  BUSINESS_EVENTS_ANALYZE: { dataType: "events", capability: "query" },
  BUSINESS_EVENTS_RETAIN: { dataType: "events", capability: "retain" },
  TRACE_INGEST: { dataType: "traces", capability: "ingest" },
  TRACE_QUERY: { dataType: "traces", capability: "query" },
  TRACE_RETAIN: { dataType: "traces", capability: "retain" },
  METRICS_INGEST: { dataType: "metrics", capability: "ingest" },
  METRICS_QUERY: { dataType: "metrics", capability: "query" },
  METRICS_EXTENDED_RETAIN: { dataType: "metrics", capability: "retain" },
} as const satisfies Record<string, { dataType: DataType; capability: Capability }>;

export type CapabilityKey = keyof typeof CAPABILITY_MAP;
export const CAPABILITY_KEYS = Object.keys(CAPABILITY_MAP) as CapabilityKey[];
export const EXPECTED_KEY_COUNT = CAPABILITY_KEYS.length; // 13

export function isCapabilityKey(key: unknown): key is CapabilityKey {
  return typeof key === "string" && Object.hasOwn(CAPABILITY_MAP, key);
}

/** Errors of the rate-card chain (exact list from the plan). */
export type RateCardErrorCode =
  | "NOT_ADMIN"
  | "NOT_CONFIGURED"
  | "VAULT_NOT_FOUND"
  | "VAULT_FORBIDDEN"
  | "VAULT_NOT_APPENGINE_SCOPED"
  | "VAULT_WRONG_TYPE"
  | "VAULT_HOLDS_ACCESS_TOKEN"
  | "VAULT_UNRECOGNISED_VALUE"
  | "OUTBOUND_BLOCKED"
  | "AUTH_FAILED"
  | "API_ERROR"
  | "NO_CURRENT_QUOTE"
  | "NO_MATCHING_CAPABILITIES";

export const RATE_CARD_ERROR_MESSAGES: Record<RateCardErrorCode, string> = {
  NOT_ADMIN: "Only app admins can test the connection or fetch rates.",
  NOT_CONFIGURED: "Enter the account UUID and the vault credential ID first.",
  VAULT_NOT_FOUND: "No Credential Vault entry has this ID. Check the CREDENTIALS_VAULT-… ID.",
  VAULT_FORBIDDEN:
    "You (or this app) may not read this vault entry. In Credential Vault, share the entry with the app admins and allow this app to use it.",
  VAULT_NOT_APPENGINE_SCOPED: "The vault entry must have the AppEngine credential scope. Edit the entry in Credential Vault and add it.",
  VAULT_WRONG_TYPE: "Use a Token entry that holds the OAuth client secret.",
  VAULT_HOLDS_ACCESS_TOKEN:
    "This vault entry holds an access token. Access tokens expire after 5 minutes, so the app can't reuse one. Put the OAuth client secret (dt0s02.…) in this entry instead; the app requests a fresh access token on every call.",
  VAULT_UNRECOGNISED_VALUE:
    "This vault entry doesn't hold an OAuth client secret. The value should start with dt0s02. (shown once when the OAuth client was created).",
  OUTBOUND_BLOCKED:
    "The app could not reach the Dynatrace host. Add it under Settings → General → External requests (allow list).",
  AUTH_FAILED:
    "Dynatrace SSO rejected the OAuth client. Check the secret, that the client has 'View usage and consumption' (account-uac-read), and that the account UUID is the client's account.",
  API_ERROR: "The rate card service returned an error. Try again later.",
  NO_CURRENT_QUOTE: "The account has no rate card for today's date (no quote covers today).",
  NO_MATCHING_CAPABILITIES: "The current rate card has no Logs, Events, Traces or Metrics rates.",
};

/** Every code testRateCardConnection / fetchRateCard may return: the chain's codes plus the
 * R1 config codes (sign-in, input, and the store write in fetchRateCard). */
export type RateCardFunctionErrorCode =
  | RateCardErrorCode
  | "NOT_SIGNED_IN"
  | "INVALID_INPUT"
  | "CONFLICT"
  | "IAM_WRITE_MISSING"
  | "STORE_UNAVAILABLE";

/** Message for a USERNAME_PASSWORD entry with an empty user or password (alternative form). */
export const VAULT_EMPTY_MESSAGE =
  "The vault entry's user or password is empty. Use a Token entry that holds the OAuth client secret.";

/** A Dynatrace OAuth client secret: dt0s02.<CLIENTPART>.<SECRETPART>. The client ID is the
 * first two dot-separated parts (dt0s02.<CLIENTPART>). */
export const OAUTH_CLIENT_SECRET_RE = /^dt0s02\.[A-Za-z0-9]+\.[A-Za-z0-9]+$/;
/** A JWT (three base64url segments, the header starting eyJ): an access token. */
export const JWT_RE = /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

export type TokenValueKind = "clientSecret" | "accessToken" | "unrecognised";

/** Classifies a vault Token value without returning any part of it. */
export function classifyVaultTokenValue(value: string): TokenValueKind {
  if (OAUTH_CLIENT_SECRET_RE.test(value)) return "clientSecret";
  if (JWT_RE.test(value)) return "accessToken";
  return "unrecognised";
}

/** Client ID derived from a client secret (first two dot-separated parts); null if not a secret. */
export function clientIdFromSecret(secret: string): string | null {
  if (!OAUTH_CLIENT_SECRET_RE.test(secret)) return null;
  const [prefix, clientPart] = secret.split(".");
  return `${prefix}.${clientPart}`;
}

export function rateCardErrorMessage(code: RateCardErrorCode, host?: string | null): string {
  if (code === "OUTBOUND_BLOCKED" && host) {
    return `The app could not reach ${host}. Add ${host} under Settings → General → External requests (allow list).`;
  }
  return RATE_CARD_ERROR_MESSAGES[code];
}

// ---------------------------------------------------------------------------------------
// Connection identifiers (not secrets)

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const VAULT_ID_RE = /^CREDENTIALS_VAULT-[A-Za-z0-9]{1,46}$/;

export function normalizeAccountUuid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return UUID_RE.test(v) ? v : null;
}

export function normalizeVaultCredentialId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return v.length <= 64 && VAULT_ID_RE.test(v) ? v : null;
}

// ---------------------------------------------------------------------------------------
// Pure parts (unit-tested)

export interface QuoteSummary {
  quoteNumber: string | null;
  startTime: string | null;
  endTime: string | null;
  currencyCode: string | null;
}

export interface ApiRate {
  key: CapabilityKey;
  dataType: DataType;
  capability: Capability;
  /** `price`: per single unit, any finite value ≥ 0 (value-neutral, never currency-aware). */
  value: number;
  /** The single unit `value` is priced in, derived from quotedUnitOfMeasure
   * ("Per 10,000 gibibytes" → "gibibyte"); display only. Null when not parseable. */
  unit: string | null;
  /** As returned by the API (it describes quotedPrice, not price). */
  quotedUnitOfMeasure: string | null;
  /** True when the price is 0 (e.g. METRICS_QUERY: included in Ingest & Process). */
  included: boolean;
}

function str(value: unknown, max = 200): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

function msOf(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim()) return Date.parse(value);
  return NaN;
}

const DAY_MS = 86_400_000;

/**
 * End of a quote period in epoch ms. A date-only or exactly-midnight-UTC end is read as the
 * whole of that day ("2026-09-29" / "2026-09-29T00:00:00Z" → 2026-09-29T23:59:59.999Z), so
 * the last day of a licence period is not left uncovered. When periods overlap because of
 * this, the latest start wins (selectCurrentQuote), so the next period still takes over on
 * its own start.
 */
export function quoteEndMs(value: unknown): number {
  const end = msOf(value);
  if (!Number.isFinite(end)) return NaN;
  return end % DAY_MS === 0 ? end + DAY_MS - 1 : end;
}

/** The quote with startTime ≤ now ≤ endTime; several → the latest start. Null when none. */
export function selectCurrentQuote(
  quotes: unknown,
  nowMs: number
): { quote: Record<string, unknown>; matches: number; quoteCount: number } | null {
  if (!Array.isArray(quotes)) return null;
  const candidates = quotes
    .map((q: unknown) => (q && typeof q === "object" ? (q as Record<string, unknown>) : null))
    .filter((q): q is Record<string, unknown> => q !== null)
    .map((q) => ({ q, start: msOf(q.startTime), end: quoteEndMs(q.endTime) }))
    .filter((x) => Number.isFinite(x.start) && Number.isFinite(x.end) && x.start <= nowMs && nowMs <= x.end)
    .sort((a, b) => b.start - a.start);
  if (candidates.length === 0) return null;
  return { quote: candidates[0].q, matches: candidates.length, quoteCount: quotes.length };
}

export function summariseQuote(quote: Record<string, unknown>): QuoteSummary {
  return {
    quoteNumber: str(quote.quoteNumber, 64),
    startTime: str(quote.startTime, 64),
    endTime: str(quote.endTime, 64),
    currencyCode: str(quote.currencyCode, 8),
  };
}

/** `price` as a number: any finite value ≥ 0; null otherwise. */
export function parsePrice(value: unknown): number | null {
  let n: number;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && value.trim()) n = Number(value.trim());
  else return null;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** "Per 10,000 gibibytes" → "gibibyte"; "Per 100,000,000 metric data points" → "metric data point". */
export function singleUnitOf(quotedUnitOfMeasure: string | null): string | null {
  if (!quotedUnitOfMeasure) return null;
  const m = /^\s*per\s+(?:[\d.,]+\s+)?(.+?)\s*$/i.exec(quotedUnitOfMeasure);
  const rest = m ? m[1] : quotedUnitOfMeasure.trim();
  if (!rest || rest.length > 60) return null;
  if (/ies$/i.test(rest)) return rest.replace(/ies$/i, "y");
  if (/[^s]s$/i.test(rest)) return rest.slice(0, -1);
  return rest;
}

function capabilityCoversNow(cap: Record<string, unknown>, nowMs: number): boolean {
  const start = msOf(cap.startTime);
  const end = quoteEndMs(cap.endTime);
  if (Number.isFinite(start) && start > nowMs) return false;
  if (Number.isFinite(end) && end < nowMs) return false;
  return true;
}

/**
 * Maps a quote's capabilities to the 13 keys. Uses `price`; a key whose price is missing or
 * invalid counts as missing. If a key appears more than once, the entry whose own period
 * covers now is preferred, then the first.
 */
export function mapCapabilities(quote: Record<string, unknown>, nowMs: number): { rates: ApiRate[]; missingKeys: CapabilityKey[] } {
  const caps = Array.isArray(quote.capabilities) ? (quote.capabilities as unknown[]) : [];
  const chosen = new Map<CapabilityKey, { rate: ApiRate; coversNow: boolean }>();
  for (const raw of caps) {
    if (!raw || typeof raw !== "object") continue;
    const cap = raw as Record<string, unknown>;
    const key = cap.key;
    if (!isCapabilityKey(key)) continue;
    const value = parsePrice(cap.price);
    if (value === null) continue;
    const coversNow = capabilityCoversNow(cap, nowMs);
    const existing = chosen.get(key);
    if (existing && (existing.coversNow || !coversNow)) continue;
    const quotedUnitOfMeasure = str(cap.quotedUnitOfMeasure, 100);
    chosen.set(key, {
      coversNow,
      rate: {
        key,
        dataType: CAPABILITY_MAP[key].dataType,
        capability: CAPABILITY_MAP[key].capability,
        value,
        unit: singleUnitOf(quotedUnitOfMeasure),
        quotedUnitOfMeasure,
        included: value === 0,
      },
    });
  }
  const rates = CAPABILITY_KEYS.filter((k) => chosen.has(k)).map((k) => (chosen.get(k) as { rate: ApiRate }).rate);
  return { rates, missingKeys: CAPABILITY_KEYS.filter((k) => !chosen.has(k)) };
}

// ---------------------------------------------------------------------------------------
// Failure detail (pure). A failing step may carry the upstream status, the call it made and
// the upstream body, sanitised: known secret values, credential-shaped strings and
// credential-named JSON fields are replaced before the body leaves the server.

export const RESPONSE_BODY_LIMIT = 4000;
export const REDACTED = "[redacted]";

export interface StepDetail {
  httpStatus: number | null;
  method: "GET" | "POST" | "SDK";
  /** Host + path (account UUID kept; never a query string or secret), or the SDK call. */
  endpoint: string;
  /** e.g. the fetch error name, the SDK error name, or the OAuth `error` field (invalid_client). */
  errorName: string | null;
  /** Sanitised upstream body (pretty JSON when parseable), capped at RESPONSE_BODY_LIMIT. */
  responseBody: string | null;
  responseTruncated: boolean;
  durationMs: number;
}

const SECRET_FIELD_RE = /^(access_token|refresh_token|id_token|client_secret|password|token)$/i;
const SECRET_PATTERNS: RegExp[] = [
  /dt0s02\.[A-Za-z0-9]+(\.[A-Za-z0-9]+)?/g,
  /dt0c01\.[A-Za-z0-9]+\.[A-Za-z0-9]+/g,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
];
// Credential fields in text that is not parseable JSON (JSON fragments, form-encoded).
const SECRET_JSON_FIELD_TEXT_RE = /("(?:access_token|refresh_token|id_token|client_secret|password|token)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi;
const SECRET_FORM_FIELD_TEXT_RE = /\b((?:access_token|refresh_token|id_token|client_secret|password|token)=)[^&\s"']+/gi;

function redactFields(value: unknown, depth = 0): unknown {
  if (depth > 50) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactFields(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_FIELD_RE.test(k) && v !== null && v !== undefined ? REDACTED : redactFields(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Replaces exact secret values and credential-shaped strings in text. */
export function redactSecrets(text: string, secrets: readonly (string | null | undefined)[] = []): string {
  let out = text;
  // Longest first, so a secret is replaced before the client id it starts with.
  const exact = secrets.filter((s): s is string => typeof s === "string" && s.length >= 4).sort((a, b) => b.length - a.length);
  for (const s of exact) out = out.split(s).join(REDACTED);
  out = out.replace(SECRET_JSON_FIELD_TEXT_RE, `$1"${REDACTED}"`);
  out = out.replace(SECRET_FORM_FIELD_TEXT_RE, `$1${REDACTED}`);
  for (const re of SECRET_PATTERNS) out = out.replace(re, REDACTED);
  return out;
}

/**
 * Sanitises an upstream body for a failure detail: JSON is parsed, credential-named fields
 * are redacted and it is pretty-printed; then exact secrets and credential-shaped strings
 * are replaced; then it is capped at RESPONSE_BODY_LIMIT characters.
 */
export function sanitiseResponseBody(
  body: unknown,
  secrets: readonly (string | null | undefined)[] = [],
  limit = RESPONSE_BODY_LIMIT
): { responseBody: string | null; responseTruncated: boolean } {
  if (body === null || body === undefined) return { responseBody: null, responseTruncated: false };
  let text: string;
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (!trimmed) return { responseBody: null, responseTruncated: false };
    let parsed: unknown = undefined;
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = undefined;
      }
    }
    text = parsed === undefined ? body : JSON.stringify(redactFields(parsed), null, 2);
  } else {
    try {
      text = JSON.stringify(redactFields(body), null, 2) ?? "[unserialisable body]";
    } catch {
      text = "[unserialisable body]";
    }
  }
  text = redactSecrets(text, secrets);
  if (text.length > limit) return { responseBody: text.slice(0, limit), responseTruncated: true };
  return { responseBody: text, responseTruncated: false };
}

/** The OAuth `error` field of a JSON body (e.g. invalid_client), else null. */
export function oauthErrorName(body: string | null): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    return typeof parsed?.error === "string" && parsed.error.length <= 100 ? parsed.error : null;
  } catch {
    return null;
  }
}
