import { credentialVaultClient } from "@dynatrace-sdk/client-classic-environment-v2";
import {
  EXPECTED_KEY_COUNT,
  VAULT_EMPTY_MESSAGE,
  classifyVaultTokenValue,
  clientIdFromSecret,
  mapCapabilities,
  oauthErrorName,
  sanitiseResponseBody,
  rateCardErrorMessage,
  selectCurrentQuote,
  summariseQuote,
  type ApiRate,
  type CapabilityKey,
  type QuoteSummary,
  type RateCardErrorCode,
  type StepDetail,
} from "./rateCardModel";

export * from "./rateCardModel";

// R2 — Rate card service (Redesign Build Plan, PHASE R2, "Backend flow").
//
// Reads the account rate card for the CURRENT licence period, as the calling user:
//   1. Vault entry by ID: credentialVaultClient.getCredentialsDetails({ id }) (app scope
//      environment-api:credentials:read; the entry must have the AppEngine credential scope).
//      Preferred: a TOKEN entry whose value is the OAuth client secret
//      (dt0s02.<CLIENTPART>.<SECRETPART>); the client id is derived as its first two
//      dot-separated parts (dt0s02.<CLIENTPART>). A TOKEN entry holding a JWT access token is
//      refused (VAULT_HOLDS_ACCESS_TOKEN): access tokens expire after 300 s (R0 live run
//      2026-10-27: vault 200, rate-cards 401, the JWT had expired 77 s earlier), so the app
//      exchanges the secret on every call instead. Any other TOKEN value →
//      VAULT_UNRECOGNISED_VALUE. Alternative: USERNAME_PASSWORD (username = client id,
//      password = client secret). Any other type → VAULT_WRONG_TYPE.
//   2. Client-credentials exchange at https://sso.dynatrace.com/sso/oauth2/token
//      (scope account-uac-read, resource urn:dtaccount:<accountUuid>).
//   3. GET https://api.dynatrace.com/sub/v1/accounts/{accountUuid}/rate-cards.
//   4. The single quote with startTime ≤ now ≤ endTime (several → latest start; none →
//      NO_CURRENT_QUOTE).
//   5. The 13 logs/events/traces/metrics capability keys (CAPABILITY_MAP) mapped by `key`,
//      valued by `price` (per single unit). Every other key is ignored.
//
// Secrets: the client id, client secret and access token exist only as locals inside
// `runRateCardChain` (and the two helpers it passes them to). They are never stored,
// logged, returned or put into an error. Only a FAILING step returns its upstream body, in
// `detail` (StepDetail), after sanitiseResponseBody: the exact secret, client id and access
// token values, dt0s02./dt0c01./JWT-shaped strings and credential-named JSON fields are
// replaced, and the text is capped at 4,000 characters. A successful SSO body (it holds the
// token), the rate-card body and a vault entry's value are never returned. Nothing here logs.
//
// Pure parts (keys, codes, quote selection, mapping) are in api/lib/rateCardModel.ts.
// Logic is ported from the R0 probe (deleted in R9 once O6/O7 were answered).

export const SSO_TOKEN_URL = "https://sso.dynatrace.com/sso/oauth2/token";
export const ACCOUNT_API_BASE = "https://api.dynatrace.com";
export const SSO_HOST = "sso.dynatrace.com";
export const ACCOUNT_API_HOST = "api.dynatrace.com";
const TOKEN_SCOPE = "account-uac-read";
const REQUEST_TIMEOUT_MS = 20_000;

// ---------------------------------------------------------------------------------------
// The chain

export type StepStatus = "pass" | "fail" | "skipped";

export interface ChainStep {
  status: StepStatus;
  errorCode: RateCardErrorCode | null;
  /** HTTP status of the step's call, when there was one. Never a body. */
  httpStatus: number | null;
  /** Only for OUTBOUND_BLOCKED (and other network-level failures): the host. */
  host?: string;
  /** Failing vault/token/rateCard steps only: status, call, sanitised upstream body, timing. */
  detail?: StepDetail;
}

