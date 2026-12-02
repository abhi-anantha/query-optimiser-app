// Mirrors the return shapes of the Phase 8/8b/8c Rate Card Validation App Functions
// (api/rateCard*.function.ts, api/getRateCard.function.ts, api/setRateCard.function.ts).
// Kept as plain local types rather than importing from api/ — the UI bundle and the
// App Function sandbox are different runtimes/tsconfigs (same convention as
// types/inventory.ts, types/attribution.ts, types/recommendations.ts).

export interface MetricsQueryZeroCheckRow {
  execCount: number;
  totalScannedOnDemandGiB: number;
  isZero: boolean;
}

export interface RetainByBucketRow {
  bucketName: string;
  tableType: string | null;
  retentionDays: number | null;
  totalBilledGiB: number;
  estimatedCostUsd: number;
}

export interface IngestByBucketRow {
  bucketName: string;
  tableType: string | null;
  retentionDays: number | null;
  totalBilledGiB: number;
  estimatedCostUsd: number;
}

export interface RateCard {
  queryRatePerGib: number;
  ingestRatePerGib: number;
  retainStandardRatePerGibDay: number;
  retainRwiqRatePerGibDay: number;
}

export type DataType = "logs" | "events" | "traces" | "metrics";
export type Capability = "ingest" | "query" | "retain" | "retainIncludedQueries";
export type CapabilityKey =
  | "LOG_MANAGEMENT_INGEST"
  | "LOG_MANAGEMENT_ANALYZE"
  | "LOG_MANAGEMENT_RETAIN"
  | "LOG_MANAGEMENT_RETAIN_QUERY_INCLUDED"
  | "BUSINESS_EVENTS_INGEST"
  | "BUSINESS_EVENTS_ANALYZE"
  | "BUSINESS_EVENTS_RETAIN"
  | "TRACE_INGEST"
  | "TRACE_QUERY"
  | "TRACE_RETAIN"
  | "METRICS_INGEST"
  | "METRICS_QUERY"
  | "METRICS_EXTENDED_RETAIN";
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
export type RateCardFunctionErrorCode =
  | RateCardErrorCode
  | "NOT_SIGNED_IN"
  | "INVALID_INPUT"
  | "CONFLICT"
  | "IAM_WRITE_MISSING"
  | "STORE_UNAVAILABLE";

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
  value: number;
  unit: string | null;
  quotedUnitOfMeasure: string | null;
  included: boolean;
}

export interface EffectiveRate {
  key: CapabilityKey;
  dataType: DataType;
  capability: Capability;
  value: number;
  unit: string | null;
  included: boolean;
  source: "override" | "api" | "public";
}

export interface ApiRateCardView {
  quoteNumber: string | null;
  validFrom: string | null;
  validTo: string | null;
  currencyCode: string | null;
  fetchedAt: string;
  /** User ID; null for non-admins. */
  fetchedBy: string | null;
  rates: ApiRate[];
  missingKeys: CapabilityKey[];
}

export interface RateCardConnection {
  accountUuid: string;
  vaultCredentialId: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

/** getRateCard — every user. `connection` is present for admins only. */
export interface ResolvedRateCard {
  defaultRates: RateCard;
  overrideRates: RateCard | null;
  /** Unchanged shape: the resolved Logs rates every consumer reads. */
  effectiveRates: RateCard;
  source: "default" | "document" | "api";
  documentId: string | null;
  updatedAt: string | null;
  overrideEnabled: boolean;
  rates: Record<DataType, Partial<Record<Capability, EffectiveRate>>>;
  api: ApiRateCardView | null;
  /** Whole days since fetchedAt; null = never fetched. */
  staleDays: number | null;
  /** staleDays > 30. */
  stale: boolean;
  connectionConfigured: boolean;
  /** Admins only (absent for everyone else). */
  connection?: RateCardConnection | null;
}

export interface RateCardOverrideWarning {
  field: keyof RateCard;
  value: number;
  publicValue: number;
  message: string;
}

export interface SetRateCardResult {
  success: boolean;
  /** R1: enumerated error code (see types/adminAccess.ts ConfigErrorCode); `message` is its readable text. */
  code?: string;
  message?: string;
  rateCard?: ResolvedRateCard;
  /** R2: non-blocking warnings for entries > 100x or < 1/100 of the list price. */
  warnings?: RateCardOverrideWarning[];
}

export interface SetRateCardConnectionResult {
  success: boolean;
  connection?: RateCardConnection | null;
  code?: "NOT_SIGNED_IN" | "NOT_ADMIN" | "INVALID_INPUT" | "CONFLICT" | "IAM_WRITE_MISSING" | "STORE_UNAVAILABLE";
  message?: string;
}

/** A failing step's upstream call: status, call, sanitised body (server-side), timing. */
export interface StepDetail {
  httpStatus: number | null;
  method: "GET" | "POST" | "SDK";
  /** Host + path, or the SDK call (e.g. credentialVaultClient.getCredentialsDetails). */
  endpoint: string;
  /** Fetch/SDK error name or the OAuth `error` field (e.g. invalid_client). */
  errorName: string | null;
  /** Sanitised upstream body, at most 4,000 characters. */
  responseBody: string | null;
  responseTruncated: boolean;
  durationMs: number;
}

export interface ChainStep {
  status: "pass" | "fail" | "skipped";
  errorCode: RateCardErrorCode | null;
  httpStatus: number | null;
  host?: string;
  /** Failing vault/token/rateCard steps only. */
  detail?: StepDetail;
}

export interface TestRateCardConnectionResult {
  ok: boolean;
  errorCode: RateCardFunctionErrorCode | null;
  message: string | null;
  host: string | null;
  steps: {
    vault: ChainStep;
    token: ChainStep;
    rateCard: ChainStep;
    currentQuote: ChainStep & { quote: QuoteSummary | null; quoteCount: number | null; matches: number | null };
    rates: ChainStep & { found: number; expected: 13; missingKeys: CapabilityKey[] };
  };
  usedSaved: { accountUuid: boolean; vaultCredentialId: boolean };
  /** This success made the caller the first admin. */
  bootstrapped: boolean;
  bootstrapErrorCode: "NOT_SIGNED_IN" | "CONFLICT" | "IAM_WRITE_MISSING" | "STORE_UNAVAILABLE" | null;
}

export interface FetchRateCardResult {
  ok: boolean;
  errorCode: RateCardFunctionErrorCode | null;
  message: string | null;
  host: string | null;
  ratesUpdated: number;
  missingKeys: CapabilityKey[];
  quote: QuoteSummary | null;
  fetchedAt: string | null;
  /** The step that failed (null on success or on a refusal before the chain). */
  failedStep?: "vault" | "token" | "rateCard" | "currentQuote" | "rates" | "write" | null;
  /** The failing step's detail, when it made a call. */
  detail?: StepDetail | null;
}
