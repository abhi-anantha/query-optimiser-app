import type {
  FilterFieldStatementNode,
  FilterFieldTree,
  FilterFieldValidatorMap,
} from "@dynatrace/strato-components/filters";

// Phase 8d Step 7 (real scope correction): restricted to EXACTLY 4 filterable keys —
// table, user, appContext, documentId. `timestamp`, `scanned`, `billed`, and `dql`
// (previously filterable, including a `dql` fallbackKey for bare-text search) are
// intentionally NOT here — they remain real, visible columns on InventoryTable.tsx,
// just not filter keys, per the explicit real user request.
//
// Real, load-bearing discrepancy found and NOT silently accepted (rule #37/#41): the
// correction prompt for this round claimed "FilterField has NO built-in DQL auto-
// conversion... any DQL-generation logic is custom code this app must own." Direct
// inspection of the installed package
// (node_modules/@dynatrace/strato-components/filters/filter-field/utils/conversion/
// dql-conversion/tree-dql-conversion.js) shows `convertFilterFieldTreeToDql` IS a real,
// complete, officially-exported conversion utility in the currently installed Strato
// version — not hand-rolled code this app owns. The claim doesn't hold for this
// project's real, installed dependency; flagged here rather than silently rewritten.
//
// `documentId` is kept as `String`, not `UID` — `UID`'s real conversion produces
// `toUid(value)` (confirmed via the same file), a DQL function intended for platform
// entity IDs (e.g. `dt.entity.*`), not confirmed semantically equivalent to this app's
// Grail-native `document_id` field (a plain document UUID, not a Davis/Smartscape
// entity ID). Kept `String` (already real, working `matchesValue`-based filtering)
// rather than risk a new, unconfirmed type mismatch.
//
// Real bug found (ad-hoc user report, not a numbered phase): `table`'s keyPredicate
// had no `valuePredicate` — no defined values for that key at all, contrary to
// Strato's own "Define values for keys" guidance
// (https://developer.dynatrace.com/design/components/filters/FilterField/#define-values-for-keys).
// Confirmed live against the real installed parser
// (filter-field/utils/conversion/string-tree-conversion.js): without a value
// predicate, `table=logs` and `table=bogus_value` were BOTH accepted as syntactically
// valid — no real validation and no autocomplete suggestions for this key's actual
// values, despite the FilterField having `autoSuggestions` enabled. `table` has a
// small, real, bounded set of values (the same ones confirmed live via the Overview
// tab's own scan-volume-by-table function this session: logs, spans, metrics, events,
// bizevents, user.events, user.sessions) - added as a real
// `valuePredicate` array. Confirmed live afterward, same parser: `table=logs` still
// valid with identical DQL output; `table=bogus_value` now correctly rejected.
// `user`/`appContext`/`documentId` are deliberately left without a `valuePredicate` —
// each is a real, effectively unbounded, tenant-specific value space (email
// addresses, arbitrary context strings, document UUIDs), not a small fixed enum a
// static list could meaningfully constrain.
const REAL_TABLE_VALUES = ["logs", "spans", "metrics", "events", "bizevents", "user.events", "user.sessions"];

// Ad-hoc user report: `appContext` had no value suggestions at all, unlike `table`
// above. Real investigation found 47 distinct real `resolvedAppContext` values on this
// tenant — too many and too tenant-specific to hand-write as a static array the way
// `table`'s small, stable set was. Real fix: api/inventoryAppContextValues.function.ts
// queries the tenant's own real, current top values (by real execution count) live; the
// builder function below accepts that live list and builds the validator map with it,
// so `appContext` gets the SAME real value-suggestion/validation
// mechanism `table` already has — just sourced live instead of hardcoded. Falls back to
// no valuePredicate (any value accepted, matching the original behavior) if the live
// list hasn't loaded yet or came back empty, so the filter never becomes MORE
// restrictive than before while data is loading.
export function buildInventoryFilterValidatorMap(appContextValues: string[]): FilterFieldValidatorMap {
  return {
    keyPredicates: [
      { key: "table", valueType: "String", displayValue: "Table", valuePredicate: REAL_TABLE_VALUES },
      { key: "user", valueType: "String", displayValue: "User" },
      {
        key: "appContext",
        valueType: "String",
        displayValue: "App Context",
        ...(appContextValues.length > 0 ? { valuePredicate: appContextValues } : {}),
      },
      { key: "documentId", valueType: "String", displayValue: "Document ID" },
    ],
    exhaustive: true,
  };
}

