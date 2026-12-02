import type { FilterFieldTree, FilterFieldValidatorMap } from "@dynatrace/strato-components/filters";
import type { AssetWorkspaceRow, AssetWorkspaceSummaryResult } from "../types/assetWorkspace";
import type { RealQueryResolutionStatus } from "../types/recommendations";
import type { AssetWorkspaceRowWithId } from "../components/assetWorkspace/AssetWorkspaceTable";
import type { QueriesBilledRow } from "../types/queriesBilled";
import { clubbedAssetLabel } from "./assetLabels";

// R7b-2 — the Queries tab's pure model: every billed query of the window (api/queriesBilled,
// one row per query text × asset × user × data type × table, billed cost only), the facet
// values the left panel and the "Type to filter" field narrow on, and the asset row the
// shared details panel opens for a query. Client-side over the rows already loaded: a facet
// value's count is the number of rows shown when it is selected on top of the others.
// Users arrive masked from the API (maskEmail) and are never unmasked here.

export type FacetKey = "assetType" | "asset" | "table" | "user" | "dataType";
/** Selected values per facet; an absent or empty list means "any". Values within one facet
 * are alternatives (OR); facets combine with AND. */
export type FacetSelection = Partial<Record<FacetKey, string[]>>;
export type FacetValues = Record<FacetKey, string[]>;

/** Panel order. */
export const FACETS: FacetKey[] = ["assetType", "asset", "table", "user", "dataType"];

export const FACET_LABEL: Record<FacetKey, string> = {
  assetType: "Asset type",
  asset: "Asset",
  table: "Table",
  user: "User",
  dataType: "Data type",
};

/** Facets with a search box in the panel (many values). */
export const SEARCHABLE_FACETS: ReadonlySet<FacetKey> = new Set<FacetKey>(["asset", "user"]);

export interface QueryItem extends QueriesBilledRow {
  /** = queryKey (stable per visible grain). */
  id: string;
  /** The asset's display name (document id, app / integration name, clubbed label). */
  assetName: string;
  facets: FacetValues;
}

const DOCUMENT_RESIDUAL_PREFIX = "document-residual:";

/** The asset's display name: the document id for a document, "<type> (no document id)" for
 * a document residual, else the clubbed label (Davis / Workflows / unattributed Query API)
 * or the asset key (the app, integration or credential label). */
export function assetNameOf(row: Pick<QueriesBilledRow, "assetId" | "assetType" | "documentId" | "sourceContext">): string {
  if (row.assetId.startsWith(DOCUMENT_RESIDUAL_PREFIX)) {
    return `${row.assetId.slice(DOCUMENT_RESIDUAL_PREFIX.length) || row.assetType} (no document id)`;
  }
  if (row.documentId) return row.documentId;
  return clubbedAssetLabel(row.sourceContext) ?? (row.sourceContext || row.assetType);
}

export function buildQueryItems(rows: QueriesBilledRow[]): QueryItem[] {
  return rows.map((row) => {
    const assetName = assetNameOf(row);
    return {
      ...row,
      id: row.queryKey,
      assetName,
      facets: {
        assetType: [row.assetType],
        asset: [assetName],
        table: row.table ? [row.table] : [],
        user: row.user ? [row.user] : [],
        dataType: [row.dataType],
      },
    };
  });
}

// --- Filtering --------------------------------------------------------------------------

function activeKeys(selection: FacetSelection): FacetKey[] {
  return (Object.keys(selection) as FacetKey[]).filter((k) => (selection[k]?.length ?? 0) > 0);
}

function matchesFacets(facets: FacetValues, selection: FacetSelection, exceptKey?: FacetKey): boolean {
  for (const key of activeKeys(selection)) {
    if (key === exceptKey) continue;
    const wanted = selection[key]!;
    if (!facets[key].some((v) => wanted.includes(v))) return false;
  }
  return true;
}

function matchesText(item: QueryItem, needle: string): boolean {
  return needle === "" || (item.queryText ?? "").toLowerCase().includes(needle);
}

/** Lower-cased, trimmed query-text search ("" = no search). */
export function normalizeSearch(text: string): string {
  return text.trim().toLowerCase();
}

export function hasActiveFilter(selection: FacetSelection, search: string): boolean {
  return activeKeys(selection).length > 0 || normalizeSearch(search) !== "";
}

/** Rows matching every facet and the query-text search (case-insensitive substring of the
 * 200-character preview the list carries). */
export function applyFilters(items: QueryItem[], selection: FacetSelection, search: string): QueryItem[] {
  const needle = normalizeSearch(search);
  if (activeKeys(selection).length === 0 && needle === "") return items;
  return items.filter((item) => matchesText(item, needle) && matchesFacets(item.facets, selection));
}

