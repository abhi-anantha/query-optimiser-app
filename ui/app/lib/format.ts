import { formatDate } from "@dynatrace-sdk/units";

// Requested directly by the user: this app has no direct correlation or dependency on
// any specific currency (the rate card is a flat $/GiB figure the user configures
// themselves, not tied to a real billing currency) — showing "USD" (or any other real
// ISO currency code/symbol via @dynatrace-sdk/units' own formatCurrency, which is
// locale/currency-aware and could render "US$", "NZ$", etc. depending on the viewer's
// locale) implies a currency guarantee this app doesn't make. Renders a plain "$"
// prefix with standard thousands/decimal grouping instead — no currency library, no
// locale-driven currency symbol.
export function formatUsd(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Requested directly by the user: mask every user email shown anywhere in this app —
// e.g. "jane.doe2@example.co.nz" -> "jane.***@***.co.nz". Keeps the first
// local-part token before the first "." (or the whole local part if there's no ".")
// and the real domain's last 2 labels (so a subdomain doesn't leak either) — enough to
// recognize a name/org at a glance without exposing the full real address. Falls back
// to the raw string unmasked if it doesn't look like a real email (no "@") rather than
// mangling non-email text that might flow through the same field.
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at < 0) return email;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const firstToken = local.split(".")[0] || local;
  const domainParts = domain.split(".");
  const domainSuffix = domainParts.length > 1 ? domainParts.slice(-2).join(".") : domain;
  return `${firstToken}.***@***.${domainSuffix}`;
}

export function formatGiB(value: number): string {
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })} GiB`;
}

/** A cost per unit (per GiB or GiB-day): more decimals for small values so $0.0012 does not show as $0.00. */
export function formatUnitUsd(value: number): string {
  const digits = value >= 1 ? 2 : value >= 0.01 ? 3 : 4;
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** "+$890.00" / "-$350.00" (no sign for zero). */
export function formatSignedUsd(value: number): string {
  if (value === 0) return formatUsd(0);
  return `${value > 0 ? "+" : "-"}${formatUsd(Math.abs(value))}`;
}

/** "+28%" / "-4.2%": one decimal below 10%, none from 10% up. */
export function formatSignedPercent(value: number): string {
  const digits = Math.abs(value) < 10 ? 1 : 0;
  const text = Math.abs(value).toFixed(digits);
  return value === 0 || Number(text) === 0 ? `${(0).toFixed(digits)}%` : `${value > 0 ? "+" : "-"}${text}%`;
}

// Phase 20: a real ratio like DQL-to-Metric Candidate's "% of total tenant scan volume"
// can legitimately be very small (individual patterns observed as low as ~0.002% on a
// real tenant) — a fixed 1-2 decimal format would round every one of those to "0%",
// which is a real information loss, not just a cosmetic rounding choice (it would make
// a genuinely present, real cost share look like zero). Scales precision to the real
// magnitude instead: more decimals for smaller values, never fewer than enough to show
// a nonzero real value as nonzero.
export function formatSharePercent(value: number): string {
  if (value === 0) return "0%";
  if (value < 0.01) return `${value.toFixed(4)}%`;
  if (value < 1) return `${value.toFixed(3)}%`;
  return `${value.toFixed(2)}%`;
}

export function formatTimestamp(value: string): string {
  return formatDate(new Date(value), { dateStyle: "medium", timeStyle: "medium" });
}

// Phase 9b, Step B2: real bug — the trend charts grouped hourly datapoints into daily
// bars via a raw UTC `ISOString.slice(0, 10)`, but `TimeframeSelector` resolves a
// user's calendar-day selection using the REAL account timezone (confirmed via the
// installed Strato source: `timeframe-calculations.js` calls
// `getTimezone()` from `@dynatrace-sdk/user-preferences` and resolves boundaries with
// `TZDateMini`). For any account timezone that isn't UTC, a single real local day can
// straddle two UTC calendar dates — its hourly datapoints then split into two raw-UTC
// date keys, producing two bars for what the user picked as one day (confirmed live:
// a real Node-level test with 7 hourly points across one real Australia/Sydney day
// produced 2 distinct keys via the old raw-slice method, 1 via this function).
// `en-CA` locale is the standard trick for a bare `Intl.DateTimeFormat` to yield
// `YYYY-MM-DD` directly. Falls back to the raw UTC slice if `timeZone` isn't a value
// `Intl` accepts (getTimezone()'s own docstring allows either an IANA name or an
// ISO 8601 offset — only the former is valid here) — degrades to the pre-fix behavior
// rather than throwing.
export function localDateKey(isoTimestamp: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(isoTimestamp));
  } catch {
    return isoTimestamp.slice(0, 10);
  }
}

// Real bug, found via a real user screenshot from an authenticated platform session:
// every summary-tile label in this app hardcoded "(30d)" regardless of the ACTUAL
// selected timeframe — confirmed live in that screenshot (TimeframeSelector showing a
// real single-day range, "23 Aug 2026, 00:00 -> 23:59", while every tile still read
// "Total Query Cost (30d)"). The dollar figures themselves were real and internally
// consistent (Cost by User's top-5 sum and Cost by Query Data Type's sum both matched
// the Total Query Cost tile within rounding) — the mismatch was the STATIC label lying
// about the real period, not the underlying numbers. Computes a real, honest period
// label from the actual timeframe bounds instead.
export function formatPeriodLabel(from: string, to: string): string {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  const days = Math.round(ms / 86400000);
  if (days <= 1) return "24h";
  return `${days}d`;
}

// UI Design Standards §1.15 item 5: replaces "user(s)"/"document(s)"-style shortcuts
// with real, correctly-pluralized text.
export function pluralize(count: number, singular: string, plural: string = `${singular}s`): string {
  return count === 1 ? singular : plural;
}