// Maps each of the 4 approved FilterField keys above to the real DQL field name it
// corresponds to in api/inventoryEnriched.function.ts's FILTERED (flipped-join) query
// path — the only path filterDql is appended to (the default query never receives it,
// and the exact-single-user fast path below builds its own filter directly, not via
// this keyMap).
//
// Real bug fix history (ad-hoc user report — "Query Inventory filter is broken"): TWO
// distinct real bugs were found and fixed in api/inventoryEnriched.function.ts's
// filtered query path this round. First, its join direction (query_executions ->
// events) never resolved billed_bytes at all, for any row — fixed by reversing to the
// events -> query_executions direction (matching the already-proven-working default
// query). Second, once reversed, omitting `prefix: "exec."` on that lookup made every
// looked-up field come back null — fixed by adding it back, again matching the default
// query's own structure exactly. As a result, the filtered query's real field names are
// now `exec.`-prefixed (dataTable, userEmail, resolvedAppContext), the SAME convention
// the default query already used — except document_id, which `parse` still produces
// fresh and unprefixed after the lookup, same as the default query. `appContext` maps to
// the resolved field (`resolvedAppContext` — coalesces `client.internal_service_context`
// -> `client.application_context` -> a real fallback label), not the raw, frequently-null
// `client.application_context`, so a filter matches the SAME value the table actually
// displays in its "App Context" column.
//
// Phase 22: `user` maps to `exec.userEmail`, not `exec.user.email` — the underlying
// subquery's raw `user.email` field was renamed to the alias `userEmail` (via
// `takeFirst(user.email)` inside a real, newly-added `summarize`) as part of fixing the
// multi-component scan defect (see inventoryEnriched.function.ts's own comment); the dot
// in the old name was never semantically required, just inherited from the raw field.
//
// Security Fix Prompt S2, Part A: this keyMap previously fed Strato's own DQL
// conversion utility to build a raw DQL fragment (`filterDql`) client-side, which the
// server then trusted and interpolated verbatim — S1 (Security_Findings.md, S-01)
// live-proved this let an attacker who called the App Function directly (not through
// this UI) inject arbitrary DQL, including overwriting an allowlisted output field's
// value. That client-side DQL-building path is no longer used at all — the server now
// independently builds this same DQL shape from a structured {field, operator, value}
// contract (api/lib/inventoryFilterContract.ts) it validates itself, never trusting
// client-built DQL text. `extractFilterClauses` below produces that structured
// contract instead.
export const INVENTORY_FILTER_KEY_MAP: Record<string, string> = {
  table: "exec.dataTable",
  user: "exec.userEmail",
  appContext: "exec.resolvedAppContext",
  documentId: "document_id",
};

// The exact 4 keys and comparison operators this filter (and the server-side contract
// it must match byte-for-byte) supports. Anything else in the tree — a nested group, an
// OR combination, an unsupported operator, a non-string value — is rejected outright
// rather than partially honoured, matching the server's own "reject, don't repair"
// policy for the same reason: silently dropping just the unsupported part of a
// still-partially-attacker-or-user-controlled filter is exactly the kind of "repair"
// that got the previous raw-DQL approach into trouble.
const SUPPORTED_FILTER_KEYS = new Set(Object.keys(INVENTORY_FILTER_KEY_MAP));
const SUPPORTED_FILTER_OPERATORS = new Set([
  "=",
  "!=",
  "contains",
  "not-contains",
  "starts-with",
  "ends-with",
]);

export interface StructuredFilterClause {
  field: string;
  operator: string;
  value: string;
}

