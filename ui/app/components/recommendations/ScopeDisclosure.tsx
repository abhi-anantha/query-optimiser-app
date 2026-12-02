import React from "react";
import { MessageContainer } from "@dynatrace/strato-components/content";

export interface ScopeDisclosureProps {
  children: React.ReactNode;
}

// Mandatory honest scope-disclosure copy (Phase 7, Step 2) — used on the two
// table-scoped governance checks (Missing Best Practices, Log-to-Metric Candidate) so
// they never silently read as "no issues found" when the real meaning is "not
// evaluated here". `warning` variant chosen deliberately: visible and distinct from
// both a critical error banner and an unstyled caption, without implying the app
// itself is broken.
export function ScopeDisclosure({ children }: ScopeDisclosureProps) {
  return (
    <MessageContainer variant="warning">
      <MessageContainer.Title>Partial coverage</MessageContainer.Title>
      {/* Q19 — one inline wrapper: the description lays its children out as flex items,
          which split mixed text + <Strong> into separate columns. */}
      <MessageContainer.Description>
        <span>{children}</span>
      </MessageContainer.Description>
    </MessageContainer>
  );
}
