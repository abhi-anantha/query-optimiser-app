import { documentsClient } from "@dynatrace-sdk/client-document";
import { httpClient } from "@dynatrace-sdk/http-client";
import { createConcurrencyLimiter } from "./concurrency";
import { withTransientRetry } from "./dql";
import { fetchDashboardTiles, type RealQueryResolutionStatus } from "./realQueryText";

// R7b-1b — the real query text behind a Queries row, for every asset type that stores its
// queries somewhere the app can read. Used only by api/queriesBilled.function.ts and
// api/queryTextByKey.function.ts (Query Inventory keeps api/lib/realQueryText.ts unchanged).
//
// Grail records an execution's text masked: every string literal used as a value becomes
// "*" (realQueryText.ts documents the rule and its exceptions), and every comment too.
// maskLikeGrail mirrors realQueryText's masking (not exported there, and Query Inventory
// keeps it unchanged) with the rules measured live on the test tenant (query_executions, and the
// stored workflow / detector queries read once the scopes were live):
// - comments: all 14,704 line comments of 14 days read "// *" and all 3,386 block comments
//   "/* * */" (maskCommentsLikeGrail, string-aware);
// - a command's named parameter keeps its string or string array: `prefix: "log."`,
//   `bucket: {"default_metrics"}`, `prefix: {"order"}`;
// - a function's named argument (inside parentheses) is masked like any value:
//   `if(…, else: "*")` (13,394 occurrences), `formatTimestamp(…, format: "*")` (21);
// - a parse pattern is kept, as a command (`parse content, "JSON:log"`, also when the field
//   expression has a comma) or as a function (`parse(content, "JSON{…}")`, 15 of 15), and so
//   is a JSON path (`jsonPath(content, "$.Env")`, 83,510 of 83,510);
// - a `~` operand and a `search` operand are recorded as "..." (1,742 of 1,744 and 3,719);
// - an empty string stays `""` (330 occurrences, never `"*"`);
// - a workflow task's Jinja expression (`"{{ event()["hostId"] }}"`) is rendered before the
//   query runs, so inside a string it is masked with it: it is blanked before masking.
// Matching is then the shared order: exact, else dashboard-variable aware ($name stands for
// a masked value). The stored text returned is always the original, unmasked one.
//
// Where the stored query lives:
// - Dashboard: the document's tiles (the shared, memoised fetchDashboardTiles).
// - Notebook: the document's `sections[]` of type "dql", `state.input.value` (live shape,
//   document version 7).
// - Workflow: the AutomationEngine workflow named by the billing event's
//   client.workflow_context; tasks whose `input.query` is a string (scope
//   automation:workflows:read).
// - Davis anomaly detector: the settings object named by the `dt.task.id` in the billing
//   event's client.client_context (group builtin:davis.anomaly-detectors); every string
//   under a `query` key, or a `{ key: "query", value }` input (scope settings:objects:read).
// - App and Query API callers keep no stored query: the executed text is the query
//   ("executed_text"). It is masked by Grail and not truncated (longest seen 31,017
//   characters, no cap), and no unmasked field exists.
//
// Every source is fetched once per call (QuerySourceLoader), at most
// SOURCE_FETCH_CONCURRENCY at once, transient errors retried; any failure reads as
// "inaccessible" for that source, never as an error.

export type QuerySourceKind = "dashboard_tile" | "notebook_section" | "workflow_task" | "anomaly_detector";

/** One stored query of a source object. */
export interface SourceQuery {
  /** Tile key, notebook section id, workflow task name, or the detector's object id. */
  ref: string;
  /** Tile / section title, task name or detector title; null when it has none. */
  label: string | null;
  query: string;
}

export interface LoadedSource {
  /** False when the object could not be read (403 / 404, a missing scope, unparseable, or
   * a transient failure on every retry). */
  accessible: boolean;
  queries: SourceQuery[];
}

/** A stored query that matches the row's executed text. */
export interface QueryTextCandidate {
  source: QuerySourceKind;
  ref: string;
  label: string | null;
  /** The stored text, unmasked. */
  queryText: string;
  /** Dashboard variables standing in for masked values (probable_variable_match only). */
  variables?: string[];
}

/** realQueryText's statuses, plus "executed_text": an App or Query API caller, whose
 * executed text is the query (nothing stored to resolve against). For a notebook,
 * workflow or detector "no_matching_tile" means: the source was read, and none of its
 * queries matches. */
export type QueryTextStatus = RealQueryResolutionStatus | "executed_text";

