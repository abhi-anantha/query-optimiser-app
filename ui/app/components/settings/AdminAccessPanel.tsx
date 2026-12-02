import React, { useState } from "react";
import { Sheet } from "@dynatrace/strato-components/overlays";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong } from "@dynatrace/strato-components/typography";
import { TextInput } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { Divider } from "@dynatrace/strato-components/layouts";
import { XmarkIcon } from "@dynatrace/strato-icons";
import { AppSettingsEditor } from "./AppSettingsEditor";
import { maskEmail } from "../../lib/format";
import type { AdminEntryView } from "../../types/adminAccess";

export interface AdminAccessPanelProps {
  show: boolean;
  onDismiss: () => void;
  /** R1: listed admins, keyed by user ID. */
  admins: AdminEntryView[];
  currentUserEmail: string | null;
  isCurrentUserAdmin: boolean;
  /** True while the list is empty and the current user may add themselves. */
  bootstrapOpen: boolean;
  loading: boolean;
  message: { variant: "success" | "critical"; text: string } | null;
  onAdd: (email: string) => void;
  onRemove: (admin: AdminEntryView) => void;
  /** Requested directly by the user: App Settings (the Attribution-tab toggle) moved
   * into this panel — it's the same admin-only concern as the admin list itself, so it
   * no longer needs its own separate section on the Rate Card Validation tab. */
  showAttributionTab: boolean;
  onToggleAttributionTab: (checked: boolean) => void;
  attributionToggleLoading: boolean;
  attributionToggleMessage: { variant: "success" | "critical"; text: string } | null;
}

// Requested directly by the user: admin management gets its own separate, cleaner view
// rather than living inline on the Rate Card Validation tab — a Sheet, the same
// sliding-panel mechanism already established on this page (DashboardCostDetailSheet /
// InventoryDetailSheet on Query Inventory) rather than a literal <iframe>, since this
// content is native to this app, not an embedded external page.
// Every admin has the same add/remove rights (requested directly by the user) — there is
// no separate super-admin tier, matching api/adminAccess.ts's symmetric enforcement.
export function AdminAccessPanel({
  show,
  onDismiss,
  admins,
  currentUserEmail,
  isCurrentUserAdmin,
  bootstrapOpen,
  loading,
  message,
  onAdd,
  onRemove,
  showAttributionTab,
  onToggleAttributionTab,
  attributionToggleLoading,
  attributionToggleMessage,
}: AdminAccessPanelProps) {
  const [newEmail, setNewEmail] = useState("");
  const canManage = isCurrentUserAdmin;

  const handleAdd = () => {
    const trimmed = newEmail.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setNewEmail("");
  };

  return (
    <Sheet
      title="Manage Admins"
      show={show}
      onDismiss={onDismiss}
      style={{ width: "28rem", maxWidth: "90vw" }}
      actions={
        <Button
          aria-label="Close"
          onClick={(event: React.MouseEvent) => {
            event.stopPropagation();
            onDismiss();
          }}
        >
          <XmarkIcon />
        </Button>
      }
    >
      <Flex flexDirection="column" gap={16} padding={16}>
        <Paragraph>
          Admins can edit the Rate Card and the "Show Attribution tab" setting. Anyone
          added here has the same rights, including adding or removing other admins.
        </Paragraph>

        {bootstrapOpen && (
          <MessageContainer variant="neutral">
            <MessageContainer.Title>No admins configured yet</MessageContainer.Title>
            <MessageContainer.Description>
              Add yourself below to become the first admin — until then, nobody
              (including you) can edit the Rate Card or Attribution-tab setting.
            </MessageContainer.Description>
          </MessageContainer>
        )}

        {!bootstrapOpen && !isCurrentUserAdmin && (
          <MessageContainer variant="neutral">
            <MessageContainer.Description>
              {currentUserEmail
                ? `${currentUserEmail} is not an admin.`
                : "Your user ID couldn't be verified."}{" "}
              Only current admins can add or remove admins.
            </MessageContainer.Description>
          </MessageContainer>
        )}

        {message && (
          <MessageContainer variant={message.variant}>
            <MessageContainer.Description>{message.text}</MessageContainer.Description>
          </MessageContainer>
        )}

        <Flex flexDirection="column" gap={8}>
          <Strong>Current admins</Strong>
          {admins.length === 0 ? (
            <Paragraph>None yet.</Paragraph>
          ) : (
            admins.map((admin, index) => {
              const label = admin.email ? maskEmail(admin.email) : admin.userId ?? "";
              return (
                <Flex key={admin.userId ?? `pending:${index}:${admin.email}`} alignItems="center" justifyContent="space-between" gap={8}>
                  <Paragraph>{label}</Paragraph>
                  {canManage && (
                    <Button
                      aria-label={`Remove ${label}`}
                      onClick={() => onRemove(admin)}
                      disabled={loading}
                    >
                      <XmarkIcon />
                    </Button>
                  )}
                </Flex>
              );
            })
          )}
        </Flex>

        {(canManage || bootstrapOpen) && (
          <Flex gap={8} alignItems="center">
            <TextInput
              aria-label="Admin email to add"
              type="email"
              placeholder="name@example.com"
              value={newEmail}
              onChange={(value) => setNewEmail(value)}
              disabled={loading}
            />
            <Button variant="accent" onClick={handleAdd} disabled={loading || !newEmail.trim()}>
              Add
            </Button>
          </Flex>
        )}

        <Divider />

        <Flex flexDirection="column" gap={8}>
          <Heading level={4}>App Settings</Heading>
          <AppSettingsEditor
            showAttributionTab={showAttributionTab}
            onToggleAttributionTab={onToggleAttributionTab}
            loading={attributionToggleLoading}
            message={attributionToggleMessage}
            canEdit={isCurrentUserAdmin}
          />
        </Flex>
      </Flex>
    </Sheet>
  );
}