export interface FacetOption {
  value: string;
  count: number;
}

/** Values of one facet with their counts over the rows that match the text search and every
 * OTHER facet's selection. Sorted by count, then name; selected values are always listed. */
export function facetOptions(items: QueryItem[], selection: FacetSelection, search: string, key: FacetKey): FacetOption[] {
  const needle = normalizeSearch(search);
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!matchesText(item, needle) || !matchesFacets(item.facets, selection, key)) continue;
    for (const value of item.facets[key]) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  for (const value of selection[key] ?? []) if (!counts.has(value)) counts.set(value, 0);
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Every value of each facet in the data (no selection), for the FilterField's value lists. */
export function allFacetValues(items: QueryItem[]): Record<FacetKey, string[]> {
  const sets: Record<FacetKey, Set<string>> = {
    assetType: new Set(),
    asset: new Set(),
    table: new Set(),
    user: new Set(),
    dataType: new Set(),
  };
  for (const item of items) for (const key of FACETS) for (const value of item.facets[key]) sets[key].add(value);
  const out = {} as Record<FacetKey, string[]>;
  for (const key of FACETS) out[key] = [...sets[key]].sort((a, b) => a.localeCompare(b));
  return out;
}

export function toggleValue(selection: FacetSelection, key: FacetKey, value: string, on: boolean): FacetSelection {
  const current = selection[key] ?? [];
  const next = on ? (current.includes(value) ? current : [...current, value]) : current.filter((v) => v !== value);
  return { ...selection, [key]: next };
}

/** Drops empty facets. */
export function cleanSelection(selection: FacetSelection): FacetSelection {
  const out: FacetSelection = {};
  for (const key of FACETS) if (selection[key]?.length) out[key] = selection[key];
  return out;
}

export interface QuerySums {
  rows: number;
  billedGiB: number;
  billedCost: number;
}

export function sumsOf(items: QueryItem[]): QuerySums {
  let billedGiB = 0;
  let billedCost = 0;
  for (const item of items) {
    billedGiB += item.billedGiB;
    billedCost += item.billedCost;
  }
  return { rows: items.length, billedGiB, billedCost };
}

// --- FilterField sync -------------------------------------------------------------------
// The field's keys are exactly the facet keys (MASTER #55: a narrow, explicit key set —
// exhaustive, each with its own value list). Each active facet is one statement:
// `key = "value"`, or `key in ("a", "b")` for several values of one facet.

function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function selectionToFilterText(selection: FacetSelection): string {
  const parts: string[] = [];
  for (const key of FACETS) {
    const values = selection[key] ?? [];
    if (values.length === 1) parts.push(`${key} = ${quote(values[0])}`);
    else if (values.length > 1) parts.push(`${key} in (${values.map(quote).join(", ")})`);
  }
  return parts.join(" ");
}

export function buildFilterValidatorMap(valuesByKey: Partial<Record<FacetKey, string[]>>): FilterFieldValidatorMap {
  return {
    keyPredicates: FACETS.map((key) => ({
      key,
      displayValue: FACET_LABEL[key],
      valueType: "String",
      comparisonOperators: ["equals", "in"],
      valuePredicate: valuesByKey[key] ?? [],
    })),
    exhaustive: true,
  };
}

/** The selection a committed FilterField tree describes, or null for a shape the facets
 * cannot express (OR, a nested group, another operator, the same facet twice, a value that
 * is not a string). */
export function filterTreeToSelection(tree: FilterFieldTree | null | undefined): FacetSelection | null {
  if (!tree || tree.children.length === 0) return {};
  if (tree.logicalOperator === "OR" && tree.children.length > 1) return null;
  const allowed = new Set<string>(FACETS);
  const selection: FacetSelection = {};
  for (const child of tree.children) {
    if (child.type !== "Statement") return null;
    if (child.key?.type !== "Key" || !allowed.has(child.key.value)) return null;
    const key = child.key.value as FacetKey;
    if (selection[key]) return null;
    const operator = child.comparisonOperator;
    const value = child.value;
    if (operator?.type === "ComparisonOperator" && operator.value === "=" && value?.type === "String") {
      selection[key] = [value.value];
    } else if (operator?.type === "InclusionOperator" && operator.value === "in" && value?.type === "List") {
      const values: string[] = [];
      for (const item of value.value) {
        if (item.type !== "String") return null;
        if (!values.includes(item.value)) values.push(item.value);
      }
      selection[key] = values;
    } else {
      return null;
    }
  }
  return selection;
}

// --- Details panel ----------------------------------------------------------------------

/** The census asset rows (billed + free) of the shared `assetWorkspaceSummary`, by the same
 * id the Queries rows carry (documentId, else "not-attributable:" + sourceContext). */