export interface RateCardChainResult {
  ok: boolean;
  errorCode: RateCardErrorCode | null;
  message: string | null;
  /** Set when the failure is network-level (OUTBOUND_BLOCKED): sso.dynatrace.com or api.dynatrace.com. */
  host: string | null;
  steps: {
    vault: ChainStep;
    token: ChainStep;
    rateCard: ChainStep;
    currentQuote: ChainStep & { quote: QuoteSummary | null; quoteCount: number | null; matches: number | null };
    rates: ChainStep & { found: number; expected: number; missingKeys: CapabilityKey[] };
  };
  quote: QuoteSummary | null;
  rates: ApiRate[];
  missingKeys: CapabilityKey[];
}

const SKIPPED: ChainStep = { status: "skipped", errorCode: null, httpStatus: null };
const pass = (httpStatus: number | null): ChainStep => ({ status: "pass", errorCode: null, httpStatus });
const failStep = (errorCode: RateCardErrorCode, httpStatus: number | null, host?: string, detail?: StepDetail): ChainStep => {
  const step: ChainStep = { status: "fail", errorCode, httpStatus };
  if (host) step.host = host;
  if (detail) step.detail = detail;
  return step;
};

export const VAULT_ENDPOINT = "credentialVaultClient.getCredentialsDetails";
export const SSO_TOKEN_ENDPOINT = "sso.dynatrace.com/sso/oauth2/token";
export const rateCardsEndpoint = (accountUuid: string) => `api.dynatrace.com/sub/v1/accounts/${accountUuid}/rate-cards`;

const elapsed = (startMs: number) => Math.max(0, Math.round(Date.now() - startMs));

// SDK errors are created with the status as their `name` ("404"); their class is known from
// these flags instead (most specific first).
const SDK_ERROR_FLAGS = [
  ["isErrorEnvelopeError", "ErrorEnvelopeError"],
  ["isApiGatewayError", "ApiGatewayError"],
  ["isInvalidResponseError", "InvalidResponseError"],
  ["isClientRequestError", "ClientRequestError"],
  ["isApiClientError", "ApiClientError"],
] as const;

function errorNameOf(e: unknown): string | null {
  if (!e || typeof e !== "object") return null;
  const name = (e as { name?: unknown }).name;
  if (typeof name === "string" && name && !/^\d+$/.test(name)) return name.slice(0, 100);
  const flags = e as Record<string, unknown>;
  const sdk = SDK_ERROR_FLAGS.find(([flag]) => flags[flag] === true);
  if (sdk) return sdk[1];
  return typeof name === "string" && name ? name.slice(0, 100) : null;
}

/** Message of a thrown error plus its cause (undici puts the network reason there). */
function errorMessageOf(e: unknown): string | null {
  if (!e || typeof e !== "object") return typeof e === "string" ? e : null;
  const parts: string[] = [];
  const message = (e as { message?: unknown }).message;
  if (typeof message === "string" && message) parts.push(message);
  const cause = (e as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const c = cause as { name?: unknown; code?: unknown; message?: unknown };
    const bits = [c.name, c.code, c.message].filter((b): b is string => typeof b === "string" && !!b);
    if (bits.length) parts.push(`cause: ${bits.join(" ")}`);
  }
  return parts.length ? parts.join(" (") + (parts.length > 1 ? ")" : "") : null;
}

/**
 * Failure detail for an SDK error (vault read, store write): its HTTP status, its name, and
 * its body (or message when there is no body), sanitised. Exported for fetchRateCard's write.
 */
export function sdkErrorDetail(e: unknown, endpoint: string, durationMs: number, secrets: readonly (string | null | undefined)[] = []): StepDetail {
  const body = e && typeof e === "object" ? (e as { body?: unknown }).body : undefined;
  const source = body !== undefined && body !== null && body !== "" ? body : errorMessageOf(e);
  return {
    httpStatus: sdkErrorStatus(e),
    method: "SDK",
    endpoint,
    errorName: errorNameOf(e),
    ...sanitiseResponseBody(source, secrets),
    durationMs,
  };
}

