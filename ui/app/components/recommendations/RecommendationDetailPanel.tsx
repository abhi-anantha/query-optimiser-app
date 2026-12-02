import React from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Strong } from "@dynatrace/strato-components/typography";
import { buildDocumentDeepLink } from "../../lib/deepLink";
import { canonicalizeDocumentId } from "../../lib/documentId";
import type { RealQueryCandidate, RealQueryResolutionStatus } from "../../types/recommendations";
import { RealQueryDqlField } from "../shared/RealQueryDqlField";
import { DetailPanelFrame } from "../shared/DetailWorkspace";

// Strato's own current standard for a row-detail panel (per the user's explicit
// request, https://developer.dynatrace.com/design/components/layouts/PageLayout/):
// `PageLayout.Details`, not a `Sheet`. Confirmed live before building this for real —
// a throwaway test rendered `<PageLayout.Details>` from deep inside this same
// Recommendations tab component tree (several levels below App.tsx's own top-level
// `<PageLayout>`) and it portaled correctly into a real, working right-side split
// panel with a working built-in resize/maximize/close control bar, zero console
// errors. This establishes a second, different (newer, Strato-recommended) detail-
// panel pattern alongside the `Sheet`-based one already used on Query Inventory and
// Overview — deliberately scoped to this tab only, per the request; the other tabs'
// existing Sheet pattern was not touched.
//
// Q19-L — no longer a `PageLayout.Details` panel: that portals into the page-level
// slot, so the panel ran from the top of the page beside the app intro and main tab
// strip. Now a plain container (DetailPanelFrame) filling the Recommendations page's
// own details pane (shared/DetailWorkspace.css), starting below the tab strip. Fixed
// header with the close × button; the fields below scroll. Content unchanged.
export interface DetailField {
  label: string;
  value: React.ReactNode;
}

export interface DetailContent {
  title: string;
  fields: DetailField[];
  /** A real document id + the appType needed to resolve its real deep link — kept
   * separate from `fields` so this component can render a REAL <a href> here, not a
   * custom-JSX table cell. Real bug found while building this: an existing document-id
   * hyperlink already existed in LogToMetricCandidateTable.tsx as a custom `cell`
   * renderer, and it does NOT render — confirmed live by finding the raw document id
   * sitting inside a plain <div>, no <a> anywhere nearby, in the real page HTML. Matches
   * rule #46's own established finding (custom `cell` JSX in a DataTable column has a
   * real, repeated history of silently failing to render in this app's installed Strato
   * version); accessor-only table cells stay plain text, and the actual working link
   * lives here instead, in ordinary component composition (proven safe — this exact
   * pattern already renders correctly in InventoryDetailSheet.tsx). */
  documentId?: string | null;
  appType?: string | null;
  /** Multiple document ids (True Duplicate can span more than one) — rendered as a
   * list of individually-resolved links instead of a single documentId/appType pair. */
  documentIds?: { documentId: string; appType: string }[];
  /** The masked (platform-recorded) query text — shown only as a last-resort fallback,
   * when realQueryCandidates below is empty (nothing could be recovered from a real
   * document). See api/lib/realQueryText.ts for why query_string is masked at all. */
  maskedQueryText?: string | null;
  /** Requested directly by the user (Phase 12->13, reported and investigated live):
   * every real candidate tile whose masked query shape matches this finding, each with
   * its real tile number — not a single guessed answer. Undefined/empty means nothing
   * resolved (maskedQueryText is the honest fallback). Length 1 is the normal,
   * unambiguous case — show its tile number and query directly. Length 2+ is a genuine,
   * confirmed-live collision (two real tiles mask to the identical shape, and
   * dt.system.query_executions itself carries no tile/widget id to disambiguate with —
   * see the Phase 12 build-plan entry) — show every candidate with an honest note that
   * the exact tile can't be determined, rather than picking one with false confidence. */
  realQueryCandidates?: RealQueryCandidate[];
  /** Phase 14/15: WHY realQueryCandidates is empty (or, for "probable_variable_match",
   * why it isn't fully confirmed even though candidates are present) — "no_matching_tile"
   * (the source dashboard fetched fine and genuinely no tile matched — not even a
   * variable-based one), "probable_variable_match" (a real structural match exists once
   * a dashboard variable is treated as standing in for a masked position, but its actual
   * runtime value is unknown — realQueryCandidates carries the real, likely tile(s)), and
   * "inaccessible" (the document itself couldn't be fetched — deleted or permission-
   * denied) are real, live-confirmed, distinct outcomes and get distinct messages below.
   * Never reused interchangeably — flagging a probable source while also saying "no
   * matching tile" was a real, confusing contradiction the user called out directly. */
  realQueryStatus?: RealQueryResolutionStatus;
}

