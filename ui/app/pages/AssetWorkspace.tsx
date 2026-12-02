import React, { useMemo, useState } from "react";
import { useCachedAppFunction, type CachedAppFunctionResult } from "../lib/appFunctionCache";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph } from "@dynatrace/strato-components/typography";
import { MessageContainer, Accordion } from "@dynatrace/strato-components/content";
import { Button } from "@dynatrace/strato-components/buttons";
import { AssetWorkspaceTable } from "../components/assetWorkspace/AssetWorkspaceTable";
import type { AssetWorkspaceRowWithId } from "../components/assetWorkspace/AssetWorkspaceTable";
import { AssetWorkspaceDetailPanel } from "../components/assetWorkspace/AssetWorkspaceDetailPanel";
import { DetailWorkspace } from "../components/shared/DetailWorkspace";
import type { AssetWorkspaceRow, AssetWorkspaceSummaryResult } from "../types/assetWorkspace";
import { describeFunctionFailure } from "../lib/functionFailure";

export interface AssetWorkspaceProps {
  timeframe: { from: string; to: string };
  /** Q13e, Step 2 — the full `assetWorkspaceSummary` fetch, lifted to App.tsx and
   * shared with the Quadrant tab (see Quadrant.tsx's own `QuadrantProps.summaryResult`
   * doc comment for the measured duplicate-fetch problem this fixes). The fast,
   * findings-only path below is unaffected — it is never needed by Quadrant, so it
   * stays local to this component. */
  summaryResult: CachedAppFunctionResult<AssetWorkspaceSummaryResult>;
}

// Phase 21: the 5 real asset types this app's own classifyAssetType function produces
// (api/assetWorkspaceSummary.function.ts), in the fixed display order the user
// requested.
//
// Phase 22 (superseding the Phase 21/21a note previously here): the real reason a
// cost-bearing notebook never appeared — the 6 governance checks' own real gates/top-N
// rankings genuinely excluding notebook-sourced queries — is unchanged and still real
// (see the Architecture doc's B5 items on the corrected root cause). What changed is
// this tab's own population rule, per the user's explicit Phase 21a option (b) decision:
// Asset Workspace no longer shows ONLY "assets with findings" — it now also shows every
// real, cost-bearing document-backed asset from api/lib/documentCostCensus.ts, even with
// zero findings, each honestly labeled "Cost-bearing asset with no current governance
// finding" (row.zeroFindingStatusMessage) rather than either being fabricated a finding
// or omitted. An asset-type section is only genuinely empty now when neither the census
// nor any finding type produced a real row for it.
// Phase 23, Part C2/C3: originally `isDocumentBacked`, marking the 2 asset types the
// real document cost census (api/lib/documentCostCensus.ts) covers — only those got the
// real primary/secondary "needing attention" vs "no current recommendation" split,
// since only they could have a genuine zero-finding-but-cost-bearing row.
//
// Phase 27b: renamed to `hasZeroFindingSplit` and extended to "Query API / Integration"
// too. Real root cause this fixed: Phase 27's ranking change (excluding near-zero-billed
// tables from High-volume Query Owner's top-30) revealed that a real, cost-bearing
// non-document identity can lose its only finding and become genuinely invisible — not
// because its cost changed, but because a ranking cutoff moved. api/lib/
// integrationCostCensus.ts now covers the whole "Query API / Integration" space (not
// just the generic fallback bucket) and seeds a zero-finding row for it the same way the
// document census already does, so this section needs the same split. Davis Anomaly
// Detector and Workflow are each a single, real, well-known context with an existing
// finding today — no census exists for them and none is added here; if either ever loses
// its only finding the same way, it would need the identical fix applied to it (a
// disclosed, real limitation of this round's fix, not silently assumed impossible).
// Q20-B: both are now one clubbed, census-priced asset each (D1); they keep a single
// table — there is exactly one row per type.
const ASSET_TYPE_SECTIONS: { assetType: string; heading: string; hasZeroFindingSplit: boolean }[] = [
  { assetType: "Dashboard", heading: "Dashboard", hasZeroFindingSplit: true },
  { assetType: "Notebook", heading: "Notebook", hasZeroFindingSplit: true },
  { assetType: "Davis Anomaly Detector", heading: "Davis Anomaly Detector", hasZeroFindingSplit: false },
  { assetType: "Workflow", heading: "Workflow", hasZeroFindingSplit: false },
  { assetType: "Query API / Integration", heading: "Query API / Integration", hasZeroFindingSplit: true },
];