/** Every step "skipped" (for a refusal before the chain starts). */
export function skippedChainSteps(): RateCardChainResult["steps"] {
  return {
    vault: SKIPPED,
    token: SKIPPED,
    rateCard: SKIPPED,
    currentQuote: { ...SKIPPED, quote: null, quoteCount: null, matches: null },
    rates: { ...SKIPPED, found: 0, expected: EXPECTED_KEY_COUNT, missingKeys: [] },
  };
}

function emptyResult(): RateCardChainResult {
  return {
    ok: false,
    errorCode: null,
    message: null,
    host: null,
    steps: skippedChainSteps(),
    quote: null,
    rates: [],
    missingKeys: [],
  };
}

function finishFailure(
  result: RateCardChainResult,
  code: RateCardErrorCode,
  host: string | null = null,
  message?: string
): RateCardChainResult {
  result.ok = false;
  result.errorCode = code;
  result.host = host;
  result.message = message ?? rateCardErrorMessage(code, host);
  return result;
}

/** HTTP status of an SDK error, read structurally; never reads the message or body. */
function sdkErrorStatus(e: unknown): number | null {
  if (!e || typeof e !== "object") return null;
  const err = e as { response?: { status?: unknown }; body?: { error?: { code?: unknown } } };
  for (const candidate of [err.response?.status, err.body?.error?.code]) {
    if (typeof candidate === "number" && Number.isFinite(candidate)) return candidate;
  }
  return null;
}

type VaultOutcome =
  | { ok: true; clientId: string; clientSecret: string }
  | { ok: false; code: RateCardErrorCode; httpStatus: number | null; message?: string; detail: StepDetail };

async function readClientCredentials(vaultCredentialId: string): Promise<VaultOutcome> {
  let details: { type?: unknown; username?: unknown; password?: unknown; token?: unknown };
  const started = Date.now();
  try {
    details = await credentialVaultClient.getCredentialsDetails({ id: vaultCredentialId });
  } catch (e) {
    const status = sdkErrorStatus(e);
    const detail = sdkErrorDetail(e, VAULT_ENDPOINT, elapsed(started));
    // 400: not AppEngine-scoped (only APP_ENGINE scope is supported for details).
    // 401/403: the calling user or this app may not use the entry (or the app scope is missing).
    // 404: no such entry.
    const code: RateCardErrorCode =
      status === 400
        ? "VAULT_NOT_APPENGINE_SCOPED"
        : status === 401 || status === 403
          ? "VAULT_FORBIDDEN"
          : status === 404
            ? "VAULT_NOT_FOUND"
            : "API_ERROR";
    return { ok: false, code, httpStatus: status, detail };
  }
  const durationMs = elapsed(started);
  const type = typeof details?.type === "string" ? details.type : null;
  // A 200 whose entry is unusable: the body holds the credential, so only the entry type is
  // returned, never the body.
  const okDetail = (): StepDetail => ({
    httpStatus: 200,
    method: "SDK",
    endpoint: VAULT_ENDPOINT,
    errorName: null,
    responseBody: JSON.stringify({ type: type ?? null, value: "[not shown: the entry value is a credential]" }, null, 2),
    responseTruncated: false,
    durationMs,
  });
  if (type === "TOKEN") {
    const value = typeof details.token === "string" ? details.token.trim() : "";
    const kind = classifyVaultTokenValue(value);
    if (kind === "accessToken") return { ok: false, code: "VAULT_HOLDS_ACCESS_TOKEN", httpStatus: 200, detail: okDetail() };
    const clientId = kind === "clientSecret" ? clientIdFromSecret(value) : null;
    if (!clientId) return { ok: false, code: "VAULT_UNRECOGNISED_VALUE", httpStatus: 200, detail: okDetail() };
    return { ok: true, clientId, clientSecret: value };
  }
  if (type !== "USERNAME_PASSWORD") return { ok: false, code: "VAULT_WRONG_TYPE", httpStatus: 200, detail: okDetail() };
  const clientId = typeof details.username === "string" ? details.username.trim() : "";
  const clientSecret = typeof details.password === "string" ? details.password : "";
  if (!clientId || !clientSecret) {
    return { ok: false, code: "VAULT_WRONG_TYPE", httpStatus: 200, message: VAULT_EMPTY_MESSAGE, detail: okDetail() };
  }
  return { ok: true, clientId, clientSecret };
}