function Field({ label, value }: DetailField) {
  // Matches InventoryDetailSheet.tsx's own established Field pattern: a plain <div>
  // for the value slot, not <Paragraph>, since a value can be block-level content
  // (the <pre> DQL block below) — <Paragraph>'s own <p> tag cannot legally contain a
  // <div>/<pre> descendant (confirmed via a real React DOM-nesting warning elsewhere
  // in this app).
  return (
    <Flex flexDirection="column" gap={2}>
      <Strong>{label}</Strong>
      <div>{value}</div>
    </Flex>
  );
}

export interface RecommendationDetailPanelProps {
  content: DetailContent;
  /** Fired by the panel's own close (×) button; the caller clears its selection, which
   * also clears the source table's active row. */
  onClose: () => void;
  /** Changing this resets the panel body's scroll to the top (the selected row's
   * identity — `content` itself is rebuilt on every selection). */
  contentKey?: string;
}

// Phase 23: canonicalize before building a link or a display id — the raw value can
// carry a trailing URL query-string artifact that is never part of the document's own
// real identity (see lib/documentId.ts). Link text now
// matches Query Inventory's own "Open Notebook"/"Open Dashboard" wording instead of a
// generic "open in Dynatrace ↗", for consistency across the app.
function linkText(appType: string): string {
  return appType === "notebook" ? "Open Notebook" : "Open Dashboard";
}

export function RecommendationDetailPanel({ content, onClose, contentKey }: RecommendationDetailPanelProps) {
  const canonicalDocumentId = content.documentId ? canonicalizeDocumentId(content.documentId) : null;
  const singleDocLink =
    canonicalDocumentId && content.appType
      ? buildDocumentDeepLink(content.appType, canonicalDocumentId)
      : null;

  return (
    <DetailPanelFrame title={content.title} onClose={onClose} bodyKey={contentKey}>
      <Flex flexDirection="column" gap={16}>
        {content.fields.map((field) => (
          <Field key={field.label} label={field.label} value={field.value} />
        ))}

        {content.documentId && (
          <Field
            label="Document"
            value={
              singleDocLink ? (
                <a href={singleDocLink} target="_blank" rel="noopener noreferrer">
                  {canonicalDocumentId} — {linkText(content.appType ?? "")}
                </a>
              ) : (
                canonicalDocumentId
              )
            }
          />
        )}

        {content.documentIds && content.documentIds.length > 0 && (
          <Field
            label={content.documentIds.length > 1 ? `Documents (${content.documentIds.length})` : "Documents"}
            value={
              <Flex flexDirection="column" gap={4}>
                {content.documentIds.map(({ documentId, appType }) => {
                  const canonicalId = canonicalizeDocumentId(documentId);
                  const link = buildDocumentDeepLink(appType, canonicalId);
                  return (
                    <div key={documentId}>
                      {link ? (
                        <a href={link} target="_blank" rel="noopener noreferrer">
                          {canonicalId} — {linkText(appType)}
                        </a>
                      ) : (
                        canonicalId
                      )}
                    </div>
                  );
                })}
              </Flex>
            }
          />
        )}

        <RealQueryDqlField
          candidates={content.realQueryCandidates}
          status={content.realQueryStatus}
          maskedQueryText={content.maskedQueryText}
        />
      </Flex>
    </DetailPanelFrame>
  );
}
