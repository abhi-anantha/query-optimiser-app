// R3 — per data type rates. Every cost figure picks the rate of its row's data type from the
// R2 resolution (override → api → public, api/rateCard.ts `rates`). Pure: no SDK, no network,
// and only TYPE imports from ../rateCard, so modules whose tests mock "../rateCard" (with just
// `resolveRateCard`) can still use it.
//
// Data type of a row:
// - billing events: the `event.type` prefix (Log* / Trace* / Event* / Metric*), never the
//   bucket's table (R0-b, bucket_type_mapping.json). Business events are billed as
//   "Events - …" (event.billing.category "Business events") and price as Events.
// - query executions (estimates from scanned bytes): the `table` queried
//   (logs / spans / events / bizevents / security.events / metrics).
// - anything else (e.g. "Digital Experience Monitoring - Query", a table outside the four
//   types): no Logs/Events/Traces/Metrics rate exists for it (R2 maps only those keys), so it
//   keeps the Logs rate it was priced at before R3. The Query total is unchanged by design.
//
// Units: ingest is per GiB except Metrics, which is per data point; query per GiB scanned;
// retain per GiB-day.

import type { Capability, DataType } from "./rateCardModel";

/** The minimum of a resolved rate card this module reads (structural, so test mocks that only
 * carry `effectiveRates` still work: every missing per-type rate falls back as before R3). */
export interface RateCardLike {
  effectiveRates: {
    queryRatePerGib: number;
    ingestRatePerGib?: number;
    retainStandardRatePerGibDay?: number;
    retainRwiqRatePerGibDay?: number;
  };
  rates?: Partial<Record<DataType, Partial<Record<Capability, { value: number } | undefined>>>>;
}

export interface TypeRates {
  /** Per GiB ingested; Metrics per data point. */
  ingest: Record<DataType, number>;
  /** Per GiB scanned (billed). Metrics query is included (0) unless a rate card says otherwise. */
  query: Record<DataType, number>;
  /** Per GiB-day, standard retention. */
  retain: Record<DataType, number>;
  /** Per GiB-day, Logs "Retain with Included Queries" (the only RWIQ tier). */
  retainRwiq: number;
}

/** Public list prices used only when a rate card carries no per-type rate at all (the pre-R2
 * shape some test mocks still return). Kept equal to api/rateCard.ts PUBLIC_RATES. */
const FALLBACK_PUBLIC = {
  ingestPerGib: 0.2,
  queryPerGib: 0.0035,
  retainPerGibDay: 0.0007,
  retainRwiqPerGibDay: 0.02,
  metricsIngestPerDataPoint: 0.15 / 100_000,
} as const;

/** Display label used by the Overview functions' `dataType` field. */
export const DATA_TYPE_LABEL: Record<DataType, "Logs" | "Events" | "Traces" | "Metrics"> = {
  logs: "Logs",
  events: "Events",
  traces: "Traces",
  metrics: "Metrics",
};

export type DataTypeLabel = "Logs" | "Events" | "Traces" | "Metrics" | "Other";

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** The per-type rates of a resolved rate card. */
export function typeRatesOf(rateCard: RateCardLike): TypeRates {
  const eff = rateCard.effectiveRates;
  const legacy = {
    ingest: finiteNonNegative(eff.ingestRatePerGib) ?? FALLBACK_PUBLIC.ingestPerGib,
    query: finiteNonNegative(eff.queryRatePerGib) ?? FALLBACK_PUBLIC.queryPerGib,
    retain: finiteNonNegative(eff.retainStandardRatePerGibDay) ?? FALLBACK_PUBLIC.retainPerGibDay,
    retainRwiq: finiteNonNegative(eff.retainRwiqRatePerGibDay) ?? FALLBACK_PUBLIC.retainRwiqPerGibDay,
  };
  const pick = (type: DataType, capability: Capability, fallback: number): number =>
    finiteNonNegative(rateCard.rates?.[type]?.[capability]?.value) ?? fallback;
  return {
    ingest: {
      logs: pick("logs", "ingest", legacy.ingest),
      events: pick("events", "ingest", legacy.ingest),
      traces: pick("traces", "ingest", legacy.ingest),
      metrics: pick("metrics", "ingest", FALLBACK_PUBLIC.metricsIngestPerDataPoint),
    },
    query: {
      logs: pick("logs", "query", legacy.query),
      events: pick("events", "query", legacy.query),
      traces: pick("traces", "query", legacy.query),
      // MASTER locked decision: Metrics queries are $0 ("included in Ingest & Process").
      metrics: pick("metrics", "query", 0),
    },
    retain: {
      logs: pick("logs", "retain", legacy.retain),
      events: pick("events", "retain", legacy.retain),
      traces: pick("traces", "retain", legacy.retain),
      metrics: pick("metrics", "retain", legacy.retain),
    },
    retainRwiq: pick("logs", "retainIncludedQueries", legacy.retainRwiq),
  };
}

/** Billing `event.type` → data type (null = none of the four, e.g. DEM query). */
export function dataTypeOfEventType(eventType: string | null | undefined): DataType | null {
  if (typeof eventType !== "string") return null;
  if (eventType.startsWith("Log")) return "logs";
  if (eventType.startsWith("Trace")) return "traces";
  if (eventType.startsWith("Event")) return "events";
  if (eventType.startsWith("Metric")) return "metrics";
  return null;
}

