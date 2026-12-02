import React from "react";
import { Modal } from "@dynatrace/strato-components/overlays";
import { Tab, Tabs } from "@dynatrace/strato-components/navigation";

import "./configure/Configure.css";

export type ConfigureTab = "rateCard" | "admins";
const CONFIGURE_TABS: readonly ConfigureTab[] = ["rateCard", "admins"];

export interface ConfigureModalProps {
  show: boolean;
  onDismiss: () => void;
  selectedTab: ConfigureTab;
  onSelectTab: (tab: ConfigureTab) => void;
  /** R8: Configure → Rate card, rendered by App.tsx (it owns the admin state). */
  rateCardContent: React.ReactNode;
  /** R8: Configure → Admins (replaces the classic Manage Admins sheet in the new view). */
  adminsContent: React.ReactNode;
}

/** R8 Configure dialog: Rate card · Admins. Only the selected inner tab is
 * mounted (Strato Tabs default); every tab reads through the session cache. The inner tab
 * strip stays at the top of the dialog body while the content scrolls (Configure.css). */
export function ConfigureModal({
  show,
  onDismiss,
  selectedTab,
  onSelectTab,
  rateCardContent,
  adminsContent,
}: ConfigureModalProps) {
  return (
    <Modal title="Configure" show={show} onDismiss={onDismiss} size="large">
      <Tabs
        className="configure-tabs"
        selectedIndex={Math.max(0, CONFIGURE_TABS.indexOf(selectedTab))}
        onChange={(index) => {
          const key = CONFIGURE_TABS[index];
          if (key) onSelectTab(key);
        }}
      >
        <Tab title="Rate card">{rateCardContent}</Tab>
        <Tab title="Admins">{adminsContent}</Tab>
      </Tabs>
    </Modal>
  );
}
