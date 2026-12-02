import { createScopedMemo } from "./lib/requestMemo";
import {
  CONFIG_SCHEMA_IDS,
  ConfigStoreError,
  isStoreWritable,
  loadConfig,
  writeConfig,
} from "./lib/configStore";
import {
  CAPABILITY_KEYS,
  CAPABILITY_MAP,
  isCapabilityKey,
  normalizeAccountUuid,
  normalizeVaultCredentialId,
  parsePrice,
  type ApiRate,
  type Capability,
  type CapabilityKey,
  type DataType,
} from "./lib/rateCardModel";

// Phase 8c: reuses the sibling Anomaly Detector Optimiser app's already-validated
// editable-rate-card pattern (api/rateCard.ts, api/getRateCard.function.ts,
// api/setRateCard.function.ts, resolveRateCard/upsertRateCard, Document-service
// persistence) verbatim in mechanism — adapted here for Query Optimiser's real shape:
// 4 distinct rates (Query, Ingest, Retain standard, Retain RWIQ) instead of the
// sibling's single per-source-type rate.
//
// Dynatrace public rate card defaults — confirm against the current published rate
// before any production deployment, as list prices can change.
export const DEFAULT_RATES: RateCard = {
  queryRatePerGib: 0.0035,
  ingestRatePerGib: 0.2,
  retainStandardRatePerGibDay: 0.0007,
  retainRwiqRatePerGibDay: 0.02,
};

// The old private document (F1). R1 reads it only for the one-time migration into the
// shared store (and as a read-only fallback while the store can't be read); never written.
export const RATE_CARD_DOCUMENT_ID = "query-optimiser-rate-card-default";

export interface RateCard {
  queryRatePerGib: number;
  ingestRatePerGib: number;
  retainStandardRatePerGibDay: number;
  retainRwiqRatePerGibDay: number;
}

// Phase 26b: dropped the hardcoded `currency: "USD"` field this document type used to
// carry — this app has no dependency on any specific currency (rates are flat $/GiB
// figures in whatever currency terms the customer enters them), and this field was
// never read anywhere (write-only, confirmed via a real grep), so it was pure
// currency-assumption baggage in the persisted schema with no real purpose.
export interface RateCardDocumentContent {
  rates: RateCard;
  updatedAt: string;
}

// ---------------------------------------------------------------------------------------
// R2 — per data type rates, resolved per rate: override → api → public (U7).
//
// - override: only while the manual override is enabled (stored `overrideEnabled`; when it
//   was never set, it is on exactly when the saved rates differ from the public list prices,
//   which is how a saved rate card behaved before R2) and only for the Logs rates the admin
//   saved (the four legacy fields below; a null field is "not entered").
// - api: the current quote's rate from the last SUCCESSFUL fetchRateCard (a failed fetch
//   writes nothing, so the previous fetch stays in use).
// - public: the list price.
//
// Backward compatibility (until R3 prices per data type): every existing consumer reads
// `effectiveRates` (4 rates). They are the resolved LOGS rates. With no fetch stored, the
// result is exactly what it was before R2.

export type RateSource = "override" | "api" | "public";

export interface EffectiveRate {
  key: CapabilityKey;
  dataType: DataType;
  capability: Capability;
  value: number;
  /** The single unit `value` is priced in (display only; value-neutral). */
  unit: string | null;
  /** True when the value is 0 (e.g. Metrics query: included in Ingest & Process). */
  included: boolean;
  source: RateSource;
}

export type RatesByType = Record<DataType, Partial<Record<Capability, EffectiveRate>>>;

/** Public list price per key and the single unit it is priced in. Logs/Events/Traces reuse
 * DEFAULT_RATES (unchanged); Metrics ingest is the R0-b list price 0.15 per 100,000 data
 * points; Metrics query is included (0, MASTER locked decision). Metrics retain reuses the
 * Retain list price; its unit is not verified (R3 checks it before using it). */