export interface QueryTextResolution {
  status: QueryTextStatus;
  candidates: QueryTextCandidate[];
}

/** What a row's text is resolved against. */
export interface SourceRef {
  kind: QuerySourceKind;
  id: string;
}

const SOURCE_FETCH_CONCURRENCY = 12;
const limitSourceFetch = createConcurrencyLimiter(SOURCE_FETCH_CONCURRENCY);

/** Masks comments the way Grail records them: a line comment becomes "// *" and a block
 * comment "/* * *\/". String literals and backtick identifiers are skipped, so "//" inside
 * a string is not a comment. */
export function maskCommentsLikeGrail(query: string): string {
  let out = "";
  let i = 0;
  const n = query.length;
  while (i < n) {
    const ch = query[i];
    if (ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < n && query[j] !== ch) j += ch === '"' && query[j] === "\\" ? 2 : 1;
      out += query.slice(i, j + 1);
      i = j + 1;
    } else if (query.startsWith("//", i)) {
      const end = query.indexOf("\n", i);
      out += "// *";
      i = end < 0 ? n : end;
    } else if (query.startsWith("/*", i)) {
      const end = query.indexOf("*/", i + 2);
      out += "/* * */";
      i = end < 0 ? n : end + 2;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

// Sentinels for protected literals (Unicode private use: never in real DQL), as realQueryText.
const PROTECT_START = String.fromCodePoint(0xe000);
const PROTECT_END = String.fromCodePoint(0xe001);
const STRING_LITERAL = String.raw`"(?:[^"\\]|\\.)*"`;
const NAMED_LITERAL = new RegExp(
  String.raw`(\b\w+:\s*)(\{\s*` + STRING_LITERAL + String.raw`(?:\s*,\s*` + STRING_LITERAL + String.raw`)*\s*\}|` + STRING_LITERAL + ")",
  "g"
);
const ANY_STRING = new RegExp(STRING_LITERAL, "g");
/** A `~` operand or a `search` command's operand: recorded as "..." (not "*"). */
const SEARCH_OPERAND = new RegExp(String.raw`(~\s*|\|\s*search\s+)` + STRING_LITERAL, "g");
const VARIABLE_REFERENCE = /\$[A-Za-z_][A-Za-z0-9_]*/g;
/** A workflow task's Jinja expression (rendered before the query runs). */
const JINJA_EXPRESSION = /\{\{[\s\S]*?\}\}/g;

/** Index of the quote that closes the string literal or backtick name opening at `start`. */
function closingQuote(text: string, start: number): number {
  const quote = text[start];
  let j = start + 1;
  while (j < text.length && text[j] !== quote) j += quote === '"' && text[j] === "\\" ? 2 : 1;
  return Math.min(j, text.length - 1);
}

/** Replaces every parse pattern and JSON path with `keep(literal)`: the string literal that
 * directly follows the first comma of a `parse` command (`parse coalesce(a, b), "…"`, comma at
 * the command's own parenthesis depth), or of a `parse(` / `jsonPath(` function (`jsonPath(content,
 * "$.x")`, comma just inside its parentheses). A plain `[^,]+` (realQueryText) stops at a
 * comma inside the field expression. */
function protectParsePatterns(text: string, keep: (literal: string) => string): string {
  let out = "";
  let depth = 0;
  let pending: { depth: number; afterComma: boolean } | null = null;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "`") {
      const end = closingQuote(text, i);
      const literal = text.slice(i, end + 1);
      if (ch === '"' && pending?.afterComma && pending.depth === depth) out += keep(literal);
      else out += literal;
      if (pending?.afterComma) pending = null;
      i = end + 1;
      continue;
    }
    if (pending?.afterComma && !/\s/.test(ch)) pending = null;
    if (/[A-Za-z_]/.test(ch) && !/\w/.test(text[i - 1] ?? "")) {
      const word = /^\w+/.exec(text.slice(i))?.[0] ?? "";
      if (word === "parse" || word === "jsonPath") {
        const rest = text.slice(i + word.length);
        if (/^\s*\(/.test(rest)) pending = { depth: depth + 1, afterComma: false };
        else if (word === "parse" && /^\s/.test(rest)) pending = { depth, afterComma: false };
      }
      out += word;
      i += word.length;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      if (pending && depth < pending.depth) pending = null;
    } else if (ch === "|" && pending && depth <= pending.depth) pending = null;
    else if (ch === "," && pending && !pending.afterComma && depth === pending.depth) pending = { depth, afterComma: true };
    out += ch;
    i += 1;
  }
  return out;
}

/** Parenthesis depth before each index of `text`, not counting parentheses inside string
 * literals or backtick names. */
function parenDepths(text: string): number[] {
  const depths = new Array<number>(text.length + 1).fill(0);
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += ch === '"' && text[j] === "\\" ? 2 : 1;
      for (let k = i; k <= Math.min(j, text.length - 1); k++) depths[k] = depth;
      i = j + 1;
      continue;
    }
    depths[i] = depth;
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    i += 1;
  }
  depths[text.length] = depth;
  return depths;
}

