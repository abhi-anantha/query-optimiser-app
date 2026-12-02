import React, { useMemo } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { ExternalLink, Heading, Link, Paragraph, Text, TextEllipsis } from "@dynatrace/strato-components/typography";
import { ProgressBar } from "@dynatrace/strato-components/content";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { formatUsd } from "../../lib/format";
import { useTabTitle } from "../../lib/newViewTabs";
import { buildDocumentDeepLink } from "../../lib/deepLink";
import { useDocumentAccess } from "../../lib/documentAccess";
import { assetDisplayLabel, assetDisplayTitle, documentIdsOf } from "../../lib/privateAssetLabel";
import { appLabel, billedApps, DOCUMENT_APP_TYPES } from "../../lib/overviewModel";
import type { BilledServiceAppBreakdownRow } from "../../types/attribution";
import type { AssetWorkspaceRow } from "../../types/assetWorkspace";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };
const TOP_N = 10;
const TOP_DOCS = 3;
// Below half a cent the two sums are the same figure to the cent.
const CENT_TOLERANCE = 0.005;

export interface OverviewTopAppsPanelProps {
  rows: BilledServiceAppBreakdownRow[];
  loading: boolean;
  /** The Query KPI total (overviewIngestQueryByDataType), for the "totals the Query card" line. */
  queryTotalUsd: number;
  /** Asset census rows (assetWorkspaceSummary), for the Dashboards / Notebooks documents. */
  assetRows: AssetWorkspaceRow[];
  assetsLoading: boolean;
  /** R7: called with the row's Attribution label, so Queries can pre-filter to that app. */
  onOpenQueries: (attribution: string) => void;
}

/** R5 Top apps (U17, F17): Attribution's "Actual billed cost by service and app"
 * (attributionBilledServiceAppBreakdown), which sums to the Query card. Dashboards and
 * Notebooks show their costliest documents from the asset census; assets and apps with no
 * billed cost are left out (U21). */
export function OverviewTopAppsPanel({
  rows,
  loading,
  queryTotalUsd,
  assetRows,
  assetsLoading,
  onOpenQueries,
}: OverviewTopAppsPanelProps) {
  // Tab titles for the link labels.
  const queriesTitle = useTabTitle("queries");
  const prioritiseTitle = useTabTitle("prioritise");
  const apps = useMemo(() => billedApps(rows), [rows]);
  const top = apps.slice(0, TOP_N);
  const rest = apps.slice(TOP_N);
  const total = apps.reduce((s, r) => s + r.estimatedBilledCostUsd, 0);
  const restTotal = rest.reduce((s, r) => s + r.estimatedBilledCostUsd, 0);
  const max = top[0]?.estimatedBilledCostUsd ?? 0;
  const matchesQuery = Math.abs(total - queryTotalUsd) < CENT_TOLERANCE;

  const docsByType = useMemo(() => {
    const out = new Map<string, AssetWorkspaceRow[]>();
    for (const type of Object.values(DOCUMENT_APP_TYPES)) {
      out.set(
        type,
        assetRows
          .filter((a) => a.assetType === type && a.documentId && a.actualAssetCostUsd > 0)
          .sort((a, b) => b.actualAssetCostUsd - a.actualAssetCostUsd)
          .slice(0, TOP_DOCS)
      );
    }
    return out;
  }, [assetRows]);

  // Private label: access to the listed documents, asked once the census has loaded.
  const documentIds = useMemo(() => documentIdsOf([...docsByType.values()].flat()), [docsByType]);
  const documentLabels = useDocumentAccess(documentIds, !assetsLoading);

  return (
    <Flex flexDirection="column" gap={12} className="new-overview__panel-body">
      <Flex flexDirection="column" gap={4}>
        <Heading level={4}>Top apps</Heading>
        <Text textStyle="small" style={SUBDUED}>
          {loading
            ? "Query cost by service and app, top 10."
            : matchesQuery
              ? `Query cost by service and app, top 10. Totals the Query card exactly (${formatUsd(total)}). Dashboards and Notebooks open to their costliest documents`
              : `Query cost by service and app, top 10. Total ${formatUsd(total)}; the Query card shows ${formatUsd(queryTotalUsd)}. Dashboards and Notebooks open to their costliest documents`}
        </Text>
      </Flex>
      {loading ? (
        <Paragraph>Loading…</Paragraph>
      ) : top.length === 0 ? (
        <Paragraph>No billed query cost in the selected timeframe.</Paragraph>
      ) : (
        <Flex flexDirection="column" gap={2} className="new-overview__fill">
          {top.map((app) => {
            const docType = DOCUMENT_APP_TYPES[app.attribution];
            const docs = docType ? docsByType.get(docType) ?? [] : [];
            const name = appLabel(app.attribution);
            return (
              <React.Fragment key={app.attribution}>
                <div className="new-overview__app-row">
                  <TextEllipsis>{name}</TextEllipsis>
                  <ProgressBar
                    value={max > 0 ? (app.estimatedBilledCostUsd / max) * 100 : 0}
                    max={100}
                    aria-label={`${name} cost relative to the costliest app`}
                    aria-valuetext={formatUsd(app.estimatedBilledCostUsd)}
                  />
                  <Text className="new-overview__num">{formatUsd(app.estimatedBilledCostUsd)}</Text>
                  <Text textStyle="small" className="new-overview__num">
                    <Link
                      href="#"
                      onClick={(e: React.MouseEvent) => {
                        e.preventDefault();
                        onOpenQueries(app.attribution);
                      }}
                    >
                      {queriesTitle} →
                    </Link>
                  </Text>
                </div>
                {docType && (
                  <div className="new-overview__docs">
                    <Text textStyle="small">
                      {`Top ${docType === "Dashboard" ? "dashboards" : "notebooks"}: `}
                      {assetsLoading
                        ? "loading…"
                        : docs.length === 0
                          ? "none with measured cost"
                          : docs.map((doc, idx) => {
                              const href = buildDocumentDeepLink(doc.appType, doc.documentId);
                              // Private: "Private Dashboard 80e5cbcb…" (the one Private form), else "…<last 8>".
                              const shortId = assetDisplayLabel(doc, `…${doc.documentId.slice(-8)}`, documentLabels);
                              const idText = <span title={assetDisplayTitle(doc, documentLabels)}>{shortId}</span>;
                              return (
                                <React.Fragment key={doc.documentId}>
                                  {idx > 0 && " · "}
                                  {href ? (
                                    <ExternalLink href={href}>{idText}</ExternalLink>
                                  ) : (
                                    idText
                                  )}{" "}
                                  {formatUsd(doc.actualAssetCostUsd)}
                                </React.Fragment>
                              );
                            })}
                    </Text>
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </Flex>
      )}
      <Text textStyle="small" style={SUBDUED} className="new-overview__panel-footer">
        {`${rest.length} more ${rest.length === 1 ? "app" : "apps"} · ${formatUsd(restTotal)} · individual dashboards, notebooks and other assets are ranked in ${prioritiseTitle} and ${queriesTitle}`}
      </Text>
    </Flex>
  );
}