export const PUBLIC_RATES: Record<CapabilityKey, { value: number; unit: string }> = {
  LOG_MANAGEMENT_INGEST: { value: DEFAULT_RATES.ingestRatePerGib, unit: "GiB" },
  LOG_MANAGEMENT_ANALYZE: { value: DEFAULT_RATES.queryRatePerGib, unit: "GiB scanned" },
  LOG_MANAGEMENT_RETAIN: { value: DEFAULT_RATES.retainStandardRatePerGibDay, unit: "GiB-day" },
  LOG_MANAGEMENT_RETAIN_QUERY_INCLUDED: { value: DEFAULT_RATES.retainRwiqRatePerGibDay, unit: "GiB-day" },
  BUSINESS_EVENTS_INGEST: { value: DEFAULT_RATES.ingestRatePerGib, unit: "GiB" },
  BUSINESS_EVENTS_ANALYZE: { value: DEFAULT_RATES.queryRatePerGib, unit: "GiB scanned" },
  BUSINESS_EVENTS_RETAIN: { value: DEFAULT_RATES.retainStandardRatePerGibDay, unit: "GiB-day" },
  TRACE_INGEST: { value: DEFAULT_RATES.ingestRatePerGib, unit: "GiB" },
  TRACE_QUERY: { value: DEFAULT_RATES.queryRatePerGib, unit: "GiB scanned" },
  TRACE_RETAIN: { value: DEFAULT_RATES.retainStandardRatePerGibDay, unit: "GiB-day" },
  METRICS_INGEST: { value: 0.15 / 100_000, unit: "data point" },
  METRICS_QUERY: { value: 0, unit: "GiB scanned" },
  METRICS_EXTENDED_RETAIN: { value: DEFAULT_RATES.retainStandardRatePerGibDay, unit: "GiB-day" },
};

/** The four legacy Logs rate fields and the capability key each one is. */
export const LEGACY_RATE_KEYS: Record<keyof RateCard, CapabilityKey> = {
  queryRatePerGib: "LOG_MANAGEMENT_ANALYZE",
  ingestRatePerGib: "LOG_MANAGEMENT_INGEST",
  retainStandardRatePerGibDay: "LOG_MANAGEMENT_RETAIN",
  retainRwiqRatePerGibDay: "LOG_MANAGEMENT_RETAIN_QUERY_INCLUDED",
};

/** Days after which the fetched rates are stale (U8: banner when the last fetch is > 30 days old). */
export const STALE_AFTER_DAYS = 30;
const DAY_MS = 86_400_000;

/** The last successful fetch, as every user sees it (fetchedBy only for admins). */
export interface ApiRateCardView {
  quoteNumber: string | null;
  validFrom: string | null;
  validTo: string | null;
  currencyCode: string | null;
  fetchedAt: string;
  /** User ID of the admin who fetched. Null for non-admins (omitted). */
  fetchedBy: string | null;
  rates: ApiRate[];
  missingKeys: CapabilityKey[];
}

