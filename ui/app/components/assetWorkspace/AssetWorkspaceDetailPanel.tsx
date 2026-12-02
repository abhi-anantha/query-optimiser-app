import React from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Strong } from "@dynatrace/strato-components/typography";
import { Accordion } from "@dynatrace/strato-components/content";
import { buildAnomalyOptimiserAppLink, buildDocumentDeepLink } from "../../lib/deepLink";
import { formatGiB, formatUsd, maskEmail } from "../../lib/format";
import { RealQueryDqlField, QueryBlock } from "../shared/RealQueryDqlField";
import { ZERO_FINDING_EXPLANATION } from "../../types/assetWorkspace";
import { InfoTooltip } from "../InfoTooltip";
import { DetailPanelFrame } from "../shared/DetailWorkspace";
import { clubbedAssetLabel, clubbedMemberText } from "../../lib/assetLabels";
import {
  displayedExecutions,
  freeAssetListedReason,
  NO_QUERY_TEXT_AVAILABLE,
  zeroFindingListedReason,
  zeroFindingQueryEvidence,
} from "../../lib/zeroFindingReason";
import type { AssetWorkspaceRowWithId } from "./AssetWorkspaceTable";

// Requested directly by the user: replaced the Sheet-based popup/overlay with the same
// `PageLayout.Details` split-panel pattern already used, live-proven, and explicitly
// requested by the user for the Recommendations tab (see
// RecommendationDetailPanel.tsx's own comment for the real confirmation this pattern
// portals correctly from deep inside a tab's component tree). Same structural shape as
// that component (a title Heading, a ControlBar, then a column of Field rows) — the
// content below is otherwise byte-for-byte the same as the removed
// AssetWorkspaceDetailSheet.tsx, no new fields/sections added, per the user's explicit
// "do not build anything out of that scope" instruction.
//
// Q19-L — no longer a `PageLayout.Details` panel: a plain container (DetailPanelFrame)
// that fills the page's own details pane (shared/DetailWorkspace.css), so it starts
// below the main tab strip instead of at the top of the page. Fixed header with the
// close × button; the fields below scroll. Content unchanged.
export const ACTUAL_ASSET_COST_EXPLANATION =
  "The REAL dollar cost this specific asset generated, measured directly from real " +
  "billing events — independent of whether any governance check flagged it. Use this " +
  "to judge real spend.";
export const RECOMMENDATION_ASSOCIATED_COST_EXPLANATION =
  "The billed cost of the queries the findings flag on this asset, each query counted once " +
  "even when several checks flag it. It comes from the billing events and is part of " +
  "Actual Asset Cost, never more. Use it to gauge how much of the asset's billed cost is flagged.";

function Field({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <Flex flexDirection="column" gap={2}>
      <Strong>{label}</Strong>
      <div>{value}</div>
    </Flex>
  );
}

const STATUS_LABELS: Record<string, string> = {
  resolved: "Resolved",
  probable_variable_match: "Probable (dashboard variable)",
  no_matching_tile: "No matching tile",
  inaccessible: "Inaccessible",
  not_applicable: "Not applicable (not a dashboard/notebook)",
};

// Phase 24, Part A: tile resolution (api/lib/realQueryText.ts) is DASHBOARD-scoped
// only — see AssetWorkspaceDetailSheet.tsx's own removed comment for the full real
// regression story this narrowing fixed.
export function isTileResolutionApplicable(assetType: string): boolean {
  return assetType === "Dashboard";
}

// Phase 27e, Part A/B: the 3 real asset types api/lib/documentCostCensus.ts or
// api/lib/integrationCostCensus.ts independently measure — see the identical
// hasCensusCoverage comment on AssetWorkspaceTable.tsx for the real, live-confirmed
// reason Affected Users/Executions must show a loading state (not a real-but-partial
// number) for these types specifically while the full census hasn't arrived yet. Davis
// Anomaly Detector and Workflow have no census, so their fast-path counts are final.
// Q20-B: every asset type has census coverage now — Davis anomaly detectors and
// Workflows are priced by the context cost census (api/lib/contextCostCensus.ts).
function hasCensusCoverage(assetType: string): boolean {
  return (
    assetType === "Dashboard" ||
    assetType === "Notebook" ||
    assetType === "Query API / Integration" ||
    assetType === "Davis Anomaly Detector" ||
    assetType === "Workflow"
  );
}

