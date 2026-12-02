import React from "react";
import { Sheet } from "@dynatrace/strato-components/overlays";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { Chip } from "@dynatrace/strato-components/content";
import { XmarkIcon } from "@dynatrace/strato-icons";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { formatGiB, formatTimestamp, formatUsd, maskEmail, pluralize } from "../../lib/format";
import { canonicalizeDocumentId } from "../../lib/documentId";
import { buildAnomalyOptimiserAppLink } from "../../lib/deepLink";
import type { RecommendationMatch } from "../../lib/queryMatch";
import type { EnrichedInventoryRowWithId } from "./InventoryTable";
import { RealQueryDqlField } from "../shared/RealQueryDqlField";

export interface InventoryDetailSheetProps {
  row: EnrichedInventoryRowWithId | null;
  onDismiss: () => void;
  /** Best-available deep link for the row's document, when one can be constructed. */
  documentDeepLink?: (row: EnrichedInventoryRowWithId) => string | null;
  /** Phase 9, Step 10: real findings, across all 6 Recommendations/Governance finding
   * types, that match this specific row's query text (RwiqOpportunity excluded — not
   * query-scoped, see lib/queryMatch.ts). */
  recommendations: RecommendationMatch[];
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  // Real bug caught (not introduced by this phase, but in a file already being
  // touched — fixed here): `value` can be block-level content (the Document ID
  // field's own Flex/div, the Full DQL field's <pre>), which is invalid HTML nested
  // inside <Paragraph>'s <p> tag (confirmed via a real
  // "validateDOMNesting(...): <div>/<pre> cannot appear as a descendant of <p>"
  // React warning). A plain <div> has no such content-model restriction.
  return (
    <Flex flexDirection="column" gap={2}>
      <Strong>{label}</Strong>
      <div>{value}</div>
    </Flex>
  );
}

// Per UI Design Standards.md §2.2's real, working split-panel Sheet pattern — but NOT a
// copy-paste of it (per this phase's own instruction): the Anomaly Detector sibling
// matches by `objectId` against its own detector-centric findings; this app's 6 finding
// types have a genuinely different real shape (see lib/queryMatch.ts's own real
// investigation), so the matching logic here is new, not ported.
// Requested directly by the user: two renames.
// - LogToMetricCandidate: the underlying check matches `table == "logs" or table ==
//   "spans"` (confirmed via api/recommendationsLogToMetricCandidate.function.ts), not
//   logs only — "Log-to-Metric" implied a narrower scope than what's actually detected.
// - ZombieQuery: renamed from "Single-Owner Automation". That name implied this check
//   VERIFIES no other user depends on the query; it doesn't — user.email is simply part
//   of the group key (api/recommendationsZombieQuery.function.ts has no ownership/
//   uniqueness check), so every row trivially has one owner by construction. On this
//   tenant the real top-volume rows happen to all be Davis Anomaly Detector automation
//   (real data, not a hidden Detector-specific filter in the query — confirmed by
//   reading it) — the new name describes what's actually computed (top automation
//   query volume, grouped by owner) without implying a dependency check that isn't
//   there.
const RECOMMENDATION_LABELS: Record<RecommendationMatch["kind"], string> = {
  TrueDuplicate: "Duplicate Query Pattern",
  MissingBestPractices: "Missing Best Practices",
  HighRefreshDashboard: "High-Refresh Dashboard",
  LogToMetricCandidate: "DQL-to-Metric Candidate",
  ZombieQuery: "High-volume Query Owner",
};

function RecommendationCard({ match }: { match: RecommendationMatch }) {
  let detail: React.ReactNode;
  switch (match.kind) {
    case "TrueDuplicate":
      detail = (
        <>
          {match.row.findingType === "TRUE_DUPLICATE" ? "True Duplicate" : "Shared Asset OK"} —{" "}
          {match.row.userCount} {pluralize(match.row.userCount, "user")},{" "}
          {match.row.docIdCount} {pluralize(match.row.docIdCount, "document")},{" "}
          {formatUsd(match.row.estimatedCostUsd)}
        </>
      );
      break;
    case "MissingBestPractices":
      detail = (
        <>
          {match.row.flaggedChecks.join("; ") || `${match.row.sampleFlags} of 4 checks flagged`} —{" "}
          {formatGiB(match.row.totalScannedOnDemandGiB)} scanned
        </>
      );
      break;
    case "HighRefreshDashboard":
      detail = (
        <>
          {match.row.totalExecutions} executions across {match.row.windowsFlagged} flagged{" "}
          {pluralize(match.row.windowsFlagged, "window")}, {match.row.userCount}{" "}
          {pluralize(match.row.userCount, "user")}
        </>
      );
      break;
    case "LogToMetricCandidate":
      detail = (
        <>
          {match.row.execCount} executions — {formatGiB(match.row.totalScannedOnDemandGiB)} scanned
        </>
      );
      break;
    case "ZombieQuery":
      detail = (
        <>
          {match.row.execCount} executions, single-owner ({maskEmail(match.row.userEmail)}) —{" "}
          {formatUsd(match.row.estimatedCostUsd)}
          {match.row.applicationContext.toLowerCase().includes("detector") && (
            <>
              {" — "}
              <a href={buildAnomalyOptimiserAppLink()} target="_blank" rel="noopener noreferrer">
                Open Anomaly Detector Optimiser ↗
              </a>
            </>
          )}
        </>
      );
      break;
  }

  return (
    <Flex
      flexDirection="column"
      gap={4}
      style={{
        padding: 8,
        borderRadius: 6,
        backgroundColor: Colors.Background.Container.Neutral.Default,
      }}
    >
      <Chip size="condensed" variant="accent">
        {RECOMMENDATION_LABELS[match.kind]}
      </Chip>
      <Paragraph>{detail}</Paragraph>
    </Flex>
  );
}