/** Admin-only connection identifiers (not secrets). */
export interface RateCardConnection {
  accountUuid: string;
  vaultCredentialId: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface ResolvedRateCard {
  defaultRates: RateCard;
  overrideRates: RateCard | null;
  /** The four rates every existing consumer reads: the resolved Logs rates. */
  effectiveRates: RateCard;
  /** "document" = a saved override is in effect for at least one Logs rate (name kept for the
   * UI); "api" = no override, at least one Logs rate from the fetched rate card; "default" =
   * public list prices only. */
  source: "default" | "document" | "api";
  /** The App Settings object ID (or the old document ID while served read-only from it). */
  documentId: string | null;
  updatedAt: string | null;
  // R2 (additive) ---------------------------------------------------------------------
  /** Whether the manual override is on (see header). */
  overrideEnabled: boolean;
  /** Every type/capability, resolved override → api → public, with its source. */
  rates: RatesByType;
  /** The last successful fetch, or null when never fetched. */
  api: ApiRateCardView | null;
  /** Whole days since the last successful fetch; null when never fetched. */
  staleDays: number | null;
  /** True when staleDays > STALE_AFTER_DAYS. */
  stale: boolean;
  /** True when an account UUID and a vault credential ID are saved. Values: admins only. */
  connectionConfigured: boolean;
}

/** getRateCard's view for an admin: adds the connection identifiers and api.fetchedBy. */
export interface AdminResolvedRateCard extends ResolvedRateCard {
  connection: RateCardConnection | null;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

// R2: value-neutral (U12) — no upper cap on a saved rate (MAX_REASONABLE_RATE removed). A
// saved rate must still be a positive finite number; anything else falls back. Manual entries
// far from the list price get a non-blocking warning instead (overrideWarnings).
function normalizeRate(value: unknown, fallback: number): number {
  if (isPositiveFiniteNumber(value)) return value;
  return fallback;
}

function isEffectivelyDefault(rates: RateCard): boolean {
  const eps = 1e-12;
  return (
    Math.abs(rates.queryRatePerGib - DEFAULT_RATES.queryRatePerGib) < eps &&
    Math.abs(rates.ingestRatePerGib - DEFAULT_RATES.ingestRatePerGib) < eps &&
    Math.abs(rates.retainStandardRatePerGibDay - DEFAULT_RATES.retainStandardRatePerGibDay) < eps &&
    Math.abs(rates.retainRwiqRatePerGibDay - DEFAULT_RATES.retainRwiqRatePerGibDay) < eps
  );
}

// R1: the rate card lives in the shared App Settings object (schema `rate-card`), read by
// every user, so every user prices with the same saved rates (U20). Each rate is stored as
// the number that was saved (or null when the old document held no usable number); the
// read path below applies exactly the same normalisation as before, so cost figures and
// the licensing advisor's "configured" check behave as they did with the document.
// R2 adds `overrideEnabled`, `connection` and `api` (settings/schemas/rate-card.schema.json).
// Every write stores the complete value (fullStoredValue), so no write drops another's fields.
interface StoredConnectionValue {
  accountUuid?: string | null;
  vaultCredentialId?: string | null;
  updatedBy?: string | null;
  updatedAt?: string | null;
}

interface StoredApiValue {
  quoteNumber?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  currencyCode?: string | null;
  fetchedAt?: string | null;
  fetchedBy?: string | null;
  rates?: unknown[];
  missingKeys?: unknown[];
}

interface StoredRateCardValue {
  queryRatePerGib?: number | null;
  ingestRatePerGib?: number | null;
  retainStandardRatePerGibDay?: number | null;
  retainRwiqRatePerGibDay?: number | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
  overrideEnabled?: boolean | null;
  connection?: StoredConnectionValue | null;
  api?: StoredApiValue | null;
}

const RATE_KEYS: (keyof RateCard)[] = [
  "queryRatePerGib",
  "ingestRatePerGib",
  "retainStandardRatePerGibDay",
  "retainRwiqRatePerGibDay",
];

/** A stored number must satisfy the schema (finite, >= 0); anything else is stored as null,
 * which the read path normalises exactly as it normalised the invalid value. */
function storableRate(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

/** One-time migration: old document content -> stored value, rates kept identical. */
export function rateCardFromLegacy(content: unknown): StoredRateCardValue | null {
  const parsed = (content ?? {}) as Partial<RateCardDocumentContent>;
  if (!parsed || typeof parsed !== "object" || !parsed.rates || typeof parsed.rates !== "object") return null;
  const rates = parsed.rates as unknown as Record<string, unknown>;
  const value: StoredRateCardValue = {
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    updatedBy: null,
  };
  for (const key of RATE_KEYS) value[key] = storableRate(rates[key]);
  return value;
}

function normalizeStoredRates(saved: StoredRateCardValue): RateCard {
  return {
    queryRatePerGib: normalizeRate(saved.queryRatePerGib, DEFAULT_RATES.queryRatePerGib),
    ingestRatePerGib: normalizeRate(saved.ingestRatePerGib, DEFAULT_RATES.ingestRatePerGib),
    retainStandardRatePerGibDay: normalizeRate(
      saved.retainStandardRatePerGibDay,
      DEFAULT_RATES.retainStandardRatePerGibDay
    ),
    retainRwiqRatePerGibDay: normalizeRate(
      saved.retainRwiqRatePerGibDay,
      DEFAULT_RATES.retainRwiqRatePerGibDay
    ),
  };
}

/** The stored connection, or null unless both identifiers are valid. */
export function connectionOf(saved: StoredRateCardValue | null | undefined): RateCardConnection | null {
  const c = saved?.connection;
  if (!c || typeof c !== "object") return null;
  const accountUuid = normalizeAccountUuid(c.accountUuid);
  const vaultCredentialId = normalizeVaultCredentialId(c.vaultCredentialId);
  if (!accountUuid || !vaultCredentialId) return null;
  return { accountUuid, vaultCredentialId, updatedBy: text(c.updatedBy, 128), updatedAt: text(c.updatedAt, 64) };
}

function apiRateOf(raw: unknown): ApiRate | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isCapabilityKey(r.key)) return null;
  const value = parsePrice(r.value);
  if (value === null) return null;
  return {
    key: r.key,
    dataType: CAPABILITY_MAP[r.key].dataType,
    capability: CAPABILITY_MAP[r.key].capability,
    value,
    unit: text(r.unit, 100),
    quotedUnitOfMeasure: text(r.quotedUnitOfMeasure, 100),
    included: value === 0,
  };
}

/** The last successful fetch, or null (never fetched, or nothing usable stored). */
export function apiSnapshotOf(saved: StoredRateCardValue | null | undefined): (ApiRateCardView & { fetchedBy: string | null }) | null {
  const a = saved?.api;
  if (!a || typeof a !== "object") return null;
  const fetchedAt = text(a.fetchedAt, 64);
  if (!fetchedAt || !Number.isFinite(Date.parse(fetchedAt))) return null;
  const seen = new Set<CapabilityKey>();
  const rates: ApiRate[] = [];
  for (const raw of Array.isArray(a.rates) ? a.rates : []) {
    const rate = apiRateOf(raw);
    if (!rate || seen.has(rate.key)) continue;
    seen.add(rate.key);
    rates.push(rate);
  }
  if (rates.length === 0) return null;
  return {
    quoteNumber: text(a.quoteNumber, 64),
    validFrom: text(a.validFrom, 64),
    validTo: text(a.validTo, 64),
    currencyCode: text(a.currencyCode, 8),
    fetchedAt,
    fetchedBy: text(a.fetchedBy, 128),
    rates,
    missingKeys: CAPABILITY_KEYS.filter((k) => !seen.has(k)),
  };
}

/** Whether the manual override is on (see header). */
export function isOverrideEnabled(saved: StoredRateCardValue | null | undefined): boolean {
  if (!saved) return false;
  if (typeof saved.overrideEnabled === "boolean") return saved.overrideEnabled;
  return !isEffectivelyDefault(normalizeStoredRates(saved));
}

/** Whole days since `fetchedAt`; null when never fetched. */
export function staleDaysOf(fetchedAt: string | null | undefined, nowMs: number): number | null {
  if (!fetchedAt) return null;
  const at = Date.parse(fetchedAt);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((nowMs - at) / DAY_MS));
}

