import React from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { buildDocumentDeepLink } from "../../lib/deepLink";

// Q20-D2 (user decision D7) — a True Duplicate is credited to every document it runs in
// (api/assetWorkspaceSummary.function.ts), so an asset's duplicate pattern names all of
// them: raw ids with a link each (no name resolution — Phase 4a), this asset's own id
// marked. The pattern's executions/cost are the whole duplicate group's, shared by these
// documents, so the heading says so instead of implying they are this document's own.
export function DuplicateDocumentList({
  documentIds,
  currentDocumentId,
  appType,
}: {
  documentIds: string[];
  currentDocumentId: string;
  appType: string;
}) {
  if (documentIds.length < 2) return null;
  return (
    <Flex flexDirection="column" gap={2}>
      <div>
        Duplicated across {documentIds.length} documents (the executions and cost shown are this document's own):
      </div>
      {documentIds.map((documentId) => {
        const link = buildDocumentDeepLink(appType, documentId);
        const label = documentId === currentDocumentId ? `${documentId} (this document)` : documentId;
        return (
          <div key={documentId} style={{ overflowWrap: "anywhere" }}>
            {link ? (
              <a href={link} target="_blank" rel="noopener noreferrer">
                {label}
              </a>
            ) : (
              label
            )}
          </div>
        );
      })}
    </Flex>
  );
}
