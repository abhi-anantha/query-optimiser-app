import React, { useState, type ReactNode } from "react";
import { AppHeader, Flex } from "@dynatrace/strato-components/layouts";
import { AboutModal } from "./AboutModal";
import { AppInfoMenu } from "./AppInfoMenu";

export interface HeaderProps {
  viewMode: "new" | "classic";
  onToggleView: () => void;
  /** New view only: the tabs as NavigationItems, rendered after the logo. Pass an array,
   *  not a fragment, so AppHeader.Navigation sees each item as its own child. */
  navigation?: ReactNode[];
  /** New view only: controls rendered left of the info menu (timeframe · Configure). */
  actions?: ReactNode;
}

export const Header = ({ viewMode, onToggleView, navigation, actions }: HeaderProps) => {
  const [showAbout, setShowAbout] = useState(false);

  return (
    <>
      <AppHeader>
        <AppHeader.Navigation>
          <AppHeader.Logo appName="Query Optimiser" releasePhase="preview" />
          {/* Undefined in Classic, so nothing renders there. */}
          {navigation}
        </AppHeader.Navigation>
        <AppHeader.Menus>
          {/* AppHeader.Menus renders only its last custom child, so the actions and the
              info menu share one Flex. */}
          <Flex alignItems="center" gap={8}>
            {actions}
            <AppInfoMenu onAbout={() => setShowAbout(true)} viewMode={viewMode} onToggleView={onToggleView} />
          </Flex>
        </AppHeader.Menus>
      </AppHeader>
      <AboutModal show={showAbout} onDismiss={() => setShowAbout(false)} />
    </>
  );
};
