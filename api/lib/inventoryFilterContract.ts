// Security Fix Prompt S2, Part A — replaces raw DQL acceptance (the `filterDql` string
// this app previously trusted verbatim from the client) with a structured filter
// contract. S1 (Security_Findings.md, S-01) live-proved two things via that raw string:
// (1) arbitrary DQL pipeline injection, and (2) an allowlisted output field
// (`queryText`) could be overwritten with a different internal field's real value
// (`client.source`) via an injected `fieldsAdd` — defeating the output shape entirely.
//
// Per S2's own instruction: do not attempt to sanitise arbitrary DQL — escaping a query
// language against a determined attacker is a losing approach (S1's S-13 already proved
// the app's own naive quote-escaping on `filterAppContext` is bypassable via a trailing
// backslash). Instead, accept only a structured {field, operator, value} contract with
// an allowlisted field set, an allowlisted operator set, and a value policy that makes
// "escaping" unnecessary: a value containing a double-quote, backslash, pipe, or any
// control character (newline, etc.) is rejected outright rather than escaped, because
// none of those characters is a legitimate part of a real table name, email address,
// app context string, or document UUID — the four real fields this filter supports
// (ui/app/lib/inventoryFilter.ts's own long-standing, deliberate 4-key restriction).

export type InventoryFilterField = "table" | "user" | "appContext" | "documentId";
export type InventoryFilterOperator =
  | "="
  | "!="
  | "contains"
  | "not-contains"
  | "starts-with"
  | "ends-with";

export interface InventoryFilterClause {
  field: InventoryFilterField;
  operator: InventoryFilterOperator;
  value: string;
}

// The real DQL field each allowed key resolves to in inventoryEnriched.function.ts's
// post-lookup, `exec.`-prefixed field space — the exact same mapping the UI's own
// filter key map documents (kept as a separate, server-owned copy rather than
// imported — this app's existing convention: the UI bundle and the App Function
// sandbox are different runtimes/tsconfigs, see ui/app/types/*.ts's own header
// comments for the same reason).
const FIELD_TO_DQL: Record<InventoryFilterField, string> = {
  table: "exec.dataTable",
  user: "exec.userEmail",
  appContext: "exec.resolvedAppContext",
  documentId: "document_id",
};

const ALLOWED_FIELDS = new Set<string>(Object.keys(FIELD_TO_DQL));
const ALLOWED_OPERATORS = new Set<string>([
  "=",
  "!=",
  "contains",
  "not-contains",
  "starts-with",
  "ends-with",
]);

const MAX_CLAUSES = 10;
const MAX_VALUE_LENGTH = 500;

// A value containing any of these is rejected outright — never escaped. `"` and `\`
// are how S1 broke the old naive-escaping code (S-13); `|` could introduce a new
// pipeline stage even inside a well-formed comparison's value position in some DQL
// constructs. Control characters (checked separately below, not via a regex literal —
// ESLint's no-control-regex rule flags them there) could smuggle a newline-separated
// second pipe stage into the interpolated text.
const UNSAFE_VALUE_PATTERN = /["\\|]/;

function containsControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20) return true;
  }
  return false;
}

function hasUnsafeCharacters(value: string): boolean {
  return UNSAFE_VALUE_PATTERN.test(value) || containsControlCharacter(value);
}

export class InventoryFilterError extends Error {}

/** Extracts and validates the structured filter clause array from an App Function's
 * payload. Throws InventoryFilterError with a real, safe-to-return message on ANY
 * malformed input — per S2 Part A2, malformed input is rejected, never repaired
 * (e.g. silently dropping just the bad clause and keeping the rest would let a
 * still-partially-attacker-controlled filter through). Returns [] for a genuinely
 * absent/empty filter (the normal "no filter applied" case), never throws for that. */