// Phase 17: a pure aggregation/visualisation view over the 6 existing finding-type
// functions' own real output (api/assetWorkspaceSummary.function.ts). This tab NEVER
// creates, modifies, re-ranks, or re-detects findings — the recommendation engine (the
// Recommendations tab and its 6 backing functions) remains the sole system of record.
// List view only this round — the quadrant view is deliberately deferred until this is
// visually confirmed.
//
// Phase 21: split into one table PER real asset type (superseding Phase 19's own
// recommendation to keep a single table, per the user's explicit decision). Phase 18's
// "pin not-attributable rows to the bottom" logic is now obsolete and removed at the
// source (api/assetWorkspaceSummary.function.ts) — with separate tables, a Davis
// Anomaly Detector/Workflow/Query API row no longer competes with a Dashboard row for
// position in a shared list, so each table sorts purely by cost descending.
export const AssetWorkspace = ({ timeframe, summaryResult: full }: AssetWorkspaceProps) => {
  // Phase 27d, Part B2 — deferred loading. `fast` (no census, real ~4-5s) renders the
  // primary "Assets needing attention" section immediately; `full` (real cost census,
  // real ~9-13s) replaces it entirely once it resolves. Real, live-confirmed critical-
  // path finding (Phase 27c/27d): the primary section's own content never depended on
  // census data, so this is a genuine speed-up, not a display trick — every row shown
  // from `fast` is real, current finding data, just without the cost-census layer.
  //
  // Q13e, Step 2 — `full` is now the SHARED fetch passed down from App.tsx (see
  // `AssetWorkspaceProps.summaryResult`'s own doc comment); `fast` stays local since
  // Quadrant never needs it.
  const fast = useCachedAppFunction<AssetWorkspaceSummaryResult>({
    name: "assetWorkspaceFindings",
    data: timeframe,
  });
  // Once the full, cost-inclusive result has arrived, it is the sole source of truth —
  // never blended field-by-field with the fast result, which would risk mixing a stale
  // finding count with a fresh cost figure or vice versa.
  const summary = full.data ?? fast.data;
  const costDataLoaded = full.data !== undefined;
  const isLoading = fast.isLoading && full.isLoading;
  const failedCall = fast.error ?? full.error;
  const loadFailure = failedCall ? describeFunctionFailure(failedCall, "Asset Workspace data") : null;

  const [activeRow, setActiveRow] = useState<AssetWorkspaceRowWithId | null>(null);

  const rowsByType = useMemo(() => {
    const grouped = new Map<string, AssetWorkspaceRow[]>();
    for (const row of summary?.rows ?? []) {
      const list = grouped.get(row.assetType) ?? [];
      list.push(row);
      grouped.set(row.assetType, list);
    }
    return grouped;
  }, [summary]);

  // Real bug fix (Phase 23 regression, user-reported "pop-up not working"): the
  // installed DataTable's own useRowInteractivity hook resets activeRow to null
  // whenever its `data` prop's ARRAY REFERENCE changes (confirmed by reading the
  // installed useRowInteractivity.js directly — a useEffect keyed on `options.data`
  // calls `onActiveRowChange(null)` on every change after the first render). The
  // Phase 23 primary/secondary split computed `needingAttention`/
  // `noCurrentRecommendation` via bare `.filter()` calls INSIDE the render body — a
  // brand-new array every render. Clicking a row calls setActiveRow -> re-renders this
  // component -> re-filters into new array references -> AssetWorkspaceTable's own
  // `rowsWithId` useMemo (keyed on that now-different `rows` reference) produces a new
  // array too -> the DataTable sees its `data` prop change identity -> immediately
  // fires onActiveRowChange(null) -> the just-opened detail sheet closes instantly.
  // Fixed by memoizing every per-section row list here, keyed on `rowsByType` (itself
  // already stable unless summary.data actually changes) — the arrays now keep the
  // SAME reference across a click-triggered re-render, so the DataTable's own data
  // prop stays referentially stable and the reset effect never fires.
  const sections = useMemo(
    () =>
      ASSET_TYPE_SECTIONS.map(({ assetType, heading, hasZeroFindingSplit }) => {
        const rows = rowsByType.get(assetType) ?? [];
        return {
          assetType,
          heading,
          hasZeroFindingSplit,
          rows,
          needingAttention: hasZeroFindingSplit ? rows.filter((row) => row.recommendationCount > 0) : [],
          noCurrentRecommendation: hasZeroFindingSplit ? rows.filter((row) => row.recommendationCount === 0) : [],
        };
      }),
    [rowsByType]
  );

  // Phase 27e, Part C1/C2 — real, live-reported layout instability: the secondary
  // section only existed once census data arrived (it is built entirely from census
  // rows), so 3 of 5 asset types gained a whole extra section mid-read, moving every
  // heading below them. The section now ALWAYS renders (see the JSX below) so its own
  // position never moves; only its internal content changes once real data arrives.
  //
  // Explicit user request (post-27e): these secondary sections must stay collapsed by
  // default on load regardless of how the real primary/secondary counts compare —
  // Phase 27c's own "expand when secondary exceeds primary" auto-expand rule is
  // removed. `expandedSection` is now purely user-driven: it only ever changes when the
  // user themselves toggles a section via `onExpandChange` below.
  const [expandedSection, setExpandedSection] = useState<Record<string, string | undefined>>({});

  // Q19-L — fills the shell's bounded tab panel: the sections scroll in the left column
  // and the details pane sits beside them while a row is selected
  // (shared/DetailWorkspace). History: opening the old `PageLayout.Details` panel reset
  // this page's scroll to the top on every row click (Strato's DetailsLayout swapped the
  // page's `<main>` node the first time the panel appeared — confirmed live via
  // Playwright), which is why it used to be always rendered with `collapsed`. The pane
  // no longer portals or replaces any parent: the scrolling content column is always
  // mounted in the same position, and only the pane beside it comes and goes.
  return (
    <DetailWorkspace
      onClose={() => setActiveRow(null)}
      detail={
        activeRow && (
          <AssetWorkspaceDetailPanel row={activeRow} costLoading={!costDataLoaded} onClose={() => setActiveRow(null)} />
        )
      }
    >
      <Flex flexDirection="column" gap={24}>
        {loadFailure && (
          <MessageContainer variant="critical">
            <MessageContainer.Title>{loadFailure.title}</MessageContainer.Title>
            <MessageContainer.Description>{loadFailure.description}</MessageContainer.Description>
          </MessageContainer>
        )}

        {/* Phase 27d, Part C4 — real, honest failure surfacing, visually distinct from
            the loading state below: this only appears once `full` has actually
            completed AND some of its own real queries failed even after retry (never
            shown while merely loading). Names what's affected in real terms and offers a
            real re-run without reloading the whole app. */}
        {full.data?.incomplete && (
          <MessageContainer variant="warning">
            <MessageContainer.Title>Some data could not be loaded</MessageContainer.Title>
            <MessageContainer.Description>
              <Flex flexDirection="column" gap={8}>
                <div>
                  Some data could not be loaded for {full.data.failedQueryCount} of {full.data.totalQueryCount} real
                  queries after retry. Affected: {full.data.incompleteIdentities.join(", ") || "see individual rows below"}.
                  Figures for these specific rows are a real but partial undercount — marked "Incomplete" below, not
                  shown as $0 or missing.
                </div>
                <div>
                  <Button onClick={() => void full.refetch()} disabled={full.isLoading}>
                    {full.isLoading ? "Retrying…" : "Retry"}
                  </Button>
                </div>
              </Flex>
            </MessageContainer.Description>
          </MessageContainer>
        )}

        <Flex flexDirection="column" gap={8}>
          <Heading level={3}>Asset Workspace</Heading>
          <Paragraph>
            A remediation work queue: which assets have real optimisation findings, and
            what to address next. For Dashboard, Notebook, and Query API / Integration
            assets, "Assets needing attention" lists real, current governance findings,
            cost-sorted — this is the primary section. Assets with no current
            recommendation are kept as a separate, collapsed, secondary section — real
            cost evidence, never presented as an optimisation recommendation itself; this
            tab never invents a finding to justify a row's presence, and never changes
            what counts as a finding, since the recommendation engine remains the sole
            system of record.
            "Actual Asset Cost" (real, from billing events) and "Recommendation-Associated
            Cost" (the sum of matching findings' own cost, which can double-count a query
            that appears in more than one finding type) are kept as two separate,
            honestly-labeled columns — never added together.
          </Paragraph>
        </Flex>

        {sections.map(({ assetType, heading, hasZeroFindingSplit, rows, needingAttention, noCurrentRecommendation }) => {
          if (rows.length === 0 && !isLoading) {
            return (
              <Flex key={assetType} flexDirection="column" gap={8}>
                <Heading level={4}>{heading}</Heading>
                <Paragraph>No real {heading} assets currently have cost or findings.</Paragraph>
              </Flex>
            );
          }

          // Phase 23, Part C2 (explicit user decision): split into a primary "needing
          // attention" work queue (real findings) and a secondary, visually-collapsed "no
          // current recommendation" section (real cost, zero findings) — never mixed into
          // one undifferentiated table, and never described as a recommendation itself.
          // Phase 27b: extended from "document-backed only" to any type with real
          // zero-finding-but-cost-bearing coverage (see ASSET_TYPE_SECTIONS's own
          // comment) — Davis/Workflow keep a single table since no census covers them.
          if (!hasZeroFindingSplit) {
            return (
              <Flex key={assetType} flexDirection="column" gap={8}>
                <Heading level={4}>{heading}</Heading>
                <AssetWorkspaceTable
                  rows={rows}
                  loading={isLoading}
                  costLoading={!costDataLoaded}
                  // Q20-B: Davis anomaly detectors and Workflows are priced by the
                  // context cost census now, so their values wait for it too.
                  hasCensusCoverage
                  activeRowId={activeRow?.id ?? null}
                  onActiveRowChange={setActiveRow}
                />
              </Flex>
            );
          }

          return (
            <Flex key={assetType} flexDirection="column" gap={8}>
              <Heading level={4}>{heading}</Heading>

              <Flex flexDirection="column" gap={4}>
                <Heading level={5}>Assets needing attention</Heading>
                {needingAttention.length === 0 && !isLoading ? (
                  <Paragraph>No real {heading} assets currently have a governance finding.</Paragraph>
                ) : (
                  <AssetWorkspaceTable
                    rows={needingAttention}
                    loading={isLoading}
                    costLoading={!costDataLoaded}
                    hasCensusCoverage
                    activeRowId={activeRow?.id ?? null}
                    onActiveRowChange={setActiveRow}
                  />
                )}
              </Flex>

              {/* Phase 27e, Part C1 — real, live-reported layout instability: this section
                  used to only exist once `noCurrentRecommendation.length > 0`, which is
                  genuinely impossible before the census loads (this section IS built from
                  census rows) — so it appeared mid-read for Dashboard/Notebook/Query API
                  and pushed every following heading down. It now ALWAYS renders for any
                  type with a zero-finding split, reserving its real final position from
                  the very first render; only its own label/content change once real data
                  arrives, never its presence. */}
              <Accordion
                expanded={expandedSection[assetType]}
                onExpandChange={(value) =>
                  setExpandedSection((prev) => ({ ...prev, [assetType]: value as string | undefined }))
                }
              >
                <Accordion.Section id={`${assetType}-no-recommendation`}>
                  <Accordion.SectionLabel>
                    {costDataLoaded
                      ? `Assets with no current recommendation (${noCurrentRecommendation.length})`
                      : "Assets with no current recommendation (Loading…)"}
                  </Accordion.SectionLabel>
                  <Accordion.SectionContent>
                    <Flex flexDirection="column" gap={4}>
                      <Paragraph>
                        These assets have measured query cost but currently hold no
                        governance finding — not an optimisation recommendation, real
                        cost visibility only, and not a signal that this activity has
                        been reviewed or resolved.
                      </Paragraph>
                      {!costDataLoaded ? (
                        <AssetWorkspaceTable
                          rows={[]}
                          loading
                          costLoading
                          hasCensusCoverage
                          activeRowId={activeRow?.id ?? null}
                          onActiveRowChange={setActiveRow}
                        />
                      ) : noCurrentRecommendation.length === 0 ? (
                        <Paragraph>No real {heading} assets currently have cost with no finding.</Paragraph>
                      ) : (
                        <AssetWorkspaceTable
                          rows={noCurrentRecommendation}
                          loading={false}
                          costLoading={false}
                          hasCensusCoverage
                          activeRowId={activeRow?.id ?? null}
                          onActiveRowChange={setActiveRow}
                        />
                      )}
                    </Flex>
                  </Accordion.SectionContent>
                </Accordion.Section>
              </Accordion>
            </Flex>
          );
        })}
      </Flex>
    </DetailWorkspace>
  );
};