/** Grail table queried → data type (null = none of the four). */
export function dataTypeOfTable(table: string | null | undefined): DataType | null {
  switch (table) {
    case "logs":
      return "logs";
    case "spans":
      return "traces";
    case "events":
    case "bizevents":
    case "security.events":
      return "events";
    case "metrics":
      return "metrics";
    default:
      return null;
  }
}

export function labelOf(type: DataType | null): DataTypeLabel {
  return type ? DATA_TYPE_LABEL[type] : "Other";
}

/** Query rate for a data type; "other" keeps the Logs rate (pre-R3 behaviour). */
export function queryRateFor(rates: TypeRates, type: DataType | null): number {
  return rates.query[type ?? "logs"];
}

export function queryRateForEventType(rates: TypeRates, eventType: string | null | undefined): number {
  return queryRateFor(rates, dataTypeOfEventType(eventType));
}

export function queryRateForTable(rates: TypeRates, table: string | null | undefined): number {
  return queryRateFor(rates, dataTypeOfTable(table));
}

/** Ingest rate for a data type (Metrics: per data point); "other" keeps the Logs rate. */
export function ingestRateFor(rates: TypeRates, type: DataType | null): number {
  return rates.ingest[type ?? "logs"];
}

/** Retain rate: the RWIQ branch is unchanged (RWIQ → the Logs RWIQ rate); otherwise the
 * type's standard retain rate; "other" keeps the Logs rate. */
export function retainRateFor(rates: TypeRates, type: DataType | null, isRwiq: boolean): number {
  if (isRwiq) return rates.retainRwiq;
  return rates.retain[type ?? "logs"];
}

// ---------------------------------------------------------------------------------------
// DQL expressions. Rates are numbers from the resolved rate card (never user text), written
// as plain decimals.

/** A finite, non-negative number as a DQL decimal literal (no exponent notation). */
export function dqlNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0.0";
  const plain = value.toString();
  if (!/e/i.test(plain)) return plain.includes(".") ? plain : `${plain}.0`;
  const fixed = value.toFixed(20).replace(/0+$/, "");
  return fixed.endsWith(".") ? `${fixed}0` : fixed;
}

function byPrefixDql(field: string, values: Record<DataType, number>, other: number): string {
  return `if(matchesValue(${field}, "Log*"), ${dqlNumber(values.logs)},
    else: if(matchesValue(${field}, "Trace*"), ${dqlNumber(values.traces)},
    else: if(matchesValue(${field}, "Event*"), ${dqlNumber(values.events)},
    else: if(matchesValue(${field}, "Metric*"), ${dqlNumber(values.metrics)},
    else: ${dqlNumber(other)}))))`;
}

/** Query rate per GiB for a billing event, from its `event.type` (or another event-type field). */
export function queryRateByEventTypeDql(rates: TypeRates, field = "event.type"): string {
  return byPrefixDql(field, rates.query, rates.query.logs);
}

/** Ingest rate per GiB for a billed_bytes billing event, from its `event.type`. */
export function ingestRateByEventTypeDql(rates: TypeRates, field = "event.type"): string {
  return byPrefixDql(field, rates.ingest, rates.ingest.logs);
}

/** Retain rate per GiB-day. `eventTypeField` is the row's Retain event type (rows are grouped
 * by it, one per tier); the RWIQ branch is applied first, exactly as before R3. */
export function retainRateDql(rates: TypeRates, eventTypeField: string, isRwiqField: string): string {
  return `if(${isRwiqField}, ${dqlNumber(rates.retainRwiq)}, else: ${byPrefixDql(eventTypeField, rates.retain, rates.retain.logs)})`;
}

/** Query rate per GiB scanned for a query execution, from the table it read. */
export function queryRateByTableDql(rates: TypeRates, field = "table"): string {
  return `if(${field} == "logs", ${dqlNumber(rates.query.logs)},
    else: if(${field} == "spans", ${dqlNumber(rates.query.traces)},
    else: if(${field} == "events" or ${field} == "bizevents" or ${field} == "security.events", ${dqlNumber(rates.query.events)},
    else: if(${field} == "metrics", ${dqlNumber(rates.query.metrics)},
    else: ${dqlNumber(rates.query.logs)}))))`;
}

/** Billed query cost of one billing event, priced by its type. */
export function billedQueryCostDql(rates: TypeRates): string {
  return `toDouble(billed_bytes) / 1073741824.0 * ${queryRateByEventTypeDql(rates)}`;
}

/** The DQL `dataType` label of a billing event (unchanged from the Overview functions). */
export const DATA_TYPE_FIELD_DQL = `fieldsAdd dataType = if(matchesValue(event.type, "Log*"), "Logs",
    else: if(matchesValue(event.type, "Trace*"), "Traces",
    else: if(matchesValue(event.type, "Event*"), "Events",
    else: if(matchesValue(event.type, "Metric*"), "Metrics", else: "Other"))))`;

/** Label ("Logs", …, "Other") → data type. */
export function dataTypeOfLabel(label: string): DataType | null {
  switch (label) {
    case "Logs":
      return "logs";
    case "Events":
      return "events";
    case "Traces":
      return "traces";
    case "Metrics":
      return "metrics";
    default:
      return null;
  }
}
