import React, { useEffect, useMemo, useState } from "react";
import { useCachedAppFunction } from "../lib/appFunctionCache";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph } from "@dynatrace/strato-components/typography";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { FilterField, convertStringToFilterFieldTree } from "@dynatrace/strato-components/filters";
import { InventoryTable, type EnrichedInventoryRowWithId } from "../components/inventory/InventoryTable";
import { InventoryDetailSheet } from "../components/inventory/InventoryDetailSheet";
import { InventorySummaryCard } from "../components/inventory/InventorySummaryCard";
import {
  buildInventoryFilterValidatorMap,
  extractFilterClauses,
  extractSingleAppContextEqualsFilter,
  extractSingleUserEqualsFilter,
  type StructuredFilterClause,
} from "../lib/inventoryFilter";
import { buildDocumentDeepLink } from "../lib/deepLink";
import { canonicalizeDocumentId } from "../lib/documentId";
import type { PendingInventoryFilter } from "../lib/crossTabNav";
import { findMatchingRecommendations } from "../lib/queryMatch";
import type { EnrichedInventoryRow, TopQueryIdRow } from "../types/inventory";
import type {
  HighRefreshDashboardRow,
  LogToMetricCandidateRow,
  MissingBestPracticesRow,
  TrueDuplicateRow,
  ZombieQueryRow,
} from "../types/recommendations";

export interface QueryInventoryProps {
  /** Live value from the app-level TimeframeSelector, same wiring as the Overview and
   * Attribution tabs (Bug #5 fix, Phase 5a) — these 3 functions had never received the
   * Phase 4 Bug1 timeframe-wiring fix and were still hardcoded to now() - 30d. */
  timeframe: { from: string; to: string };
  /** Phase 9, Step 9: a filter value passed from an Overview chart click, applied once
   * and then consumed (cleared) — the FilterField itself stays fully user-editable
   * afterward, not a permanently-reapplied hidden filter. */
  pendingFilter: PendingInventoryFilter | null;
  onConsumePendingFilter: () => void;
}