export interface AssetWorkspaceDetailPanelProps {
  /** The selected row. History: while this was a `PageLayout.Details` panel it had to
   * stay always-rendered with a nullable `row` and Strato's `collapsed` prop, because
   * the first appearance of `PageLayout.Details` made Strato's `DetailsLayout` swap the
   * page's `<main>` element for a new DOM node (confirmed live via Playwright),
   * resetting the page scroll to the top on every row click. Q19-L — the panel now lives
   * in shared/DetailWorkspace's pane, which portals nothing and never replaces the
   * page's content column, so callers render it only while a row is selected. */
  row: AssetWorkspaceRowWithId;
  /** Phase 27d, Part B2: true while the real cost census hasn't loaded yet — this row's
   * own cost fields are shown as a distinct "Loading…" state rather than the pre-census
   * `hasActualCost: false` default, which already has its own real meaning ("not
   * measurable for this asset type"). */
  costLoading?: boolean;
  /** Fired by the panel's own close (×) button; the caller clears its selection, which
   * also clears the table's active row. */
  onClose: () => void;
  /** Set when the row is a free asset (Free Assets tab): its execution count as listed
   * there, used for the Executions field and the "why listed" sentence. */
  freeAsset?: { executions: number };
  /** Document label (Configure → Free assets only): "<name> Dashboard" or "Private
   * Dashboard 80e5cbcb…" in place of the id, with its hover title (full label and id).
   * Absent (classic tabs, or no answer): unchanged. */
  documentDisplay?: { label: string; title: string };
}

const COST_LOADING_TEXT = "Loading…";

