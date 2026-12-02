// Phase 26d — real, evidence-derived table-level billing exemptions applied wherever
// this app calculates cost from scanned bytes (as opposed to looking up a real billing
// event, which api/lib/documentCostCensus.ts and api/lib/integrationCostCensus.ts
// already do correctly and are NOT affected by this file).
//
// "metrics" was already exempted pre-Phase-26d (confirmed via official Dynatrace
// documentation: metrics/timeseries DQL is billed as "Included in Ingest & Process",
// never the Query rate — Technical Gotchas). Live investigation this phase, triggered by
// a real user-observed discrepancy (Asset Workspace's `dynatrace.davis.problems` row
// showing a small calculated cost while its real, billing-event-derived Actual Asset Cost was
// unmeasurable), found a second real case:
//
// A live batch billing-event lookup (same dedup-by-event.id discipline as the document/
// integration cost censuses) against a bounded real sample of `table == "events"` query
// executions found only ~1.3% of the dominant real pattern on this table (`fetch
// dt.davis.problems, ...`, the Davis Anomaly Detector's own problem-polling query,
// re-run roughly every minute) produced any matching BILLING_USAGE_EVENT at all — the
// remaining ~98.7% of executions on this exact real pattern show NO billing event
// whatsoever (not a zero-byte event — genuinely absent), even though their own
// `scanned_bytes.on_demand` is real and nonzero. The ~1.3% that IS billed lands under
// real `usage.bucket` values `default_davis_custom_events`/`default_davis_k8s_ops_events`
// (confirmed via the raw billing event records themselves), suggesting only an
// occasional internal aggregation pass is separately metered, not each individual
// polling execution.
//
// Real, disclosed scope limit (do not over-read this list): "events" here means the
// query_executions `table` value, which live investigation found is genuinely MIXED at
// the whole-table level — a different real query pattern also carrying `table ==
// "events"` (a Site Reliability Guardian query with a `fetch bizevents | append [fetch
// events ...]` shape) showed a real ~13% billing match rate with substantial billed
// bytes, and the separate `bizevents` table value (a DIFFERENT real table, confirmed via
// its own billing usage.bucket `default_bizevents`) is genuinely billable at ~96%. This
// exemption is scoped to the query_executions `table` VALUE "events" specifically
// (Davis's dominant real pattern on it), not a general "anything event-shaped is free"
// rule, and not a claim that 100% of "events"-table activity is unbilled — just that,
// empirically, the dominant real volume on this exact table value in this tenant is.
//
// This is an EMPIRICALLY-DERIVED list from THIS tenant's real billing-event data, not a
// documented platform guarantee the way the metrics exemption is. Re-verify on any other
// tenant before trusting it there — the same real caveat this app already carries for
// the `execCount > 100` Log-to-Metric Candidate threshold (Phase 19/20).
export const NEAR_ZERO_BILLED_TABLES: readonly string[] = ["metrics", "events"];

export const METRICS_COST_EXEMPT_REASON =
  "Metrics/timeseries queries are billed as \"Included in Ingest & Process\" — never charged the Query rate. This is a documented Dynatrace platform guarantee, shown as $0 rather than omitted.";

export const EVENTS_TABLE_COST_EXEMPT_REASON =
  "Real billing-event data (Phase 26d) shows this exact query pattern is almost never separately billed at its typical execution volume — shown as $0 rather than a calculated estimate from scanned bytes that would not reflect real cost. The execution count above is still real and unaffected.";

/** Real, honest explanation for why a row's cost is $0 due to this exemption — empty
 * string when the row's table isn't exempt (a genuine, calculated cost, or a real $0
 * from having nothing scanned). */
export function costExemptReasonForTable(table: string): string {
  if (table === "metrics") return METRICS_COST_EXEMPT_REASON;
  if (table === "events") return EVENTS_TABLE_COST_EXEMPT_REASON;
  return "";
}
