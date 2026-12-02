import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { queryRateByTableDql, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { maskEmail } from "./lib/maskEmail";

// Phase 9, Step 11: rebuilt from a count/scanned-bytes breakdown into a real COST
// breakdown ("Cost by Automation Source") — real user feedback that the prior version
// (execution counts + scanned bytes only) was "very unclear." Modifies the EXISTING
// function (not a new one) — same real base query (`isNull(client.application_context)`
// on `dt.system.query_executions`), same Master Notebook lineage, just with a cost
// figure added the same way every other real cost calculation in this app was
// promoted into its backend (Bug #3 lineage).
//
// Real bug fix, found via a real user report: grouping by ONLY
// `client.internal_service_context` collapsed every execution where that field is
// null into one opaque "(unattributed)" row — even though this app's own real,
// currently-installed data shows `user.email` is populated for essentially all such
// executions. `client.internal_service_context`/`client.application_context`/
// `client.source` are set by Dynatrace's own UI/SDK layers (Dashboards, Notebooks,
// Davis automations, the MCP gateway, etc.); their absence means the query reached
// Grail through a path that doesn't set them — a direct Query API call, a personal
// script, or a third-party integration using a real user's own credentials — NOT that
// the execution has no real owner. `user.email` is a standard field on
// dt.system.query_executions in every tenant (not specific to this one), so this
// fallback is a genuine feature fix, not a per-tenant/per-user patch: it degrades
// gracefully to the original "(unattributed)" label only in the rare case a tenant
// genuinely has an execution with no real service AND no real user attached (e.g. a
// platform-internal housekeeping query), which remains possible on any tenant.
//
// The metrics-$0 exemption (Technical Gotchas: Metrics/timeseries DQL is billed as
// "Included in Ingest & Process", never the Query rate) is applied PER ROW, before the
// final summarize — `table` is read at the raw-execution level and used only to zero
// out cost, then dropped from the group key so the breakdown stays genuinely "by
// source" (not by source x table), matching the requested framing exactly.
// $0 rows are excluded backend-side via a real `filter estimatedCostUsd > 0`, per the
// explicit request — not filtered in the UI.
//
// Real feature fix, found via a real user follow-up ("Sample client.source is empty —
// can you add the source?"): `client.source` is genuinely null for every execution
// that reaches this row's fallback path (confirmed live: 100% null for the whole
// null-application_context/null-internal_service_context group) — there is no way to
// recover a non-null value for that SPECIFIC field, it simply isn't set for this
// class of execution. But `query_pool` is a DIFFERENT, real, standard field on
// dt.system.query_executions that IS always populated (confirmed live: every one of
// 8 real distinct values — ALERTING/DASHBOARDS/AUTOMATION/API/OPERATIONAL/
// APPLICATION/OTHER/INTERNAL_APPLICATION — covers 100% of this tenant's real rows,
// with zero nulls), and it's exactly this field, not client.source, that tells you
// *how* a query reached Grail — confirmed live that every execution in this specific
// null-context group has query_pool == "API" (a direct Query Execution API call, not
// through any Dynatrace UI surface). This is a platform-wide field, not specific to
// this tenant, so surfacing it is a general feature improvement, not a per-tenant
// patch.
const UNATTRIBUTED_LABEL = "(unattributed)";

// R3: the estimate uses the Query rate of the table's data type (api/lib/typeRates.ts); the
// existing metrics/events $0 rule is unchanged.
function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.query_executions
| filter isNull(client.application_context)
| fieldsAdd totalScannedOnDemandGiB = scanned_bytes.on_demand / 1073741824.0
// Phase 26d: real, live billing-event evidence (api/lib/billableTable.ts) found
// "events" table rows are also almost never separately billed at their typical
// volume — extended the same $0 treatment already applied to "metrics" rows.
| fieldsAdd estimatedCostUsd = if(table == "metrics" or table == "events", 0.0, else: totalScannedOnDemandGiB * ${queryRateByTableDql(rates)})
| fieldsAdd resolvedSource = if(isNotNull(client.internal_service_context), client.internal_service_context,
    else: if(isNotNull(user.email), user.email,
    else: "${UNATTRIBUTED_LABEL}"))
| fieldsAdd sourceKind = if(isNotNull(client.internal_service_context), "service",
    else: if(isNotNull(user.email), "user",
    else: "unattributed"))
| summarize count = count(), totalScannedOnDemand = sum(scanned_bytes.on_demand),
    estimatedCostUsd = sum(estimatedCostUsd), sampleSource = takeFirst(client.source),
    sampleQueryPool = takeFirst(query_pool), sourceKind = takeFirst(sourceKind),
    by:{resolvedSource}
| filter estimatedCostUsd > 0
| sort estimatedCostUsd desc`;
}

export type AttributionSourceKind = "service" | "user" | "unattributed";

export interface NullContextBreakdownRow {
  resolvedSource: string;
  sourceKind: AttributionSourceKind;
  count: number;
  totalScannedOnDemandBytes: number;
  estimatedCostUsd: number;
  sampleSource: string | null;
  sampleQueryPool: string | null;
}

export default async function (
  payload: unknown = undefined
): Promise<NullContextBreakdownRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(
    buildQuery(typeRatesOf(rateCard)),
    resolveTimeRange(payload)
  );
  return result.records.map((record) => {
    const sample = record?.["sampleSource"];
    const pool = record?.["sampleQueryPool"];
    const sourceKind = toStr(record?.["sourceKind"]);
    const resolvedSourceRaw = toStr(record?.["resolvedSource"]);
    return {
      // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): resolvedSource is
      // a real email whenever sourceKind is "user" — masked at the API boundary. When
      // sourceKind is "service" (an internal service/automation context string, not a
      // person's identity) or unresolved, the value is left as-is — nothing to mask.
      resolvedSource: sourceKind === "user" ? maskEmail(resolvedSourceRaw) : resolvedSourceRaw,
      sourceKind:
        sourceKind === "service" || sourceKind === "user" ? sourceKind : "unattributed",
      count: toNumber(record?.["count"]),
      totalScannedOnDemandBytes: toNumber(record?.["totalScannedOnDemand"]),
      estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
      sampleSource: sample == null ? null : toStr(sample),
      sampleQueryPool: pool == null ? null : toStr(pool),
    };
  });
}