export function isStale(staleDays: number | null): boolean {
  return staleDays !== null && staleDays > STALE_AFTER_DAYS;
}

/**
 * Pure resolution (unit-tested). `saved` = the stored value (null when nothing is stored);
 * `api` = the last successful fetch (null when never fetched).
 */
export function resolveRates(
  saved: StoredRateCardValue | null,
  api: Pick<ApiRateCardView, "rates"> | null
): { rates: RatesByType; effectiveRates: RateCard; overrideEnabled: boolean; usedOverride: boolean; usedApi: boolean } {
  const overrideEnabled = isOverrideEnabled(saved);
  const overrides = new Map<CapabilityKey, number>();
  if (saved && overrideEnabled) {
    for (const field of RATE_KEYS) {
      const value = saved[field];
      if (isPositiveFiniteNumber(value)) overrides.set(LEGACY_RATE_KEYS[field], value);
    }
  }
  const apiRates = new Map<CapabilityKey, ApiRate>((api?.rates ?? []).map((r) => [r.key, r]));

  const rates: RatesByType = { logs: {}, events: {}, traces: {}, metrics: {} };
  const byKey = new Map<CapabilityKey, EffectiveRate>();
  let usedOverride = false;
  let usedApi = false;
  for (const key of CAPABILITY_KEYS) {
    const { dataType, capability } = CAPABILITY_MAP[key];
    const override = overrides.get(key);
    const fetched = apiRates.get(key);
    let rate: EffectiveRate;
    if (override !== undefined) {
      rate = { key, dataType, capability, value: override, unit: PUBLIC_RATES[key].unit, included: false, source: "override" };
      if (dataType === "logs") usedOverride = true;
    } else if (fetched) {
      rate = { key, dataType, capability, value: fetched.value, unit: fetched.unit ?? PUBLIC_RATES[key].unit, included: fetched.included, source: "api" };
      if (dataType === "logs") usedApi = true;
    } else {
      const pub = PUBLIC_RATES[key];
      rate = { key, dataType, capability, value: pub.value, unit: pub.unit, included: pub.value === 0, source: "public" };
    }
    rates[dataType][capability] = rate;
    byKey.set(key, rate);
  }

  // Every key is filled by the loop above (all 13 keys); the fallback only satisfies the types.
  const valueOf = (key: CapabilityKey): number => byKey.get(key)?.value ?? PUBLIC_RATES[key].value;
  const effectiveRates: RateCard = {
    queryRatePerGib: valueOf(LEGACY_RATE_KEYS.queryRatePerGib),
    ingestRatePerGib: valueOf(LEGACY_RATE_KEYS.ingestRatePerGib),
    retainStandardRatePerGibDay: valueOf(LEGACY_RATE_KEYS.retainStandardRatePerGibDay),
    retainRwiqRatePerGibDay: valueOf(LEGACY_RATE_KEYS.retainRwiqRatePerGibDay),
  };
  return { rates, effectiveRates, overrideEnabled, usedOverride, usedApi };
}

