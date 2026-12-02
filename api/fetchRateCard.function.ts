import { requireAdmin } from "./adminAccess";
import { loadRateCardConnection, saveFetchedRateCard, type RateCardConnection } from "./rateCard";
import { ConfigStoreError, errorCodeOf } from "./lib/configStore";
import {
  runRateCardChain,
  sdkErrorDetail,
  type RateCardChainResult,
  type StepDetail,
  type CapabilityKey,
  type QuoteSummary,
  type RateCardFunctionErrorCode,
} from "./lib/rateCardFetch";
import { functionErrorMessage } from "./lib/rateCardFunctions";

// R2 — "Fetch rates" (admin only, never automatic: U8). Uses the SAVED connection only (the
// browser sends no values), runs vault → token → rate-cards → current quote → key mapping,
// then stores the current quote's rates with quoteNumber, validFrom/validTo, currencyCode,
// fetchedAt and fetchedBy (user ID) through the R1 store (api/rateCard.ts →
// api/lib/configStore.ts writeConfig). Any failure writes nothing: the previous rates stay.
// Never returned: the client id, client secret, access token, or any successful upstream
// body. A failure returns the failing step and its sanitised `detail` (see rateCardFetch.ts).

export type FetchFailedStep = keyof RateCardChainResult["steps"] | "write";

export interface FetchRateCardResult {
  ok: boolean;
  errorCode: RateCardFunctionErrorCode | null;
  message: string | null;
  /** For OUTBOUND_BLOCKED: sso.dynatrace.com or api.dynatrace.com. */
  host: string | null;
  /** Number of the 13 capability rates stored (0 on failure). */
  ratesUpdated: number;
  missingKeys: CapabilityKey[];
  quote: QuoteSummary | null;
  fetchedAt: string | null;
  /** The step that failed (null on success or on a refusal before the chain). */
  failedStep: FetchFailedStep | null;
  /** The failing step's status, call, sanitised upstream body and timing, when it made a call. */
  detail: StepDetail | null;
}

const STORE_ENDPOINT = "appSettingsObjectsClient (rate-card store)";

function failure(
  code: RateCardFunctionErrorCode,
  host: string | null = null,
  message?: string,
  missingKeys: CapabilityKey[] = [],
  failedStep: FetchFailedStep | null = null,
  detail: StepDetail | null = null
): FetchRateCardResult {
  return {
    ok: false,
    errorCode: code,
    message: message ?? functionErrorMessage(code, host),
    host,
    ratesUpdated: 0,
    missingKeys,
    quote: null,
    fetchedAt: null,
    failedStep,
    detail,
  };
}

function chainFailure(chain: RateCardChainResult): { failedStep: FetchFailedStep | null; detail: StepDetail | null } {
  const order = ["vault", "token", "rateCard", "currentQuote", "rates"] as const;
  const key = order.find((k) => chain.steps[k].status === "fail") ?? null;
  return { failedStep: key, detail: key ? (chain.steps[key].detail ?? null) : null };
}

function writeDetail(error: unknown, durationMs: number): StepDetail {
  if (error instanceof ConfigStoreError && error.upstream) {
    return sdkErrorDetail(error.upstream.error, error.upstream.operation, durationMs);
  }
  return {
    httpStatus: null,
    method: "SDK",
    endpoint: STORE_ENDPOINT,
    errorName: error instanceof Error ? error.name : null,
    responseBody: error instanceof ConfigStoreError ? error.code : null,
    responseTruncated: false,
    durationMs,
  };
}

export default async function (): Promise<FetchRateCardResult> {
  const gate = await requireAdmin();
  if (gate.ok === false) return failure(gate.failure.code === "NOT_SIGNED_IN" ? "NOT_SIGNED_IN" : "NOT_ADMIN");

  let connection: RateCardConnection | null;
  try {
    const loaded = await loadRateCardConnection();
    if (!loaded.writable) return failure("STORE_UNAVAILABLE");
    connection = loaded.connection;
  } catch {
    return failure("STORE_UNAVAILABLE");
  }
  if (!connection) return failure("NOT_CONFIGURED");

  const chain = await runRateCardChain({ accountUuid: connection.accountUuid, vaultCredentialId: connection.vaultCredentialId });
  if (!chain.ok || !chain.quote) {
    const { failedStep, detail } = chainFailure(chain);
    return failure(chain.errorCode ?? "API_ERROR", chain.host, chain.message ?? undefined, chain.missingKeys, failedStep, detail);
  }

  const fetchedAt = new Date().toISOString();
  const writeStarted = Date.now();
  try {
    await saveFetchedRateCard(
      {
        quoteNumber: chain.quote.quoteNumber,
        validFrom: chain.quote.startTime,
        validTo: chain.quote.endTime,
        currencyCode: chain.quote.currencyCode,
        rates: chain.rates,
      },
      gate.caller.id,
      fetchedAt
    );
  } catch (error) {
    // writeConfig throws only CONFLICT / IAM_WRITE_MISSING / STORE_UNAVAILABLE.
    const code = errorCodeOf(error);
    const detail = writeDetail(error, Math.max(0, Math.round(Date.now() - writeStarted)));
    return failure(
      code === "CONFLICT" || code === "IAM_WRITE_MISSING" ? code : "STORE_UNAVAILABLE",
      null,
      undefined,
      chain.missingKeys,
      "write",
      detail
    );
  }

  return {
    ok: true,
    errorCode: null,
    message: null,
    host: null,
    ratesUpdated: chain.rates.length,
    missingKeys: chain.missingKeys,
    quote: chain.quote,
    fetchedAt,
    failedStep: null,
    detail: null,
  };
}