export function resolveFilterClauses(payload: unknown): InventoryFilterClause[] {
  if (!payload || typeof payload !== "object") return [];
  const { filterClauses } = payload as { filterClauses?: unknown };
  if (filterClauses === undefined || filterClauses === null) return [];
  if (!Array.isArray(filterClauses)) {
    throw new InventoryFilterError("Invalid filter: filterClauses must be an array.");
  }
  if (filterClauses.length === 0) return [];
  if (filterClauses.length > MAX_CLAUSES) {
    throw new InventoryFilterError(`Invalid filter: at most ${MAX_CLAUSES} clauses are supported.`);
  }

  return filterClauses.map((raw, index) => {
    if (!raw || typeof raw !== "object") {
      throw new InventoryFilterError(`Invalid filter: clause ${index} is not an object.`);
    }
    const { field, operator, value } = raw as Record<string, unknown>;
    if (typeof field !== "string" || !ALLOWED_FIELDS.has(field)) {
      throw new InventoryFilterError(
        `Invalid filter: clause ${index} has an unsupported field. Supported fields: ${Array.from(ALLOWED_FIELDS).join(", ")}.`
      );
    }
    if (typeof operator !== "string" || !ALLOWED_OPERATORS.has(operator)) {
      throw new InventoryFilterError(
        `Invalid filter: clause ${index} has an unsupported operator. Supported operators: ${Array.from(ALLOWED_OPERATORS).join(", ")}.`
      );
    }
    if (typeof value !== "string" || value.length === 0) {
      throw new InventoryFilterError(`Invalid filter: clause ${index} has a missing or empty value.`);
    }
    if (value.length > MAX_VALUE_LENGTH) {
      throw new InventoryFilterError(`Invalid filter: clause ${index}'s value exceeds ${MAX_VALUE_LENGTH} characters.`);
    }
    if (hasUnsafeCharacters(value)) {
      throw new InventoryFilterError(
        `Invalid filter: clause ${index}'s value contains an unsupported character (quote, backslash, pipe, or control character).`
      );
    }
    return { field: field as InventoryFilterField, operator: operator as InventoryFilterOperator, value };
  });
}

function buildClauseDql(clause: InventoryFilterClause): string {
  const dqlField = FIELD_TO_DQL[clause.field];
  // `value` is already guaranteed free of `"`, `\`, `|`, and control characters by
  // resolveFilterClauses above — safe to place directly inside a double-quoted DQL
  // string literal with no further escaping needed (there is nothing left that could
  // terminate the string or introduce a new pipeline stage).
  const literal = `"${clause.value}"`;
  switch (clause.operator) {
    case "=":
      return `${dqlField} == ${literal}`;
    case "!=":
      return `${dqlField} != ${literal}`;
    case "contains":
      return `contains(${dqlField}, ${literal})`;
    case "not-contains":
      return `not(contains(${dqlField}, ${literal}))`;
    case "starts-with":
      return `startsWith(${dqlField}, ${literal})`;
    case "ends-with":
      return `endsWith(${dqlField}, ${literal})`;
  }
}

/** Builds a real ` | filter ...` DQL fragment (leading pipe included) from validated
 * clauses, AND-combined — or "" if there are no clauses (the caller then runs the
 * unfiltered default path, unchanged from before this fix). Only ever called with
 * output from resolveFilterClauses above, so every clause is already known-safe. */
export function buildInventoryFilterDql(clauses: InventoryFilterClause[]): string {
  if (clauses.length === 0) return "";
  return `| filter ${clauses.map(buildClauseDql).join(" and ")}`;
}

/** Same "reject outright, never escape" policy as the structured filter clauses above,
 * applied to the two single-value fast-path filters (`filterUserEmail`,
 * `filterAppContext`) that are interpolated directly into their own dedicated queries.
 * Replaces the old `.replace(/"/g, '\\"')` naive escaping S1's S-13 proved bypassable
 * via a trailing backslash. */
export function validateInventoryFilterValue(value: string, label: string): string {
  if (value.length === 0) {
    throw new InventoryFilterError(`Invalid filter: ${label} must not be empty.`);
  }
  if (value.length > MAX_VALUE_LENGTH) {
    throw new InventoryFilterError(`Invalid filter: ${label} exceeds ${MAX_VALUE_LENGTH} characters.`);
  }
  if (hasUnsafeCharacters(value)) {
    throw new InventoryFilterError(
      `Invalid filter: ${label} contains an unsupported character (quote, backslash, pipe, or control character).`
    );
  }
  return value;
}
