import { documentsClient } from "@dynatrace-sdk/client-document";
import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { billedQueryCostDql, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { buildTruncateAtQuestionMarkDql } from "./lib/clientSourceParse";

// Port of Master Notebook section "Inventory — Dashboard/Notebook cost aggregation,
// pre-name-lookup" — with two deliberate, documented deviations from verbatim.
//
// (1) The Notebook cell's query body has NO inline `filter timestamp > now() - 30d`; it
// relied on the Notebook UI's own timeframe selector, which doesn't exist for an App
// Function. Bug #5 fix (Phase 5a, Step 2): rather than a hardcoded inline filter (this
// function's own prior approach, which itself was never wired to the live
// TimeframeSelector — same gap already fixed once for every Overview function and
// inventoryEnriched/inventoryTopQueryIds above), timeframe is now applied via runDql's
// defaultTimeframeStart/End, consistent with the rest of the app.
// (2) Bug #5 fix (Step 5): limited to top 10 by cost (was limit 50, unlabeled) — the
// UI title is updated to say "(Top 10)" to match.
// R3: billed cost priced per billing event at its own data type's Query rate (event.type), and
// the top 10 is ranked by that cost (identical to ranking by bytes while the rates are equal).
const buildQuery = (rates: TypeRates) => `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| filter client.application_context == "dynatrace.dashboards"
| parse client.source, "DATA 'ui/dashboard/' STRING:raw_dashboard_id"
${buildTruncateAtQuestionMarkDql("raw_dashboard_id", "dashboard_id")}
| dedup event.id
| summarize billedBytes = sum(toDouble(billed_bytes)), billedCostUsd = sum(${billedQueryCostDql(rates)}), queryCount = count(), by:{dashboard_id}
| sort billedCostUsd desc, billedBytes desc
| limit 10`;

// Bug #3 fix (Step 3): confirmed this function did NOT compute a cost figure at all
// (only billedGiB/queryCount) — the DashboardCostTable UI had no cost column because
// there was nothing to show. Added here rather than client-side, per Phase 2's own
// note that this exact pattern ("needed a dollar figure the backend doesn't return")
// should be promoted into the backend next time it recurred. Uses the same Query rate
// every other Query-type cost calculation in this app applies — these rows are already
// scoped to Query-type billing events (client.application_context ==
// "dynatrace.dashboards"), not a new rate assumption.
// Phase 8c: reads the live, editable rate card instead of a hardcoded literal.

export interface DashboardCostRow {
  dashboardId: string;
  dashboardName: string | null;
  billedGiB: number;
  estimatedCostUsd: number;
  queryCount: number;
}

// Requested directly by the user: resolve each dashboard's real name instead of showing
// only its raw ID. This directly reverses ui/app/lib/deepLink.ts's own documented
// "permanent Phase 4a decision" against dashboard/notebook name resolution — no reason
// for that decision is recorded anywhere in this codebase, but getDocumentMetadata's own
// installed type declares a real `Forbidden` throw "because the target entity isn't
// accessible to the user" (i.e. dashboards owned by a DIFFERENT tenant user than
// whichever identity this Function runs as), which is almost certainly it: billing
// events reference dashboards across every user in the tenant, most of which this app's
// own calling identity has no reason to have access to. Deliberately best-effort per
// row (Promise.allSettled, not Promise.all) so ONE inaccessible/deleted dashboard
// degrades that one row back to showing its raw ID instead of breaking the whole table —
// this is the real, minimum-privilege fix (no `adminAccess: true` / no new
// document:documents:admin scope, which would grant this app read access to every
// document in the tenant just to get a handful of names). Only ever resolves the
// already-bounded top 10 rows below, so this is at most 10 extra network calls, not a
// scale concern. NOT independently click-verified against a real dashboard from this
// environment — same caveat buildDocumentDeepLink's own comment already carries.
async function resolveDashboardNames(dashboardIds: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const results = await Promise.allSettled(
    dashboardIds.map((id) => documentsClient.getDocumentMetadata({ id }))
  );
  results.forEach((result, index) => {
    if (result.status === "fulfilled" && result.value?.name) {
      names.set(dashboardIds[index], result.value.name);
    }
  });
  return names;
}

export default async function (
  payload: unknown = undefined
): Promise<DashboardCostRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), resolveTimeRange(payload));
  const dashboardIds = result.records.map((record) => toStr(record?.["dashboard_id"])).filter(Boolean);
  const names = await resolveDashboardNames(dashboardIds);
  return result.records.map((record) => {
    const billedGiB = toNumber(record?.["billedBytes"]) / 1073741824;
    const dashboardId = toStr(record?.["dashboard_id"]);
    return {
      dashboardId,
      dashboardName: names.get(dashboardId) ?? null,
      billedGiB,
      estimatedCostUsd: toNumber(record?.["billedCostUsd"]),
      queryCount: toNumber(record?.["queryCount"]),
    };
  });
}
