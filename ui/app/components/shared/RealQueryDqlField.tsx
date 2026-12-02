import React from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Strong } from "@dynatrace/strato-components/typography";
import Colors from "@dynatrace/strato-design-tokens/colors";
import type { RealQueryCandidate, RealQueryResolutionStatus } from "../../types/recommendations";
import { TYPE } from "../../lib/typography";

// Phase 16: extracted from RecommendationDetailPanel.tsx (where this rendering logic
// was first built and live-validated across True Duplicate/High-Refresh Dashboard in
// Phases 12-15) so it can be reused, unmodified, by the 4 newly-wired finding types
// (Missing Best Practices, Log-to-Metric Candidate, High-Volume Automation Owner) AND
// Query Inventory's own InventoryDetailSheet.tsx — a genuinely different detail-panel
// component (Sheet, not PageLayout.Details; that split was a deliberate, earlier user-
// approved decision and is NOT being undone here). Reusing this one component instead
// of hand-building 4 more slightly-different copies is exactly what was asked for.

export function QueryBlock({ text }: { text: string }) {
  return (
    <pre
      style={{
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        ...TYPE.codeSmall,
        backgroundColor: Colors.Background.Container.Neutral.Default,
        padding: 8,
        borderRadius: 4,
      }}
    >
      {text}
    </pre>
  );
}

export interface RealQueryDqlFieldProps {
  candidates: RealQueryCandidate[] | undefined;
  status: RealQueryResolutionStatus | undefined;
  /** The platform-masked fallback text, shown only when candidates is empty. */
  maskedQueryText: string | null | undefined;
}

/** Renders the one correct "Full DQL" field for the real, live-confirmed 4-state
 * resolution model (see api/lib/realQueryText.ts): a single label+value pair chosen by
 * `status`, never more than one rendered at once. Returns null if there is nothing to
 * show (no candidates and no masked fallback text). */
export function RealQueryDqlField({ candidates, status, maskedQueryText }: RealQueryDqlFieldProps) {
  const list = candidates ?? [];

  if (status === "resolved" && list.length === 1) {
    return (
      <Flex flexDirection="column" gap={2}>
        <Strong>{`Full DQL (Tile #${list[0].tileNumber})`}</Strong>
        <QueryBlock text={list[0].queryText} />
      </Flex>
    );
  }

  if (status === "resolved" && list.length >= 2) {
    return (
      <Flex flexDirection="column" gap={2}>
        <Strong>Full DQL — multiple possible tiles</Strong>
        <Flex flexDirection="column" gap={12}>
          <div>
            This execution matches one of the following tiles — the exact tile cannot be
            determined from the available data: {list.map((c) => `Tile #${c.tileNumber}`).join(", ")}.
          </div>
          {list.map((c) => (
            <Flex key={c.tileNumber} flexDirection="column" gap={4}>
              <Strong>Tile #{c.tileNumber}</Strong>
              <QueryBlock text={c.queryText} />
            </Flex>
          ))}
        </Flex>
      </Flex>
    );
  }

  if (status === "probable_variable_match" && list.length > 0) {
    return (
      <Flex flexDirection="column" gap={2}>
        <Strong>Full DQL — probable match (uses a dashboard variable)</Strong>
        <Flex flexDirection="column" gap={12}>
          <div>
            {list.length === 1 ? (
              <>
                This query closely matches <Strong>Tile #{list[0].tileNumber}</Strong>, which uses
                dashboard variable{(list[0].variables?.length ?? 0) > 1 ? "s" : ""}{" "}
                {list[0].variables?.join(", ")} — the exact literal value used at execution time isn&apos;t
                available, but this is very likely the source tile.
              </>
            ) : (
              <>
                This query closely matches more than one tile once dashboard variables are accounted for
                — the exact literal value(s) used at execution time aren&apos;t available, so which one is
                the real source can&apos;t be fully confirmed: {list.map((c) => `Tile #${c.tileNumber}`).join(", ")}.
              </>
            )}
          </div>
          {list.map((c) => (
            <Flex key={c.tileNumber} flexDirection="column" gap={4}>
              <Strong>
                Tile #{c.tileNumber} (variable{(c.variables?.length ?? 0) > 1 ? "s" : ""}: {c.variables?.join(", ")})
              </Strong>
              <QueryBlock text={c.queryText} />
            </Flex>
          ))}
        </Flex>
      </Flex>
    );
  }

  // Phase 19 correctness fix: `not_applicable` means there was never a document to
  // even attempt fetching (a Davis Anomaly Detector, Workflow, or Query API/
  // Integration execution) - a fundamentally different, honest state from
  // `inaccessible` (a real document id that failed to fetch). Never reuses that
  // wording. The masked query text is still real, valid information worth showing -
  // this only replaces the TILE-resolution framing, not the DQL itself.
  if (status === "not_applicable") {
    return maskedQueryText ? (
      <Flex flexDirection="column" gap={2}>
        <Strong>Full DQL (values masked)</Strong>
        <div>Tile resolution does not apply: this asset is not a dashboard or notebook.</div>
        <QueryBlock text={maskedQueryText} />
      </Flex>
    ) : (
      <div>Tile resolution does not apply: this asset is not a dashboard or notebook.</div>
    );
  }

  if (list.length === 0 && maskedQueryText) {
    return (
      <Flex flexDirection="column" gap={2}>
        <Strong>
          {status === "inaccessible"
            ? "Full DQL (values masked — unable to access source document)"
            : "Full DQL (values masked — no matching tile pattern found in this document)"}
        </Strong>
        <QueryBlock text={maskedQueryText} />
      </Flex>
    );
  }

  return null;
}
