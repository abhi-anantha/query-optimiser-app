import React, { useState } from "react";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Paragraph, Text } from "@dynatrace/strato-components/typography";
import { TextInput } from "@dynatrace/strato-components/forms";
import { Button } from "@dynatrace/strato-components/buttons";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { formatDate } from "@dynatrace-sdk/units";
import { maskEmail } from "../../lib/format";
import type { AdminEntryView, ResolvedAdminAccess } from "../../types/adminAccess";
import { TYPE } from "../../lib/typography";

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };
const MONO: React.CSSProperties = { fontFamily: TYPE.codeBase.fontFamily };

function addedNote(admin: AdminEntryView): string {
  const ms = admin.addedAt ? Date.parse(admin.addedAt) : NaN;
  const added = Number.isFinite(ms) ? `Added ${formatDate(new Date(ms), { dateStyle: "medium" })}` : "Added";
  return admin.pending ? `${added} · pending until first sign-in` : added;
}

const rowStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(160px, 1.2fr) minmax(200px, 1.6fr) minmax(140px, 1fr) auto",
  alignItems: "center",
  gap: 12,
  padding: "10px 12px",
  borderBottom: `1px solid ${Colors.Border.Neutral.Default}`,
};

export interface ConfigureAdminsProps {
  adminAccess: ResolvedAdminAccess;
  loading: boolean;
  message: { variant: "success" | "critical"; text: string } | null;
  /** An email (contains "@") or a user ID; App.tsx sends the matching setAdminAccess field. */
  onAdd: (emailOrUserId: string) => void;
  onRemove: (admin: AdminEntryView) => void;
}

/** R8: Configure → Admins. Replaces the classic "Manage Admins" sheet in the new view.
 * Same backend calls (getAdminAccess / setAdminAccess); every rule (last admin, admin check
 * by user ID) is enforced server-side, the UI only mirrors it. */
export function ConfigureAdmins({ adminAccess, loading, message, onAdd, onRemove }: ConfigureAdminsProps) {
  const [value, setValue] = useState("");
  const canManage = adminAccess.isCurrentUserAdmin;
  const admins = adminAccess.admins;
  // Mirrors api/adminAccess.ts: the last confirmed listed admin can't be removed.
  const confirmedCount = admins.filter((a) => !!a.userId).length;

  const handleAdd = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setValue("");
  };

  return (
    <Flex flexDirection="column" gap={16} paddingTop={16}>
      <Paragraph>
        Admins can fetch rates, turn on manual override, edit override values and manage this list. Everyone else can
        view the rates. Every change is checked again in the app&apos;s server function.
      </Paragraph>

      {!canManage && (
        <MessageContainer variant="neutral">
          <MessageContainer.Description>
            {adminAccess.currentUserEmail
              ? `${maskEmail(adminAccess.currentUserEmail)} is not an admin.`
              : "Your user ID couldn't be verified."}{" "}
            Only admins can add or remove admins.
            {adminAccess.firstAdminViaTestConnection &&
              " No admins yet. The first person whose rate card Test connection succeeds becomes the admin."}
          </MessageContainer.Description>
        </MessageContainer>
      )}

      {message && (
        <MessageContainer variant={message.variant}>
          <MessageContainer.Description>{message.text}</MessageContainer.Description>
        </MessageContainer>
      )}

      <div role="table" aria-label="Admins" style={{ border: `1px solid ${Colors.Border.Neutral.Default}`, borderRadius: 8 }}>
        <div role="row" style={{ ...rowStyle, paddingTop: 8, paddingBottom: 8 }}>
          <Text role="columnheader" textStyle="small" style={SUBDUED}>
            Email
          </Text>
          <Text role="columnheader" textStyle="small" style={SUBDUED}>
            User ID
          </Text>
          <Text role="columnheader" textStyle="small" style={SUBDUED}>
            Note
          </Text>
          <span role="columnheader" aria-label="Actions" />
        </div>

        {admins.map((admin, index) => {
          const label = admin.email ? maskEmail(admin.email) : "–";
          const isLast = !!admin.userId && confirmedCount <= 1;
          return (
            <div role="row" key={admin.userId ?? `pending:${index}:${admin.email}`} style={rowStyle}>
              <Text role="cell">{label}</Text>
              <Text role="cell" style={{ ...MONO, overflowWrap: "anywhere" }}>
                {admin.userId ?? "–"}
              </Text>
              <Text role="cell" style={SUBDUED}>
                {addedNote(admin)}
                {isLast && " · last admin"}
              </Text>
              <span role="cell">
                {canManage && (
                  <Button
                    onClick={() => onRemove(admin)}
                    disabled={loading || isLast}
                    aria-label={`Remove ${label === "–" ? admin.userId ?? "admin" : label}`}
                  >
                    Remove
                  </Button>
                )}
              </span>
            </div>
          );
        })}
      </div>

      {canManage && (
        <Flex gap={8} alignItems="center" style={{ maxWidth: 560 }}>
          <div style={{ flex: 1 }}>
            <TextInput
              aria-label="Email or user ID of the admin to add"
              placeholder="Email or user ID"
              value={value}
              onChange={(v) => setValue(v)}
              disabled={loading}
            />
          </div>
          <Button variant="accent" onClick={handleAdd} disabled={loading || !value.trim()}>
            Add admin
          </Button>
        </Flex>
      )}

      <Text textStyle="small" style={SUBDUED}>
        The app stores the user ID and shows the email.
      </Text>
    </Flex>
  );
}
