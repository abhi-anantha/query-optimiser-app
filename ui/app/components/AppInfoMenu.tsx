import React from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { Menu } from "@dynatrace/strato-components/navigation";
import { ArrowLeftIcon, ExternalLinkIcon, FeedbackIcon, HelpIcon, HistoryIcon, InformationIcon } from "@dynatrace/strato-icons";
import { APP_INFO } from "../appInfo";
import { APP_META } from "../appMeta";

export interface AppInfoMenuProps {
  onAbout: () => void;
  /** R4: which shell is showing; the menu offers the other one. */
  viewMode: "new" | "classic";
  onToggleView: () => void;
}

export function AppInfoMenu({ onAbout, viewMode, onToggleView }: AppInfoMenuProps) {
  return (
    <Menu>
      <Menu.Trigger aria-label="App information">
        <Button aria-label="App information">
          <Button.Prefix>
            <InformationIcon />
          </Button.Prefix>
        </Button>
      </Menu.Trigger>
      <Menu.Content alignment="end">
        <Menu.Item onSelect={onAbout}>
          <Menu.Prefix><InformationIcon /></Menu.Prefix>
          About this app
        </Menu.Item>
        {/* R4: the classic seven-tab view stays reachable until R9 removes it. */}
        <Menu.Item onSelect={onToggleView}>
          <Menu.Prefix>{viewMode === "new" ? <HistoryIcon /> : <ArrowLeftIcon />}</Menu.Prefix>
          {viewMode === "new" ? "Classic view" : "Back to new view"}
        </Menu.Item>
        <Menu.Label>Useful links</Menu.Label>
        <Menu.Link href={APP_INFO.githubRepository} target="_blank" rel="noreferrer">
          <Menu.Prefix><ExternalLinkIcon /></Menu.Prefix>
          GitHub repository
        </Menu.Link>
        <Menu.Link href={APP_INFO.applicationDocumentation} target="_blank" rel="noreferrer">
          <Menu.Prefix><HelpIcon /></Menu.Prefix>
          Application documentation
        </Menu.Link>
        <Menu.Link href={APP_INFO.dynatraceDocumentation} target="_blank" rel="noreferrer">
          <Menu.Prefix><ExternalLinkIcon /></Menu.Prefix>
          Dynatrace documentation
        </Menu.Link>
        <Menu.Link href={APP_INFO.githubIssues} target="_blank" rel="noreferrer">
          <Menu.Prefix><FeedbackIcon /></Menu.Prefix>
          Share feedback
        </Menu.Link>
        <Menu.Label>Version {APP_META.version}</Menu.Label>
      </Menu.Content>
    </Menu>
  );
}