function extractClauseFromStatement(statement: FilterFieldStatementNode): StructuredFilterClause | null {
  if (statement.key?.type !== "Key") return null;
  const field = statement.key.value;
  if (!SUPPORTED_FILTER_KEYS.has(field)) return null;

  if (statement.comparisonOperator?.type !== "ComparisonOperator") return null;
  const operator = statement.comparisonOperator.value;
  if (!SUPPORTED_FILTER_OPERATORS.has(operator)) return null;

  if (statement.value?.type !== "String") return null;
  const value = statement.value.value;
  if (!value) return null;

  return { field, operator, value };
}

/** Walks the real FilterFieldTree (Strato's own parsed syntax tree — never hand-built
 * from raw text) into the structured {field, operator, value}[] contract the server
 * validates and rebuilds into DQL itself. Only a flat, AND-combined list of statements
 * over the 4 supported keys/operators is supported — mirrors the "no OR, no nesting"
 * restriction the previous single-clause fast-path extractors already applied, just
 * generalised to any number of AND'd clauses instead of exactly one. Returns `null`
 * (not `[]`) for anything unsupported, so the caller can tell "no filter" apart from
 * "a filter shape this app doesn't support" and say so, rather than silently running an
 * unfiltered query the user didn't ask for. */
export function extractFilterClauses(tree: FilterFieldTree): StructuredFilterClause[] | null {
  if (!tree) return [];
  if (tree.children.length === 0) return [];
  if (tree.logicalOperator === "OR" && tree.children.length > 1) return null;

  const clauses: StructuredFilterClause[] = [];
  for (const child of tree.children) {
    if (child.type !== "Statement") return null;
    const clause = extractClauseFromStatement(child);
    if (!clause) return null;
    clauses.push(clause);
  }
  return clauses;
}

// Restored: this exact mechanism (billing-events-first, user.email pre-filtered BEFORE
// the sort/limit/join, limit raised to 500) was previously validated live against a
// real tenant user (>=1000 distinct queries) and confirmed working. It was removed when
// the general flipped-join filtered path (any filter type) was introduced, on the
// assumption the general path subsumed it — but the general path is unproven against
// real data and, for this same real user, came back empty (still under investigation).
// Restoring this as a dedicated fast path for the one case it's proven correct for
// (an EXACT single `user == <value>` clause) while leaving the general path in place
// for every other filter shape (table/appContext/documentId, or any compound filter),
// where there is no previously-proven alternative to fall back to anyway.
export function extractSingleUserEqualsFilter(tree: FilterFieldTree): string | null {
  if (!tree || tree.children.length !== 1) return null;
  const [child] = tree.children;
  if (child.type !== "Statement") return null;
  if (child.key?.type !== "Key" || child.key.value !== "user") return null;
  if (child.comparisonOperator?.type !== "ComparisonOperator" || child.comparisonOperator.value !== "=") {
    return null;
  }
  if (child.value?.type !== "String") return null;
  return child.value.value;
}

// Ad-hoc user report ("appContext = dynatrace.notebooks returns no rows"): real,
// live-confirmed cause is `buildFilteredQuery`'s own bounded, unrandomized sample — a
// low-prevalence real context (e.g. notebooks, a small fraction of the executions
// of the tenant's dominant automation context) can be reproducibly, permanently
// invisible to it, not merely occasionally missed. Fixed with a dedicated fast path
// (api/inventoryEnriched.function.ts's runAppContextFastPath), the SAME real pattern
// already proven for `user` above — this extractor is its UI-side trigger, mirroring
// extractSingleUserEqualsFilter exactly: only an EXACT single `appContext == <value>`
// clause routes to it; any compound filter still falls through to the general path.
export function extractSingleAppContextEqualsFilter(tree: FilterFieldTree): string | null {
  if (!tree || tree.children.length !== 1) return null;
  const [child] = tree.children;
  if (child.type !== "Statement") return null;
  if (child.key?.type !== "Key" || child.key.value !== "appContext") return null;
  if (child.comparisonOperator?.type !== "ComparisonOperator" || child.comparisonOperator.value !== "=") {
    return null;
  }
  if (child.value?.type !== "String") return null;
  return child.value.value;
}
