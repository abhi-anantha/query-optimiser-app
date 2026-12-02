import React, { useEffect, useRef } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { XmarkIcon } from "@dynatrace/strato-icons";
import "./DetailWorkspace.css";

// Q19-L — shared row-details layout for the Asset Workspace, Attribution and
// Recommendations tabs, replacing Strato's `PageLayout.Details`. That component
// portals into the page-level slot, so the panel ran from the very top of the page
// beside the app intro and the main tab strip. Here the panel is a plain grid column
// inside the tab's own content (DetailWorkspace.css), so it starts below the tab
// strip, beside the content only — the same pattern as the Quadrant tab
// (pages/Quadrant.css).
//
// Scroll-reset safety (the bug the old always-rendered `collapsed` panel worked
// around): `PageLayout.Details` swapped the page's `<main>` element for a new DOM node
// the first time it appeared, resetting the page scroll to the top. Nothing here
// portals or swaps a parent: the main column is always rendered as the grid's first
// child with a stable element type and no key, and the pane is a conditional sibling
// after it — so opening or closing the pane only changes the grid's class (its
// columns), and React never remounts the main column or the tables inside it.

/** Keys pressed here keep their own meaning (typing, closing a dropdown or an
 * overlay), so Escape there never closes the details pane. `role="dialog"` covers
 * Strato overlays (overlays/hooks/useDialog.js). */
const ESCAPE_EXEMPT_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="listbox"], [role="menu"], [role="dialog"], [role="alertdialog"]';

function isEscapeExemptTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ESCAPE_EXEMPT_SELECTOR) !== null;
}

export interface DetailWorkspaceProps {
  /** The page content (left column; scrolls inside itself). */
  children: React.ReactNode;
  /** The details panel, or null/undefined while nothing is selected — the pane only
   * exists while this is set. */
  detail?: React.ReactNode;
  /** Called on Escape while the pane is open (the panel's own × calls its own
   * `onClose`). */
  onClose: () => void;
}

/** Fills the shell's bounded tab panel: the page content scrolls in the left column
 * and the details pane (only while `detail` is set) sits beside it — a slide-over
 * below 1080px wide. */
export function DetailWorkspace({ children, detail, onClose }: DetailWorkspaceProps) {
  const open = detail !== null && detail !== undefined && detail !== false;
  // Latest onClose without re-subscribing on every render (pages pass inline arrows).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isEscapeExemptTarget(e.target)) return;
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <Flex className="detail-workspace-page" flexDirection="column" padding={16}>
      <div className={`detail-workspace${open ? " detail-workspace--with-detail" : ""}`}>
        <div className="detail-workspace__main">{children}</div>
        {open && <div className="detail-workspace__pane">{detail}</div>}
      </div>
    </Flex>
  );
}

export interface DetailPanelFrameProps {
  title: React.ReactNode;
  onClose: () => void;
  /** Changing this resets the body's scroll to the top (e.g. the selected row's id),
   * so a newly selected row never opens scrolled to the previous row's position. */
  bodyKey?: string;
  children: React.ReactNode;
}

/** The panel inside the pane: a fixed header (title + close ×) and the content
 * scrolling below it. */
export function DetailPanelFrame({ title, onClose, bodyKey, children }: DetailPanelFrameProps) {
  return (
    <div className="detail-panel">
      <div className="detail-panel__header">
        <div className="detail-panel__title">
          <Heading level={4}>{title}</Heading>
        </div>
        <Button aria-label="Close details" onClick={onClose} className="detail-panel__close">
          <XmarkIcon />
        </Button>
      </div>
      <div key={bodyKey} className="detail-panel__body">
        {children}
      </div>
    </div>
  );
}