export function AssetWorkspaceDetailPanel({
  row,
  costLoading,
  onClose,
  freeAsset,
  documentDisplay,
}: AssetWorkspaceDetailPanelProps) {
  const deepLink = !row.isNotAttributable ? buildDocumentDeepLink(row.appType, row.documentId) : null;
  const showTileResolution = isTileResolutionApplicable(row.assetType);
  const valuesPending = Boolean(costLoading && hasCensusCoverage(row.assetType));
  // Q21 — a zero-recommendation row has no contributing findings, so the tile-resolution
  // and flagged-pattern fields below (which describe findings) are replaced by why it is
  // listed and its own query text.
  const isZeroFinding = row.recommendationCount === 0;
  const zeroFindingTexts = isZeroFinding ? zeroFindingQueryEvidence(row) : [];
  const zeroFindingEvidenceField = (
    <Field
      label="Query evidence"
      value={
        zeroFindingTexts.length > 0 ? (
          <Flex flexDirection="column" gap={8}>
            {zeroFindingTexts.map(({ label, text }) => (
              <Flex key={label} flexDirection="column" gap={2}>
                <Strong>{label}</Strong>
                <QueryBlock text={text} />
              </Flex>
            ))}
          </Flex>
        ) : (
          NO_QUERY_TEXT_AVAILABLE
        )
      }
    />
  );

  return (
    <DetailPanelFrame title="Asset Details" onClose={onClose} bodyKey={row.id}>
      <Flex flexDirection="column" gap={16}>

        <Field
          label="Asset"
          value={
            row.isNotAttributable ? (
              <Flex flexDirection="column" gap={2}>
                <span>
                  {clubbedAssetLabel(row.sourceContext) ??
                    (row.assetType === "Query API / Integration"
                      ? `${row.assetType}: ${row.sourceContext}`
                      : `${row.assetType} (aggregate — not a single document)`)}
                </span>
                {row.sourceContextExplanation && <div>{row.sourceContextExplanation}</div>}
              </Flex>
            ) : (
              <Flex flexDirection="column" gap={2}>
                <span title={documentDisplay?.title}>
                  {documentDisplay?.label ?? row.documentId} ({row.appType || "unknown type"})
                </span>
                {deepLink && (
                  <a href={deepLink} target="_blank" rel="noopener noreferrer">
                    Open in {row.appType || "Dynatrace"} ↗
                  </a>
                )}
              </Flex>
            )
          }
        />

        <Field
          label="Recommendations by finding type"
          value={
            <Flex flexDirection="column" gap={2}>
              {row.recommendationCount === 0 ? (
                <>
                  <div>
                    <Strong>{row.zeroFindingStatusMessage || "No current governance finding."}</Strong>
                  </div>
                  {row.hasActualCost && (
                    <div>
                      {ZERO_FINDING_EXPLANATION} See the Recommendations tab's own
                      finding-type definitions for what each one currently checks.
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div>Duplicate Query Detection: {row.byType.trueDuplicate}</div>
                  <div>High-Refresh Dashboard: {row.byType.highRefresh}</div>
                  <div>Missing Best Practices: {row.byType.missingBestPractices}</div>
                  <div>DQL-to-Metric Candidate: {row.byType.logToMetric}</div>
                  <div>High-volume Query Owner: {row.byType.zombieQuery}</div>
                  <div>
                    <Strong>Total: {row.recommendationCount}</Strong>
                  </div>
                </>
              )}
            </Flex>
          }
        />

        <Field
          label="Affected Users"
          value={valuesPending ? COST_LOADING_TEXT : row.affectedUsers.map(maskEmail).join(", ") || "—"}
        />
        <Field
          label="Executions"
          value={
            valuesPending
              ? COST_LOADING_TEXT
              : (freeAsset ? freeAsset.executions : displayedExecutions(row)).toLocaleString("en-US")
          }
        />
        {costLoading ? (
          <Field label="Billed GiB (actual)" value={COST_LOADING_TEXT} />
        ) : (
          row.hasActualCost && <Field label="Billed GiB (actual)" value={formatGiB(row.actualBilledGiB)} />
        )}
        <Field
          label={
            <>
              Actual Asset Cost
              <InfoTooltip text={ACTUAL_ASSET_COST_EXPLANATION} />
            </>
          }
          value={
            costLoading
              ? COST_LOADING_TEXT
              : row.hasActualCost
                ? (
                    <>
                      {formatUsd(row.actualAssetCostUsd)}
                      {row.costIncomplete && (
                        <div>
                          <Strong>Incomplete</Strong> — some real billing queries for this asset failed even after
                          retry; this figure is a genuine undercount, not the complete real cost.
                        </div>
                      )}
                    </>
                  )
                : "— (no billed query cost measured for this asset in the selected window)"
          }
        />
        <Field
          label={
            <>
              Recommendation-Associated Cost
              <InfoTooltip text={RECOMMENDATION_ASSOCIATED_COST_EXPLANATION} />
            </>
          }
          value={formatUsd(row.recommendationAssociatedCostUsd)}
        />

        {freeAsset ? (
          <Field label="Why this asset is listed" value={freeAssetListedReason(freeAsset.executions)} />
        ) : (
          isZeroFinding && <Field label="Why this asset is listed" value={zeroFindingListedReason(row)} />
        )}

        {isZeroFinding && showTileResolution ? (
          zeroFindingEvidenceField
        ) : showTileResolution ? (
          <>
            <Field
              label="Tile resolution outcomes across contributing findings"
              value={
                <Flex flexDirection="column" gap={2}>
                  {Object.entries(row.resolutionStatusMix)
                    .filter(([, count]) => count > 0)
                    .map(([status, count]) => (
                      <div key={status}>
                        {STATUS_LABELS[status] ?? status}: {count}
                      </div>
                    ))}
                </Flex>
              }
            />

            {row.resolvedCandidates.length > 0 && (
              <RealQueryDqlField candidates={row.resolvedCandidates} status="resolved" maskedQueryText={null} />
            )}
            {row.probableCandidates.length > 0 && (
              <RealQueryDqlField
                candidates={row.probableCandidates}
                status="probable_variable_match"
                maskedQueryText={null}
              />
            )}
            {row.resolvedCandidates.length === 0 && row.probableCandidates.length === 0 && (
              <Field
                label="Tile-level DQL"
                value="No confirmed or probable real tile could be recovered for this asset's contributing findings — see the resolution outcomes above for why."
              />
            )}
          </>
        ) : (
          <>
            {/* Requested directly by the user: for Davis Anomaly Detector and Workflow
                specifically, their own asset-type context reads more usefully than a
                raw DQL dump, so it's shown first — above the flagged query patterns
                below, not after them. */}
            {row.assetType === "Davis Anomaly Detector" && (
              <Field
                label="Detector-level optimisation"
                value={
                  <Flex flexDirection="column" gap={8}>
                    {clubbedMemberText(row) && <div>{clubbedMemberText(row)}</div>}
                    <div>
                      These findings come from Davis Anomaly Detector query activity.
                      Detector configuration and optimisation is handled by the
                      dedicated Anomaly Detector Optimiser app.
                    </div>
                    <a href={buildAnomalyOptimiserAppLink()} target="_blank" rel="noopener noreferrer">
                      Open Anomaly Detector Optimiser ↗
                    </a>
                  </Flex>
                }
              />
            )}

            {row.assetType === "Workflow" && (
              <Field
                label="Workflow context"
                value={
                  <Flex flexDirection="column" gap={4}>
                    <div>{clubbedMemberText(row) ?? "The number of workflows behind this asset could not be loaded."}</div>
                    <div>
                      A general-purpose Workflows app URL could not be built without
                      guessing a tenant-specific path this app has not independently
                      confirmed — omitted rather than assumed.
                    </div>
                  </Flex>
                }
              />
            )}

            {isZeroFinding && zeroFindingEvidenceField}

            {!isZeroFinding && (() => {
              // Quadrant Build Plan Q13: was a heuristic ("10+" whenever the displayed
              // list happened to hit the display cap) — now reads the real,
              // server-computed queryEvidencePatternsTruncated/effortPatternCount
              // fields (Q12) instead of guessing from the capped list's own length.
              const patternsLabel = row.queryEvidencePatternsTruncated
                ? `Flagged query patterns (showing 10 of ${row.effortPatternCount}, cost-sorted)`
                : `Flagged query patterns (${row.queryEvidencePatterns.length}, cost-sorted)`;
              const patternsContent =
                row.queryEvidencePatterns.length > 0 ? (
                  <Flex flexDirection="column" gap={12}>
                    {row.queryEvidencePatterns.length === 1 && row.queryEvidencePatterns[0].variantCount > 1 && (
                      <div>
                        <Strong>
                          This asset's findings consolidate into one real query pattern —{" "}
                          {row.queryEvidencePatterns[0].variantCount} findings are timeframe/filter variants of the
                          same underlying query, together accounting for {formatUsd(row.queryEvidencePatterns[0].combinedCostUsd)} and{" "}
                          {row.queryEvidencePatterns[0].combinedExecCount.toLocaleString("en-US")} executions.
                        </Strong>
                      </div>
                    )}
                    {row.queryEvidencePatterns.map((pattern, index) => (
                      <Flex key={index} flexDirection="column" gap={2}>
                        <div>
                          <Strong>{pattern.findingTypes.join(", ")}</Strong> — {pattern.variantCount}{" "}
                          {pattern.variantCount === 1 ? "finding" : "variants"},{" "}
                          {pattern.combinedExecCount.toLocaleString("en-US")} executions, {formatUsd(pattern.combinedCostUsd)}
                          {pattern.flaggedChecks.length > 0 && <> — {pattern.flaggedChecks.join("; ")}</>}
                        </div>
                        {pattern.timeframeVariants.length > 0 && (
                          <div>Timeframe variants observed: {pattern.timeframeVariants.join(", ")}</div>
                        )}
                        {pattern.costExemptReason && <div>{pattern.costExemptReason}</div>}
                        <QueryBlock text={pattern.patternText} />
                      </Flex>
                    ))}
                  </Flex>
                ) : (
                  "No query text is available from this asset's contributing findings."
                );

              // Requested directly by the user: for Davis Anomaly Detector and Workflow,
              // the DQL list sits behind an expandable drill-down rather than always
              // rendered open — Notebook/Query API/Integration rows (which have no
              // asset-type-specific context block above) keep the list shown directly,
              // unchanged from before.
              if (row.assetType === "Davis Anomaly Detector" || row.assetType === "Workflow") {
                return (
                  <Accordion>
                    <Accordion.Section id="flagged-query-patterns">
                      <Accordion.SectionLabel>{patternsLabel}</Accordion.SectionLabel>
                      <Accordion.SectionContent>{patternsContent}</Accordion.SectionContent>
                    </Accordion.Section>
                  </Accordion>
                );
              }
              return <Field label={patternsLabel} value={patternsContent} />;
            })()}
          </>
        )}
      </Flex>
    </DetailPanelFrame>
  );
}