/** Non-blocking warnings for a manual entry > 100× or < 1/100 of the public list price. */
export interface OverrideWarning {
  field: keyof RateCard;
  value: number;
  publicValue: number;
  message: string;
}

export const OVERRIDE_WARNING_FACTOR = 100;

export function overrideWarnings(input: Partial<Record<keyof RateCard, number | null>>): OverrideWarning[] {
  const warnings: OverrideWarning[] = [];
  for (const field of RATE_KEYS) {
    const value = input[field];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const publicValue = DEFAULT_RATES[field];
    // Compared as a ratio with a tiny tolerance, so exactly 100× / 1/100 never warns because
    // of floating-point rounding.
    const ratio = value / publicValue;
    if (ratio > OVERRIDE_WARNING_FACTOR * (1 + 1e-9)) {
      warnings.push({ field, value, publicValue, message: `${value} is more than ${OVERRIDE_WARNING_FACTOR}× the public list price (${publicValue}). Check the value; it was saved.` });
    } else if (ratio < (1 / OVERRIDE_WARNING_FACTOR) * (1 - 1e-9)) {
      warnings.push({ field, value, publicValue, message: `${value} is less than 1/${OVERRIDE_WARNING_FACTOR} of the public list price (${publicValue}). Check the value; it was saved.` });
    }
  }
  return warnings;
}