export function InventoryDetailSheet({
  row,
  onDismiss,
  documentDeepLink,
  recommendations,
}: InventoryDetailSheetProps) {
  const deepLink = row ? documentDeepLink?.(row) : null;

  return (
    <Sheet
      title="Query Details"
      show={row != null}
      onDismiss={onDismiss}
      style={{ width: "56rem", maxWidth: "95vw" }}
      actions={
        <Button
          aria-label="Close"
          onClick={(event: React.MouseEvent) => {
            // Defensive: make sure this click can't leak through to whatever is
            // underneath once the sheet starts closing (the sheet has been confirmed
            // to render full-width, directly overlapping the table below it).
            event.stopPropagation();
            onDismiss();
          }}
        >
          <XmarkIcon />
        </Button>
      }
    >
      {row && (
        <Flex gap={20} padding={16} flexWrap="wrap" alignItems="flex-start">
          <Flex flexDirection="column" gap={16} style={{ flex: "1 1 280px", minWidth: 260 }}>
            <Heading level={5}>Query Details</Heading>
            <Field label="Timestamp" value={formatTimestamp(row.timestamp)} />
            <Field label="Table" value={row.dataTable} />
            <Field label="User" value={maskEmail(row.userEmail)} />
            <Field label="App Context" value={row.applicationContext || "—"} />
            <Field
              label="Document ID"
              value={
                row.documentId ? (
                  <Flex flexDirection="column" gap={2}>
                    {/* Phase 23: shows the canonical (suffix-stripped) id — the raw
                        value can carry a URL query-string artifact that is never part
                        of the document's own real identity (see lib/documentId.ts). */}
                    <span>{canonicalizeDocumentId(row.documentId)}</span>
                    {deepLink && (
                      <a href={deepLink} target="_blank" rel="noopener noreferrer">
                        {row.appType === "notebook" ? "Open Notebook" : "Open Dashboard"}
                      </a>
                    )}
                  </Flex>
                ) : (
                  "—"
                )
              }
            />
            <Field label="Scanned (on-demand)" value={formatGiB(row.scannedGiB)} />
            <Field label="Scanned (included tier)" value={formatGiB(row.scannedIncludedGiB)} />
            <Field label="Billed" value={formatGiB(row.billedGiB)} />
            <Field label="Est. Cost" value={formatUsd(row.billedUsd)} />
            {/* Phase 16: same shared realQueryText mechanism/component now applied
                here too (see api/lib/realQueryText.ts and
                ../shared/RealQueryDqlField.tsx) — reused unmodified from the
                Recommendations tab rather than a 5th hand-built copy. */}
            <RealQueryDqlField
              candidates={row.realQueryCandidates}
              status={row.realQueryStatus}
              maskedQueryText={row.queryText}
            />
          </Flex>

          <Flex
            flexDirection="column"
            gap={12}
            style={{
              flex: "1 1 300px",
              minWidth: 280,
              borderLeft: `1px solid ${Colors.Border.Neutral.Default}`,
              paddingLeft: 20,
            }}
          >
            <Heading level={5}>Recommendations affecting this query</Heading>
            {recommendations.length === 0 ? (
              // Phase 9b, Step A2: an earlier, shorter message ("No recommendations for
              // this query.") could be misread as "checked all 6 finding types, found
              // nothing" — RWIQ Opportunity is permanently excluded from this matcher
              // (it is bucket/tenant-level, never query-specific — see the
              // architecture doc's Changelog and lib/queryMatch.ts's own real
              // investigation), so only 5 of the 6 real finding types are ever actually
              // checked here. Real copy states that explicitly, rather than implying
              // full 6-type coverage.
              <Paragraph>
                No matches found across {RECOMMENDATION_LABELS.TrueDuplicate},{" "}
                {RECOMMENDATION_LABELS.ZombieQuery}, {RECOMMENDATION_LABELS.HighRefreshDashboard},{" "}
                {RECOMMENDATION_LABELS.MissingBestPractices}, and{" "}
                {RECOMMENDATION_LABELS.LogToMetricCandidate}. (The Retain with Included
                Queries (RWIQ) Opportunity check is bucket-level and does not apply to
                individual queries.)
              </Paragraph>
            ) : (
              <Flex flexDirection="column" gap={8}>
                {recommendations.map((match, index) => (
                  <RecommendationCard key={`${match.kind}-${index}`} match={match} />
                ))}
              </Flex>
            )}
          </Flex>
        </Flex>
      )}
    </Sheet>
  );
}