export function buildSummaryIndex(summary: AssetWorkspaceSummaryResult | undefined): Map<string, AssetWorkspaceRow> {
  const byId = new Map<string, AssetWorkspaceRow>();
  const add = (row: AssetWorkspaceRow) => {
    const id = row.documentId || `not-attributable:${row.sourceContext}`;
    if (!byId.has(id)) byId.set(id, row);
  };
  for (const row of summary?.rows ?? []) add(row);
  for (const free of summary?.freeAssets ?? []) add(free.row);
  return byId;
}

const EMPTY_STATUS_MIX: Record<RealQueryResolutionStatus, number> = {
  resolved: 0,
  probable_variable_match: 0,
  no_matching_tile: 0,
  inaccessible: 0,
  not_applicable: 0,
};

/** The row the shared AssetDetailPanel opens for a query's asset. The census row when the
 * summary has the asset (findings, patterns, quadrant), with the Queries asset type so the
 * panel names the asset as the table does. Otherwise (an App or API credential the census
 * does not split out, a document residual) a row built from this asset's own billed query
 * rows: billed cost, GiB, executions and users, no findings and no quadrant. */
export function assetRowForQuery(
  item: QueryItem,
  allItems: QueryItem[],
  summaryIndex: Map<string, AssetWorkspaceRow>
): AssetWorkspaceRowWithId {
  // An App asset is named by its application context here, but the census keys it by its
  // resolved context (service context first): e.g. "dynatrace.davis.copilot" here is
  // "dt.mcp.gateway" there (the same billing events). Without this the panel would have no findings.
  const census =
    summaryIndex.get(item.assetId) ??
    (item.assetType === "App" && item.appContext ? summaryIndex.get(`not-attributable:${item.appContext}`) : undefined);
  if (census) return { ...census, assetType: item.assetType, id: item.assetId };

  const own = allItems.filter((i) => i.assetId === item.assetId);
  const users = [...new Set(own.map((i) => i.user).filter(Boolean))];
  const sums = sumsOf(own);
  const executions = own.reduce((s, i) => s + i.executions, 0);
  const isDocument = Boolean(item.documentId);
  return {
    id: item.assetId,
    documentId: item.documentId,
    appType: item.appType,
    isNotAttributable: !isDocument,
    sourceContext: isDocument ? "" : item.sourceContext || item.assetName,
    assetType: item.assetType,
    workflowContext: "",
    clubbedMemberCount: null,
    sourceContextExplanation: "",
    recommendationCount: 0,
    byType: { trueDuplicate: 0, highRefresh: 0, missingBestPractices: 0, logToMetric: 0, zombieQuery: 0 },
    resolvedCandidates: [],
    probableCandidates: [],
    affectedUsers: users,
    totalExecutions: executions,
    recommendationAssociatedCostUsd: 0,
    actualAssetCostUsd: sums.billedCost,
    actualBilledGiB: sums.billedGiB,
    actualExecutions: executions,
    hasActualCost: true,
    costIncomplete: false,
    zeroFindingStatusMessage: "",
    resolutionStatusMix: EMPTY_STATUS_MIX,
    sampleQueryText: own[0]?.queryText ?? "",
    queryEvidencePatterns: [],
    effortPatternCount: own.length,
    queryEvidencePatternsTruncated: false,
    readiness: "review",
    quadrant: null,
  };
}

// --- Link-ins ---------------------------------------------------------------------------

// Overview → Top apps rows are Attribution labels (api/lib/contextCostCensus.ts
// ATTRIBUTION_FIELD_DQL): four name an asset type, "API" is the Query API type, and every
// other label is a context with "dt." / "dynatrace." removed, which names an App asset.
const ATTRIBUTION_ASSET_TYPE: Record<string, string> = {
  Notebook: "Notebook",
  Dashboard: "Dashboard",
  "Anomaly Detector": "Davis Anomaly Detector",
  Workflow: "Workflow",
  API: "Query API / Integration",
};

function stripContextPrefix(context: string): string {
  return context.split("dt.").join("").split("dynatrace.").join("");
}

/** The facet selection an Overview Top apps link opens with; {} when nothing matches. */
export function selectionForAttribution(attribution: string, items: QueryItem[]): FacetSelection {
  const assetType = ATTRIBUTION_ASSET_TYPE[attribution];
  if (assetType) return { assetType: [assetType] };
  const names = new Set<string>();
  for (const item of items) {
    if (item.documentId) continue;
    if (stripContextPrefix(item.sourceContext) === attribution || stripContextPrefix(item.appContext) === attribution) {
      names.add(item.assetName);
    }
  }
  return names.size > 0 ? { asset: [...names].sort((a, b) => a.localeCompare(b)) } : {};
}