// ---------------------------------------------------------------------------------------
// Store access

async function loadSavedRateCard() {
  return loadConfig<StoredRateCardValue>({
    schemaId: CONFIG_SCHEMA_IDS.rateCard,
    legacyDocumentId: RATE_CARD_DOCUMENT_ID,
    fromLegacy: (content) => rateCardFromLegacy(content),
  });
}

/** The complete stored value (every schema field), so a write never drops another write's fields. */
function fullStoredValue(v: StoredRateCardValue): Record<string, unknown> {
  const c = v.connection ?? null;
  const a = v.api ?? null;
  const connection = {
    accountUuid: normalizeAccountUuid(c?.accountUuid),
    vaultCredentialId: normalizeVaultCredentialId(c?.vaultCredentialId),
    updatedBy: text(c?.updatedBy, 128),
    updatedAt: text(c?.updatedAt, 64),
  };
  const snapshot = apiSnapshotOf({ api: a });
  const api = snapshot
    ? {
        quoteNumber: snapshot.quoteNumber,
        validFrom: snapshot.validFrom,
        validTo: snapshot.validTo,
        currencyCode: snapshot.currencyCode,
        fetchedAt: snapshot.fetchedAt,
        fetchedBy: snapshot.fetchedBy,
        rates: snapshot.rates.map((r) => ({
          key: r.key,
          dataType: r.dataType,
          capability: r.capability,
          value: r.value,
          unit: r.unit,
          quotedUnitOfMeasure: r.quotedUnitOfMeasure,
          included: r.included,
        })),
        missingKeys: snapshot.missingKeys,
      }
    : { quoteNumber: null, validFrom: null, validTo: null, currencyCode: null, fetchedAt: null, fetchedBy: null, rates: [], missingKeys: [] };
  return {
    queryRatePerGib: storableRate(v.queryRatePerGib),
    ingestRatePerGib: storableRate(v.ingestRatePerGib),
    retainStandardRatePerGibDay: storableRate(v.retainStandardRatePerGibDay),
    retainRwiqRatePerGibDay: storableRate(v.retainRwiqRatePerGibDay),
    updatedAt: text(v.updatedAt, 64),
    updatedBy: text(v.updatedBy, 128),
    overrideEnabled: typeof v.overrideEnabled === "boolean" ? v.overrideEnabled : null,
    connection,
    api,
  };
}

interface RateCardResolution {
  view: ResolvedRateCard;
  connection: RateCardConnection | null;
  fetchedBy: string | null;
}

// Q20-P — real, live-measured: one Asset Workspace request resolved the rate card ~5-8
// times (the summary itself, two finding-type functions, both censuses), each a list +
// metadata + content round trip. A short per-user memo (see api/lib/requestMemo.ts) makes
// that one resolution per request; every write below clears it.
const RATE_CARD_MEMO_TTL_MS = 10_000;
const rateCardMemo = createScopedMemo<RateCardResolution>(RATE_CARD_MEMO_TTL_MS, 50);

/** The rate card every user sees (no connection identifiers, no fetchedBy). */
export async function resolveRateCard(): Promise<ResolvedRateCard> {
  return (await rateCardMemo.get("rate-card", resolveRateCardUncached)).view;
}

function adminViewOf(resolved: RateCardResolution): AdminResolvedRateCard {
  const view = resolved.view;
  return {
    ...view,
    api: view.api ? { ...view.api, fetchedBy: resolved.fetchedBy } : null,
    connection: resolved.connection,
  };
}

/** R3 speed check: getRateCard reads the rate card while the admin check runs, then returns
 * the admin view (adds connection and api.fetchedBy) only when `isAdmin` resolves true,
 * else the same view as resolveRateCard. */