/** A stored query masked the way Grail records it (see the header): comments, then every
 * string literal except a parse pattern / JSON path, a command's named string / string array
 * (outside any parentheses) and the empty string; a `~` / `search` operand becomes "...". */
export function maskLikeGrail(query: string, options: { jinja?: boolean } = {}): string {
  const kept: string[] = [];
  const keep = (prefix: string, literal: string): string => {
    kept.push(literal);
    return `${prefix}${PROTECT_START}${kept.length - 1}${PROTECT_END}`;
  };
  const source = options.jinja ? query.replace(JINJA_EXPRESSION, "{{}}") : query;
  const withPatterns = protectParsePatterns(maskCommentsLikeGrail(source), (literal) => keep("", literal));
  const depths = parenDepths(withPatterns);
  const masked = withPatterns
    .replace(NAMED_LITERAL, (all: string, prefix: string, literal: string, offset: number) => (depths[offset] === 0 ? keep(prefix, literal) : all))
    .replace(SEARCH_OPERAND, (_all, prefix: string) => keep(prefix, '"..."'))
    .replace(ANY_STRING, (literal: string) => (literal === '""' ? literal : '"*"'));
  return masked.replace(new RegExp(`${PROTECT_START}(\\d+)${PROTECT_END}`, "g"), (_all, index: string) => kept[Number(index)]);
}

/** Matches the executed (masked) text against a source's stored queries: every stored query
 * that masks to it exactly ("resolved"), else every one that does once each `$variable` stands
 * for a masked value ("probable_variable_match"), else "no_matching_tile". */
export function matchSourceQueries(kind: QuerySourceKind, queries: readonly SourceQuery[], maskedText: string): QueryTextResolution {
  const exact: QueryTextCandidate[] = [];
  const variableAware: QueryTextCandidate[] = [];
  for (const q of queries) {
    const masked = maskLikeGrail(q.query, { jinja: kind === "workflow_task" });
    const candidate: QueryTextCandidate = { source: kind, ref: q.ref, label: q.label, queryText: q.query };
    if (masked === maskedText) {
      exact.push(candidate);
      continue;
    }
    const variables = masked.match(VARIABLE_REFERENCE);
    if (variables && masked.replace(VARIABLE_REFERENCE, '"*"') === maskedText) variableAware.push({ ...candidate, variables: Array.from(new Set(variables)) });
  }
  if (exact.length > 0) return { status: "resolved", candidates: exact };
  if (variableAware.length > 0) return { status: "probable_variable_match", candidates: variableAware };
  return { status: "no_matching_tile", candidates: [] };
}

// ---------------------------------------------------------------------------------------
// Extractors (pure).

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function labelOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export function dashboardQueries(tiles: Record<string, unknown> | undefined): SourceQuery[] {
  const out: SourceQuery[] = [];
  for (const [key, tile] of Object.entries(tiles ?? {})) {
    if (isObject(tile) && typeof tile.query === "string") out.push({ ref: key, label: labelOf(tile.title), query: tile.query });
  }
  return out;
}

export function notebookQueries(content: unknown): SourceQuery[] {
  const sections = isObject(content) && Array.isArray(content.sections) ? (content.sections as unknown[]) : [];
  const out: SourceQuery[] = [];
  sections.forEach((section, index) => {
    if (!isObject(section) || section.type !== "dql") return;
    const state = isObject(section.state) ? section.state : {};
    const input = isObject(state.input) ? state.input : {};
    if (typeof input.value !== "string") return;
    const ref = typeof section.id === "string" && section.id ? section.id : String(index);
    out.push({ ref, label: labelOf(section.title), query: input.value });
  });
  return out;
}

export function workflowQueries(workflow: unknown): SourceQuery[] {
  const tasks = isObject(workflow) && isObject(workflow.tasks) ? workflow.tasks : {};
  const out: SourceQuery[] = [];
  for (const [key, task] of Object.entries(tasks)) {
    if (!isObject(task) || !isObject(task.input) || typeof task.input.query !== "string") continue;
    out.push({ ref: key, label: labelOf(task.name) ?? key, query: task.input.query });
  }
  return out;
}