type HttpOutcome =
  | { kind: "ok"; status: number; json: unknown; durationMs: number }
  /** Non-2xx, or a 2xx whose body isn't JSON. `body` is the raw text (sanitised by the caller). */
  | { kind: "http"; status: number; body: string | null; errorName: string | null; durationMs: number }
  | { kind: "network"; host: string; errorName: string | null; message: string | null; durationMs: number };

async function request(url: string, host: string, init: RequestInit): Promise<HttpOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      // Kept only to build the failing step's sanitised detail.
      let body: string | null = null;
      try {
        const raw: unknown = await res.text();
        body = typeof raw === "string" ? raw : null;
      } catch {
        body = null;
      }
      return { kind: "http", status: res.status, body, errorName: oauthErrorName(body), durationMs: elapsed(started) };
    }
    try {
      return { kind: "ok", status: res.status, json: (await res.json()) as unknown, durationMs: elapsed(started) };
    } catch (e) {
      return { kind: "http", status: res.status, body: null, errorName: errorNameOf(e), durationMs: elapsed(started) };
    }
  } catch (e) {
    // A host missing from Settings → External requests surfaces as a thrown fetch error. It
    // can't be told apart from DNS/TLS/timeout by status; the error name and (sanitised)
    // message go into the step detail, and the host tells the admin which allow-list entry
    // to check.
    return { kind: "network", host, errorName: errorNameOf(e), message: errorMessageOf(e), durationMs: elapsed(started) };
  } finally {
    clearTimeout(timer);
  }
}

function httpDetail(
  outcome: Exclude<HttpOutcome, { kind: "ok" }>,
  method: "GET" | "POST",
  endpoint: string,
  secrets: readonly (string | null | undefined)[]
): StepDetail {
  if (outcome.kind === "network") {
    return { httpStatus: null, method, endpoint, errorName: outcome.errorName, ...sanitiseResponseBody(outcome.message, secrets), durationMs: outcome.durationMs };
  }
  return { httpStatus: outcome.status, method, endpoint, errorName: outcome.errorName, ...sanitiseResponseBody(outcome.body, secrets), durationMs: outcome.durationMs };
}

type TokenOutcome = { ok: true; accessToken: string; httpStatus: number } | { ok: false; step: ChainStep };

async function exchangeClientCredentials(clientId: string, clientSecret: string, accountUuid: string): Promise<TokenOutcome> {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    scope: TOKEN_SCOPE,
    resource: `urn:dtaccount:${accountUuid}`,
  });
  const outcome = await request(SSO_TOKEN_URL, SSO_HOST, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
  });
  const secrets = [clientSecret, clientId];
  if (outcome.kind === "network") {
    return { ok: false, step: failStep("OUTBOUND_BLOCKED", null, outcome.host, httpDetail(outcome, "POST", SSO_TOKEN_ENDPOINT, secrets)) };
  }
  // SSO answers a bad client id/secret/resource with 400/401: both are AUTH_FAILED.
  if (outcome.kind === "http") {
    const detail = httpDetail(outcome, "POST", SSO_TOKEN_ENDPOINT, secrets);
    return { ok: false, step: failStep(outcome.status < 500 ? "AUTH_FAILED" : "API_ERROR", outcome.status, undefined, detail) };
  }
  const accessToken = (outcome.json as { access_token?: unknown } | null)?.access_token;
  if (typeof accessToken !== "string" || !accessToken) {
    // 200 without a token: the body is shown sanitised (credential fields redacted).
    const detail: StepDetail = {
      httpStatus: outcome.status,
      method: "POST",
      endpoint: SSO_TOKEN_ENDPOINT,
      errorName: null,
      ...sanitiseResponseBody(outcome.json, secrets),
      durationMs: outcome.durationMs,
    };
    return { ok: false, step: failStep("API_ERROR", outcome.status, undefined, detail) };
  }
  return { ok: true, accessToken, httpStatus: outcome.status };
}

/**
 * Runs vault → token → rate-cards → current quote → key mapping. Writes nothing. Inputs must
 * already be validated (normalizeAccountUuid / normalizeVaultCredentialId).
 */