export async function resolveRateCardForCaller(
  isAdmin: Promise<boolean>
): Promise<ResolvedRateCard | AdminResolvedRateCard> {
  const [resolved, admin] = await Promise.all([rateCardMemo.get("rate-card", resolveRateCardUncached), isAdmin]);
  return admin ? adminViewOf(resolved) : resolved.view;
}

export function buildResolution(
  saved: StoredRateCardValue | null,
  documentId: string | null,
  nowMs: number
): RateCardResolution {
  const snapshot = apiSnapshotOf(saved);
  const resolved = resolveRates(saved, snapshot);
  const staleDays = staleDaysOf(snapshot?.fetchedAt, nowMs);
  const connection = connectionOf(saved);
  const normalized = saved ? normalizeStoredRates(saved) : null;
  const view: ResolvedRateCard = {
    defaultRates: DEFAULT_RATES,
    overrideRates: resolved.usedOverride && normalized ? normalized : null,
    effectiveRates: resolved.usedOverride || resolved.usedApi ? resolved.effectiveRates : DEFAULT_RATES,
    source: resolved.usedOverride ? "document" : resolved.usedApi ? "api" : "default",
    documentId: saved ? documentId : null,
    updatedAt: saved ? (saved.updatedAt ?? new Date(nowMs).toISOString()) : null,
    overrideEnabled: resolved.overrideEnabled,
    rates: resolved.rates,
    api: snapshot ? { ...snapshot, fetchedBy: null } : null,
    staleDays,
    stale: isStale(staleDays),
    connectionConfigured: connection !== null,
  };
  return { view, connection, fetchedBy: snapshot?.fetchedBy ?? null };
}

async function resolveRateCardUncached(): Promise<RateCardResolution> {
  let saved: StoredRateCardValue | null = null;
  let documentId: string | null = null;
  try {
    const loaded = await loadSavedRateCard();
    if (loaded.value) {
      saved = loaded.value;
      documentId = loaded.status === "stored" ? loaded.stored.objectId : RATE_CARD_DOCUMENT_ID;
    }
  } catch {
    saved = null;
  }
  return buildResolution(saved, documentId, Date.now());
}

/** Saved rates only, including explicitly saved rates that happen to equal list prices. */
export async function resolveConfiguredLogLicensingRates() {
  let saved: StoredRateCardValue | null = null;
  try {
    saved = (await loadSavedRateCard()).value;
  } catch {
    saved = null;
  }
  // The licensing advisor must never substitute example prices for missing rates.
  const complete =
    !!saved &&
    [saved.queryRatePerGib, saved.retainStandardRatePerGibDay, saved.retainRwiqRatePerGibDay].every((value) =>
      isPositiveFiniteNumber(value)
    );
  if (!saved || !complete) return {
    status: "unavailable" as const,
    message: "Save all three licensing rates in Administrative Settings. A complete saved rate card could not be read.",
  };
  const rates = normalizeStoredRates(saved);
  return {
    status: "ready" as const,
    rates: {
      retain: rates.retainStandardRatePerGibDay,
      query: rates.queryRatePerGib,
      retainIncluded: rates.retainRwiqRatePerGibDay,
    },
    updatedAt: saved.updatedAt ?? new Date().toISOString(),
  };
}

/**
 * Reads the stored value (uncached, with its version), applies `patch`, and writes the
 * complete value. Throws ConfigStoreError (CONFLICT / IAM_WRITE_MISSING / STORE_UNAVAILABLE).
 */
async function patchRateCard(patch: (current: StoredRateCardValue | null) => StoredRateCardValue): Promise<void> {
  // Uncached: a write must start from the stored value (and its version), never a memoised read.
  const loaded = await loadSavedRateCard();
  if (!isStoreWritable(loaded)) throw new ConfigStoreError("STORE_UNAVAILABLE");
  const next = patch(loaded.value);
  rateCardMemo.clear();
  try {
    await writeConfig(CONFIG_SCHEMA_IDS.rateCard, fullStoredValue(next), loaded.stored);
  } finally {
    rateCardMemo.clear();
  }
}

