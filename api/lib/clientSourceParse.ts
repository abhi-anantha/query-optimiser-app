// Quadrant Build Plan Q4 (2026-09-22): the real, confirmed fix for the shipped
// `client.source` parse defect (architecture doc §5.9, live-confirmed on all four
// tenants): a plain `STRING:` capture is greedy to the end of the value, so it swallows
// a trailing `?DT_APP_ID=...` query string into what's meant to be a clean document/
// dashboard id. Live-confirmed on the test tenant (Quadrant Build Plan Q4): about one in eight
// distinct raw captured values was a spurious asset-row split caused by nothing but
// URL-parameter order.
//
// `substring()` is NOT usable to fix this: it crashes unconditionally on this platform
// (`540 Execution crashed`, confirmed in every arity and every alternate name tried —
// Quadrant Build Plan Q1c) even on a single literal record with no upstream query at
// all. This truncation reuses only already-proven functions (`parse`, `isNull`)
// instead, live-verified end to end against real test-tenant data.
//
// Usage: capture the raw (possibly `?`-suffixed) value into its own field first (e.g.
// `STRING:rawField` as the last token of an existing `parse` pattern), then splice this
// fragment in immediately after to produce a clean, truncated `outputField`. Must run
// directly after `rawField` is populated — `parse` targets a literal field name, not an
// expression, so this can't be inlined into a single step.
export function buildTruncateAtQuestionMarkDql(rawField: string, outputField: string): string {
  return `| parse ${rawField}, "LD:${outputField} '?' LD", preserveFieldsOnFailure: true
| fieldsAdd ${outputField} = if(isNull(${outputField}), ${rawField}, else: ${outputField})`;
}

// Quadrant Build Plan Q4b (2026-09-22), live-verified on all four required cases —
// including the no-query-string case that exercises `preserveFieldsOnFailure` chaining
// (Q4b Part A2) — reused as-is by Q4c (2026-09-23) rather than writing a second slug
// parser, per that phase's own explicit instruction. Extracts the real built-in-tool-
// view slug (e.g. "logs-events") from a `client.source` value where the standard
// two-segment document parse already failed AND shape detection says `documentUrl` —
// i.e. exactly the 6th real `client.source` shape (Q1c's own canary discovery), never a
// row whose document parse genuinely succeeded. `srcShapeExpr`/`rawIdField` must already
// exist on the row (see the shape-detection fragment each caller builds its own copy
// of — a DQL filter expression, not shareable TypeScript logic, same convention
// `integrationCostCensus.ts`'s own `NON_DETECTOR_NON_AUTOMATION_FILTER` uses).
export function buildSlugExtractionDql(srcShapeExpr: string, rawIdField: string, outputField: string): string {
  return `| fieldsAdd ${outputField}Raw = if(${srcShapeExpr} == "documentUrl" and isNull(${rawIdField}), client.source, else: null)
| parse ${outputField}Raw, "LD '/ui/' LD:${outputField}", preserveFieldsOnFailure: true
| parse ${outputField}, "LD:${outputField} '?' LD", preserveFieldsOnFailure: true`;
}

// The exact shape-detection fragment Q1c/Q4b validated live — a DQL filter expression,
// duplicated per caller by convention (see the comment on buildSlugExtractionDql above),
// not imported as TypeScript logic.
export const SRC_SHAPE_FIELD_DQL = `fieldsAdd srcShape = if(isNull(client.source), "absent",
    else: if(not(startsWith(client.source, "http")), "serviceClass",
    else: if(contains(client.source, "/ui/")
             and not(endsWith(client.source, "/ui/"))
             and not(contains(client.source, "/ui/?")), "documentUrl",
    else: "rootApp")))`;