export async function runRateCardChain(input: {
  accountUuid: string;
  vaultCredentialId: string;
  nowMs?: number;
}): Promise<RateCardChainResult> {
  const result = emptyResult();
  const { accountUuid, vaultCredentialId } = input;

  // 1. Vault entry (by ID)
  const vault = await readClientCredentials(vaultCredentialId);
  if (vault.ok === false) {
    result.steps.vault = failStep(vault.code, vault.httpStatus, undefined, vault.detail);
    return finishFailure(result, vault.code, null, vault.message);
  }
  result.steps.vault = pass(200);

  // 2. Bearer token (used once below, never kept)
  const token = await exchangeClientCredentials(vault.clientId, vault.clientSecret, accountUuid);
  if (token.ok === false) {
    result.steps.token = token.step;
    return finishFailure(result, token.step.errorCode ?? "API_ERROR", token.step.host ?? null);
  }
  result.steps.token = pass(token.httpStatus);

  // 3. Rate cards
  const rc = await request(`${ACCOUNT_API_BASE}/sub/v1/accounts/${encodeURIComponent(accountUuid)}/rate-cards`, ACCOUNT_API_HOST, {
    method: "GET",
    headers: { Authorization: `Bearer ${token.accessToken}`, Accept: "application/json" },
  });
  const rcEndpoint = rateCardsEndpoint(accountUuid);
  const rcSecrets = [vault.clientSecret, vault.clientId, token.accessToken];
  if (rc.kind === "network") {
    result.steps.rateCard = failStep("OUTBOUND_BLOCKED", null, rc.host, httpDetail(rc, "GET", rcEndpoint, rcSecrets));
    return finishFailure(result, "OUTBOUND_BLOCKED", rc.host);
  }
  if (rc.kind === "http") {
    // 401: token refused; 403: the client lacks account-uac-read or is from another account.
    const code: RateCardErrorCode = rc.status === 401 || rc.status === 403 ? "AUTH_FAILED" : "API_ERROR";
    result.steps.rateCard = failStep(code, rc.status, undefined, httpDetail(rc, "GET", rcEndpoint, rcSecrets));
    return finishFailure(result, code);
  }
  if (!Array.isArray(rc.json)) {
    // A failing step: its (unexpected, non-array) body is shown sanitised and capped.
    const detail: StepDetail = {
      httpStatus: rc.status,
      method: "GET",
      endpoint: rcEndpoint,
      errorName: null,
      ...sanitiseResponseBody(rc.json, rcSecrets),
      durationMs: rc.durationMs,
    };
    result.steps.rateCard = failStep("API_ERROR", rc.status, undefined, detail);
    return finishFailure(result, "API_ERROR");
  }
  result.steps.rateCard = pass(rc.status);

  // 4. Current licence period only
  const nowMs = input.nowMs ?? Date.now();
  const current = selectCurrentQuote(rc.json, nowMs);
  if (!current) {
    result.steps.currentQuote = { ...failStep("NO_CURRENT_QUOTE", null), quote: null, quoteCount: rc.json.length, matches: 0 };
    return finishFailure(result, "NO_CURRENT_QUOTE");
  }
  const quote = summariseQuote(current.quote);
  result.quote = quote;
  result.steps.currentQuote = { ...pass(null), quote, quoteCount: current.quoteCount, matches: current.matches };

  // 5. The 13 keys
  const mapped = mapCapabilities(current.quote, nowMs);
  result.rates = mapped.rates;
  result.missingKeys = mapped.missingKeys;
  if (mapped.rates.length === 0) {
    result.steps.rates = {
      ...failStep("NO_MATCHING_CAPABILITIES", null),
      found: 0,
      expected: EXPECTED_KEY_COUNT,
      missingKeys: mapped.missingKeys,
    };
    return finishFailure(result, "NO_MATCHING_CAPABILITIES");
  }
  result.steps.rates = { ...pass(null), found: mapped.rates.length, expected: EXPECTED_KEY_COUNT, missingKeys: mapped.missingKeys };
  result.ok = true;
  return result;
}
