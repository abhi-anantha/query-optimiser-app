import React from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Paragraph } from "@dynatrace/strato-components/typography";
import { Switch } from "@dynatrace/strato-components/forms";
import { MessageContainer } from "@dynatrace/strato-components/content";

export interface AppSettingsEditorProps {
  showAttributionTab: boolean;
  onToggleAttributionTab: (checked: boolean) => void;
  loading: boolean;
  message: { variant: "success" | "critical"; text: string } | null;
  /** Requested directly by the user: only app admins may change this. Enforced for real
   * server-side in api/setAppSettings.function.ts — this only disables the control. */
  canEdit: boolean;
}

// Purely controlled — App.tsx (the common ancestor of every tab) owns the real fetch,
// save, and optimistic-update logic, since the toggle's value also gates which tabs
// render there. This component only renders the UI. Switch, not Checkbox: per its own
// Strato docs, a Switch "takes effect immediately without requiring a separate
// confirmation step" — a single on/off admin setting doesn't need the staged
// edit-then-Save flow the 4-field Rate Card editor uses.
export function AppSettingsEditor({
  showAttributionTab,
  onToggleAttributionTab,
  loading,
  message,
  canEdit,
}: AppSettingsEditorProps) {
  return (
    <Flex flexDirection="column" gap={12}>
      <Switch value={showAttributionTab} onChange={onToggleAttributionTab} disabled={loading || !canEdit}>
        Show Attribution tab
      </Switch>
      <Paragraph>
        Hidden from the main tab strip by default. Saved app-wide (same Document-service
        storage as the Rate Card, not a per-browser preference) — takes effect for every
        tenant user immediately. Only app admins can change this.
      </Paragraph>
      {message && (
        <MessageContainer variant={message.variant}>
          <MessageContainer.Description>{message.text}</MessageContainer.Description>
        </MessageContainer>
      )}
    </Flex>
  );
}
