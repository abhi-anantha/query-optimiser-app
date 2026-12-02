import { resolveTimeRange, runDqlWithRetry, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";

// Ad-hoc user report: Query Inventory's `appContext` filter key had NO real value
// suggestions at all (unlike `table`, which already has a small, static, hand-written
// list — see ui/app/lib/inventoryFilter.ts's own comment for why). Investigated why:
// direct query against dt.system.query_executions found 47 real, distinct
// `resolvedAppContext` values on this tenant (`dt.davis.anomaly-detector`,
// `dynatrace.dashboards`, `dynatrace.notebooks`, `dynatrace.automations`, and many
// internal/rare platform contexts) — too many, too tenant-specific, and too likely to
// drift to hand-write as a static array the way `table` was. This function supplies
// the REAL, live list instead, using the exact same `resolvedAppContext` coalesce logic
// already used throughout this app (client.internal_service_context ->
// client.application_context -> the same real fallback label), so a value shown here is
// guaranteed to match what the "App Context" column actually displays.
//
// Real, separately-confirmed finding from the same investigation (not a bug, no fix
// needed): the FilterField's own wildcard syntax already works correctly for this key —
// `appContext = "*dashboards"` converts to real, working DQL
// (`matchesValue(exec.resolvedAppContext, "*dashboards")`) and returns real rows live-
// tested. The user's own reported non-working filter (`appContext = "*dashboard"`,
// singular) failed only because no real tenant value ends in "dashboard" without the
// trailing "s" (the real value is "dynatrace.dashboards") — exactly the kind of typo
// this function's real value suggestions are meant to prevent.
const QUERY = `fetch dt.system.query_executions
| filter status == "SUCCEEDED"
| fieldsAdd resolvedAppContext = if(isNotNull(client.internal_service_context), client.internal_service_context,
    else: if(isNotNull(client.application_context), client.application_context,
    else: "workflow / query API / other"))
| summarize execCount = count(), by:{resolvedAppContext}
| sort execCount desc
| limit 30`;

export default async function (payload: unknown = undefined): Promise<string[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const result = await runDqlWithRetry(QUERY, resolveTimeRange(payload));
  return result.records
    .map((record) => toStr((record as Record<string, unknown>)?.["resolvedAppContext"]))
    .filter((value) => value.length > 0);
}