/** The analyzer input keys that hold a detector's DQL. Live (test tenant): nearly all use
 * `query`; a few use `query.expression`. */
const QUERY_KEYS = new Set(["query", "query.expression"]);

/** Every DQL string of a settings object's value: a string under a QUERY_KEYS key, or the
 * value of a `{ key: "query" | "query.expression", value }` analyzer input, at any depth. */
export function detectorQueries(settingsObject: unknown, objectId: string): SourceQuery[] {
  const value = isObject(settingsObject) && isObject(settingsObject.value) ? settingsObject.value : settingsObject;
  const title = isObject(value) ? labelOf(value.title) : null;
  const found: string[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (depth > 12) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (!isObject(node)) return;
    if (typeof node.key === "string" && QUERY_KEYS.has(node.key) && typeof node.value === "string") found.push(node.value);
    for (const [key, child] of Object.entries(node)) {
      if (QUERY_KEYS.has(key) && typeof child === "string") found.push(child);
      else walk(child, depth + 1);
    }
  };
  walk(value, 0);
  return Array.from(new Set(found)).map((query, index) => ({ ref: index === 0 ? objectId : `${objectId}#${index + 1}`, label: title, query }));
}

// ---------------------------------------------------------------------------------------
// Fetchers.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SETTINGS_OBJECT_ID = /^[A-Za-z0-9_-]{1,512}$/;

export function isWorkflowId(id: string): boolean {
  return UUID.test(id);
}

export function isSettingsObjectId(id: string): boolean {
  return SETTINGS_OBJECT_ID.test(id);
}

const INACCESSIBLE: LoadedSource = { accessible: false, queries: [] };

async function textOf(content: unknown): Promise<string> {
  if (typeof content === "string") return content;
  if (isObject(content) && typeof content.get === "function") {
    return (content as { get: (type: "text") => Promise<string> }).get("text");
  }
  if (content instanceof Uint8Array) return new TextDecoder().decode(content);
  return "";
}

async function loadNotebook(documentId: string): Promise<LoadedSource> {
  const loaded = await limitSourceFetch(() => withTransientRetry(() => documentsClient.getDocument({ id: documentId })));
  return { accessible: true, queries: notebookQueries(JSON.parse((await textOf(loaded.content)) || "{}")) };
}

async function getPlatformJson(url: string): Promise<unknown> {
  const response = await limitSourceFetch(() => withTransientRetry(() => httpClient.send({ url, method: "GET" })));
  return response.body("json");
}

async function loadDashboard(documentId: string): Promise<LoadedSource> {
  const fetched = await fetchDashboardTiles(documentId);
  return fetched.accessible ? { accessible: true, queries: dashboardQueries(fetched.tiles) } : INACCESSIBLE;
}

/** Loads one source object; never rejects. */
export async function loadSource(ref: SourceRef): Promise<LoadedSource> {
  try {
    switch (ref.kind) {
      case "dashboard_tile":
        return await loadDashboard(ref.id);
      case "notebook_section":
        return await loadNotebook(ref.id);
      case "workflow_task":
        if (!isWorkflowId(ref.id)) return INACCESSIBLE;
        return { accessible: true, queries: workflowQueries(await getPlatformJson(`/platform/automation/v1/workflows/${encodeURIComponent(ref.id)}`)) };
      case "anomaly_detector":
        if (!isSettingsObjectId(ref.id)) return INACCESSIBLE;
        return {
          accessible: true,
          queries: detectorQueries(await getPlatformJson(`/platform/classic/environment-api/v2/settings/objects/${encodeURIComponent(ref.id)}`), ref.id),
        };
    }
  } catch {
    // 403 / 404 (including a scope the running app was not granted), an unparseable body,
    // or a transient error on every retry: no text for this source, never an error.
    return INACCESSIBLE;
  }
}

/** Fetches each source object once per call. */
export class QuerySourceLoader {
  private readonly sources = new Map<string, Promise<LoadedSource>>();

  constructor(private readonly load: (ref: SourceRef) => Promise<LoadedSource> = loadSource) {}

  get(ref: SourceRef): Promise<LoadedSource> {
    const key = `${ref.kind}:${ref.id}`;
    let source = this.sources.get(key);
    if (source === undefined) {
      source = this.load(ref).catch((): LoadedSource => INACCESSIBLE);
      this.sources.set(key, source);
    }
    return source;
  }

  /** Distinct source objects requested so far. */
  get size(): number {
    return this.sources.size;
  }
}
