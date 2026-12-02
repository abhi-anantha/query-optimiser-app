import { formatDate } from "@dynatrace-sdk/units";
import type { CapabilityKey, EffectiveRate, RateCard, ResolvedRateCard } from "../types/rateCard";

// R2 rate card helpers (display only). Mirrors api/lib/rateCardModel.ts UUID_RE and
// VAULT_ID_RE so the Connection form can reject a malformed value before the server does
// (the server stays the authoritative validator).
export const ACCOUNT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const VAULT_ID_RE = /^CREDENTIALS_VAULT-[A-Za-z0-9]{1,46}$/;

export const ACCOUNT_UUID_INVALID = "Enter the account UUID (8-4-4-4-12 hexadecimal characters).";
export const VAULT_ID_INVALID = "Enter the vault credential ID (CREDENTIALS_VAULT- followed by letters and digits).";

/** Saved identifiers are shown masked: every character but the last 4 becomes a bullet. */
export function maskTail(value: string, keep = 4): string {
  if (value.length <= keep) return value;
  return `${"•".repeat(Math.min(value.length - keep, 12))}${value.slice(-keep)}`;
}

/** A per-unit rate. Same plain "$" prefix as formatUsd (lib/format.ts), but rates can be
 * as small as 9e-7 (Metrics ingest per data point), so precision follows the magnitude. */
export function formatRateValue(value: number): string {
  if (value >= 0.01) {
    return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
  }
  return `$${value.toLocaleString("en-US", { maximumSignificantDigits: 4, maximumFractionDigits: 12 })}`;
}

export function formatDateTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return formatDate(new Date(ms), { dateStyle: "medium", timeStyle: "short" });
}

/** Licence period dates are calendar days; shown in UTC so a midnight-UTC end is the right day. */
export function formatPeriodDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return formatDate(new Date(ms), { dateStyle: "medium", timeZone: "UTC" });
}

export function formatPeriod(from: string | null | undefined, to: string | null | undefined): string | null {
  const a = formatPeriodDate(from);
  const b = formatPeriodDate(to);
  if (!a && !b) return null;
  return `${a ?? "?"} – ${b ?? "?"}`;
}

/** Bug #7 (R4): the currency a rate is in. A rate from the fetched quote is in the quote's
 * currency; any other rate is shown against the USD public list prices.
 * R8: a manual override is entered in the active quote's currency once rates have been
 * fetched (it replaces a contracted rate), else in USD. */
export function rateCurrencyLabel(
  rateCard: Pick<ResolvedRateCard, "api"> | null | undefined,
  source: EffectiveRate["source"] | undefined
): string {
  if (source === "api") return rateCard?.api?.currencyCode ?? "USD";
  if (source === "override") return overrideCurrencyLabel(rateCard);
  return "USD (public list prices)";
}

/** R8 (bug #7): the currency manual override values are entered in. */
export function overrideCurrencyLabel(rateCard: Pick<ResolvedRateCard, "api"> | null | undefined): string {
  return rateCard?.api ? rateCard.api.currencyCode ?? "USD" : "USD";
}

/** R8: a per-unit rate without a currency symbol (the currency is in the column header). */
export function formatRateNumber(value: number): string {
  if (value >= 0.01) {
    return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  }
  return value.toLocaleString("en-US", { maximumSignificantDigits: 4, maximumFractionDigits: 12 });
}

/** R8 (display only): the public list price per capability key. Mirrors api/rateCard.ts
 * PUBLIC_RATES, which builds Logs, Events and Traces from the same four default rates. */
export function publicRateFor(
  defaultRates: RateCard,
  key: CapabilityKey
): { value: number; unit: string } {
  switch (key) {
    case "LOG_MANAGEMENT_INGEST":
    case "BUSINESS_EVENTS_INGEST":
    case "TRACE_INGEST":
      return { value: defaultRates.ingestRatePerGib, unit: "GiB" };
    case "LOG_MANAGEMENT_ANALYZE":
    case "BUSINESS_EVENTS_ANALYZE":
    case "TRACE_QUERY":
      return { value: defaultRates.queryRatePerGib, unit: "GiB scanned" };
    case "LOG_MANAGEMENT_RETAIN":
    case "BUSINESS_EVENTS_RETAIN":
    case "TRACE_RETAIN":
    case "METRICS_EXTENDED_RETAIN":
      return { value: defaultRates.retainStandardRatePerGibDay, unit: "GiB-day" };
    case "LOG_MANAGEMENT_RETAIN_QUERY_INCLUDED":
      return { value: defaultRates.retainRwiqRatePerGibDay, unit: "GiB-day" };
    case "METRICS_INGEST":
      return { value: 0.15 / 100_000, unit: "data point" };
    case "METRICS_QUERY":
      return { value: 0, unit: "GiB scanned" };
  }
}

/** The currency label(s) for a set of rates: one label when they agree, else each distinct one. */
export function ratesCurrencyLabel(
  rateCard: Pick<ResolvedRateCard, "api"> | null | undefined,
  rates: (EffectiveRate | undefined)[]
): string | null {
  const labels = Array.from(
    new Set(rates.filter((r): r is EffectiveRate => !!r && !r.included).map((r) => rateCurrencyLabel(rateCard, r.source)))
  );
  return labels.length > 0 ? labels.join(" / ") : null;
}