export const QueryInventory = ({
  timeframe,
  pendingFilter,
  onConsumePendingFilter,
}: QueryInventoryProps) => {
  const topQueryIds = useCachedAppFunction<TopQueryIdRow[]>({
    name: "inventoryTopQueryIds",
    data: timeframe,
  });
  // Security Fix Prompt S2, Part A: replaces the old raw-DQL `filterDql` string
  // (Bug #5 fix, Phase 5a, Step 3) with a structured {field, operator, value}[]
  // contract — extracted from the FilterField's own parsed syntax tree via
  // extractFilterClauses, sent to inventoryEnriched, and independently rebuilt into
  // DQL server-side (api/lib/inventoryFilterContract.ts), never trusting client-built
  // DQL text again. See Security_Findings.md, S-01, for why.
  const [filterClauses, setFilterClauses] = useState<StructuredFilterClause[]>([]);
  // Set when the committed filter is a real, parsed shape this app doesn't support
  // (an OR combination, a nested group, or an operator/value type outside the
  // supported set) — shown to the user instead of silently running an unfiltered
  // query they didn't ask for.
  const [filterUnsupportedMessage, setFilterUnsupportedMessage] = useState<string | null>(null);
  // Phase 9, Step 9: FilterField is now controlled (was uncontrolled before this phase —
  // `onFilter` alone doesn't let a value be programmatically seeded). `filterValue` is
  // the field's own live text; `filterClauses` above stays the separately-committed
  // structured filter, unchanged in meaning.
  const [filterValue, setFilterValue] = useState("");
  // Restored fast path (see lib/inventoryFilter.ts's own comment for the full story):
  // set only when the committed filter is EXACTLY a single `user == <value>` clause —
  // sent alongside filterDql so the backend can use the proven-working, billing-events-
  // first pre-filter for this specific case instead of the general flipped-join path.
  const [filterUserEmail, setFilterUserEmail] = useState<string | null>(null);
  // Ad-hoc user report ("appContext = dynatrace.notebooks returns no rows even with a
  // real, correctly-spelled value") — same real pattern as filterUserEmail above: set
  // only when the committed filter is EXACTLY a single `appContext == <value>` clause,
  // routing to api/inventoryEnriched.function.ts's own dedicated fast path instead of
  // the general path's bounded, unrandomized sample (see that function's own comment
  // for the real, live-confirmed root cause).
  const [filterAppContext, setFilterAppContext] = useState<string | null>(null);
  const enriched = useCachedAppFunction<EnrichedInventoryRow[]>({
    name: "inventoryEnriched",
    data: { ...timeframe, filterClauses, filterUserEmail, filterAppContext },
  });

  // Ad-hoc user report: `appContext` had no real value suggestions, unlike `table` —
  // see api/inventoryAppContextValues.function.ts's own comment for the full
  // investigation. Real, live values, refetched whenever the timeframe changes (the
  // real set of contexts a tenant produces can shift over time).
  const appContextValues = useCachedAppFunction<string[]>({
    name: "inventoryAppContextValues",
    data: timeframe,
  });
  const filterValidatorMap = useMemo(
    () => buildInventoryFilterValidatorMap(appContextValues.data ?? []),
    [appContextValues.data]
  );

  // Phase 9, Step 10: fetch the 5 query-scoped Recommendations/Governance finding
  // types (RwiqOpportunity excluded — not query-scoped, see lib/queryMatch.ts) so the
  // detail Sheet can cross-reference the selected row against all of them. Each is
  // already timeframe-scoped and bounded (<=100 rows) — the same real cost as fetching
  // them on the Recommendations/Governance tab itself, just fetched here instead.
  const trueDuplicate = useCachedAppFunction<TrueDuplicateRow[]>({
    name: "recommendationsTrueDuplicate",
    data: timeframe,
  });
  const missingBestPractices = useCachedAppFunction<MissingBestPracticesRow[]>({
    name: "recommendationsMissingBestPractices",
    data: timeframe,
  });
  const highRefreshDashboard = useCachedAppFunction<HighRefreshDashboardRow[]>({
    name: "recommendationsHighRefreshDashboard",
    data: timeframe,
  });
  const logToMetricCandidate = useCachedAppFunction<LogToMetricCandidateRow[]>({
    name: "recommendationsLogToMetricCandidate",
    data: timeframe,
  });
  const zombieQuery = useCachedAppFunction<ZombieQueryRow[]>({
    name: "recommendationsZombieQuery",
    data: timeframe,
  });

  const [activeRow, setActiveRow] = useState<EnrichedInventoryRowWithId | null>(null);

  const activeRowRecommendations = useMemo(() => {
    if (!activeRow) return [];
    return findMatchingRecommendations(activeRow.queryText, {
      trueDuplicate: trueDuplicate.data ?? [],
      missingBestPractices: missingBestPractices.data ?? [],
      highRefreshDashboard: highRefreshDashboard.data ?? [],
      logToMetricCandidate: logToMetricCandidate.data ?? [],
      zombieQuery: zombieQuery.data ?? [],
    });
  }, [
    activeRow,
    trueDuplicate.data,
    missingBestPractices.data,
    highRefreshDashboard.data,
    logToMetricCandidate.data,
    zombieQuery.data,
  ]);

  // Phase 9, Step 9: apply a pending cross-tab filter exactly once, via the SAME real
  // parser pipeline the manually-typed filter uses (convertStringToFilterFieldTree) —
  // not a hand-built syntax tree. Confirmed live via a direct Node-level parser test
  // (bypassing the UI) that an unquoted `key=value` string parses correctly for both a
  // bare word ("table=logs") and a real email address with "@"/"." characters
  // ("user=jane.doe@example.com.au") — no quoting needed for either of this
  // filter's 2 click-through-capable keys.
  useEffect(() => {
    if (!pendingFilter) return;
    const expression = `${pendingFilter.field}=${pendingFilter.value}`;
    const { tree, isValid } = convertStringToFilterFieldTree(expression, {
      validatorMap: filterValidatorMap,
    });
    setFilterValue(expression);
    if (isValid && tree) {
      const clauses = extractFilterClauses(tree);
      setFilterClauses(clauses ?? []);
      setFilterUnsupportedMessage(
        clauses === null ? "This filter combination isn't supported — no filter was applied." : null
      );
      setFilterUserEmail(extractSingleUserEqualsFilter(tree));
      setFilterAppContext(extractSingleAppContextEqualsFilter(tree));
    }
    onConsumePendingFilter();
    // onConsumePendingFilter is a stable setState-wrapper identity from the parent;
    // filterValidatorMap omitted since it's derived, stable-enough live data, not user
    // interaction — re-running this effect only for a NEW pendingFilter is intended.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingFilter]);

  const topQueryIdRows = topQueryIds.data ?? [];
  const enrichedRows = enriched.data ?? [];

  const isLoading = topQueryIds.isLoading || enriched.isLoading;
  const firstError = topQueryIds.error ?? enriched.error;

  const hasActiveFilter = filterClauses.length > 0 || filterUserEmail !== null;
  const showEmptyFilterMessage = hasActiveFilter && !isLoading && enrichedRows.length === 0;

  return (
    <Flex flexDirection="column" gap={24} padding={16}>
      {firstError && (
        <MessageContainer variant="critical">
          <MessageContainer.Title>Failed to load Query Inventory data</MessageContainer.Title>
          <MessageContainer.Description>{firstError.message}</MessageContainer.Description>
        </MessageContainer>
      )}

      <InventorySummaryCard rows={topQueryIdRows} loading={isLoading} timeframe={timeframe} />

      <Flex flexDirection="column" gap={8}>
        <Heading level={3}>Query Inventory</Heading>
        <FilterField
          validatorMap={filterValidatorMap}
          autoSuggestions
          defaultSuggestionsCount={{ empty: -1, filled: 10 }}
          // Real bug found and fixed (ad-hoc user report): this placeholder previously
          // read "table=logs and billedGiB>100" — `billedGiB` was never one of this
          // filter's real 4 keys (table/user/appContext/documentId, see
          // lib/inventoryFilter.ts), so the app's own example was rejected by its own
          // validator. Confirmed live against the real installed parser
          // (convertStringToFilterFieldTree): the old placeholder text returned
          // `isValid: false`; this one returns `isValid: true` with correct DQL output.
          placeholder="Filter, e.g. table=logs and user=jdoe@example.com"
          // Phase 9, Step 9: now controlled (value/onChange) so a cross-tab
          // click-through can seed real, visible text the user can then edit or clear
          // like any normal filter entry — not a hidden, unremovable filter.
          value={filterValue}
          onChange={(value) => setFilterValue(value)}
          onFilter={({ syntaxTree, isValid }) => {
            if (!isValid) return;
            const clauses = syntaxTree ? extractFilterClauses(syntaxTree) : [];
            setFilterClauses(clauses ?? []);
            setFilterUnsupportedMessage(
              clauses === null ? "This filter combination isn't supported — no filter was applied." : null
            );
            setFilterUserEmail(syntaxTree ? extractSingleUserEqualsFilter(syntaxTree) : null);
            setFilterAppContext(syntaxTree ? extractSingleAppContextEqualsFilter(syntaxTree) : null);
          }}
        />
        {filterUnsupportedMessage && <Paragraph>{filterUnsupportedMessage}</Paragraph>}
        {/* A filter now searches every matching query in the selected timeframe — either
            via the exact-user fast path (up to 500 of that user's own queries) or the
            general flipped-join path (up to 2,000 results) — see
            api/inventoryEnriched.function.ts for the real tradeoff each makes. */}
        <Paragraph>
          {hasActiveFilter
            ? filterUserEmail
              ? `Showing up to 500 of ${filterUserEmail}'s own queries in the selected timeframe.`
              : "Showing every matching query in the selected timeframe (up to 2,000 results)."
            : "Showing the top 50 costliest queries in the selected timeframe. Add a filter to search across all matching queries instead."}
        </Paragraph>
        {showEmptyFilterMessage && (
          <Paragraph>No queries matched this filter in the selected timeframe.</Paragraph>
        )}
        <InventoryTable
          rows={enrichedRows}
          loading={isLoading}
          activeRowId={activeRow?.id ?? null}
          onActiveRowChange={setActiveRow}
        />
      </Flex>

      <InventoryDetailSheet
        row={activeRow}
        onDismiss={() => setActiveRow(null)}
        documentDeepLink={(row) => buildDocumentDeepLink(row.appType, canonicalizeDocumentId(row.documentId))}
        recommendations={activeRowRecommendations}
      />
    </Flex>
  );
};