export type RateCardInput = Partial<Record<keyof RateCard, number | null>>;

/** Writes the manual rates. Callers must have passed the server-side admin check
 * (api/setRateCard.function.ts). A number replaces that rate, `null` clears it (not
 * entered: the fetched or public rate applies), an omitted field keeps the saved rate.
 * `overrideEnabled` undefined keeps the stored setting. Throws ConfigStoreError. */
export async function upsertRateCard(
  input: RateCardInput,
  updatedBy: string | null = null,
  options: { overrideEnabled?: boolean } = {}
): Promise<ResolvedRateCard> {
  await patchRateCard((current) => {
    // Same base as before R1: the saved rates (normalised), or the defaults when none.
    const base = current ? normalizeStoredRates(current) : DEFAULT_RATES;
    const rates: Record<keyof RateCard, number | null> = {
      queryRatePerGib: base.queryRatePerGib,
      ingestRatePerGib: base.ingestRatePerGib,
      retainStandardRatePerGibDay: base.retainStandardRatePerGibDay,
      retainRwiqRatePerGibDay: base.retainRwiqRatePerGibDay,
    };
    for (const field of RATE_KEYS) {
      const value = input[field];
      if (value === null) rates[field] = null;
      else if (value !== undefined) rates[field] = normalizeRate(value, base[field]);
    }
    return {
      ...(current ?? {}),
      ...rates,
      updatedAt: new Date().toISOString(),
      updatedBy,
      overrideEnabled: options.overrideEnabled ?? current?.overrideEnabled ?? null,
    };
  });
  return resolveRateCard();
}

export async function resetRateCard(updatedBy: string | null = null): Promise<ResolvedRateCard> {
  return upsertRateCard(DEFAULT_RATES, updatedBy, { overrideEnabled: false });
}

/** Saves (or clears, with null) the connection identifiers. Admin-gated by the caller. */
export async function saveRateCardConnection(
  connection: { accountUuid: string; vaultCredentialId: string } | null,
  updatedBy: string
): Promise<RateCardConnection | null> {
  const updatedAt = new Date().toISOString();
  const stored: StoredConnectionValue = connection
    ? { accountUuid: connection.accountUuid, vaultCredentialId: connection.vaultCredentialId, updatedBy, updatedAt }
    : { accountUuid: null, vaultCredentialId: null, updatedBy, updatedAt };
  await patchRateCard((current) => ({ ...(current ?? {}), connection: stored }));
  return connection ? { ...connection, updatedBy, updatedAt } : null;
}

/** The stored connection (uncached). Throws ConfigStoreError when the store can't be read. */
export async function loadRateCardConnection(): Promise<{ connection: RateCardConnection | null; writable: boolean }> {
  const loaded = await loadSavedRateCard();
  return { connection: connectionOf(loaded.value), writable: isStoreWritable(loaded) };
}

/** Stores a successful fetch. Only called after the whole chain succeeded (fetchRateCard). */
export async function saveFetchedRateCard(
  fetched: {
    quoteNumber: string | null;
    validFrom: string | null;
    validTo: string | null;
    currencyCode: string | null;
    rates: ApiRate[];
  },
  fetchedBy: string,
  fetchedAt: string = new Date().toISOString()
): Promise<void> {
  await patchRateCard((current) => ({
    ...(current ?? {}),
    api: {
      quoteNumber: fetched.quoteNumber,
      validFrom: fetched.validFrom,
      validTo: fetched.validTo,
      currencyCode: fetched.currencyCode,
      fetchedAt,
      fetchedBy,
      rates: fetched.rates,
      missingKeys: [],
    },
  }));
}
