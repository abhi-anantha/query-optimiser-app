import React, { useEffect, useState } from "react";
import { MessageContainer } from "@dynatrace/strato-components/content";
import { Button } from "@dynatrace/strato-components/buttons";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { windowStatusText, type WindowStatusAction, type WindowStatusProgress } from "../../lib/windowStatusText";

/** How long a load runs before it is mentioned: short loads stay quiet. */
export const SLOW_AFTER_MS = 10_000;

/** What an automatic window load is doing, for the one status line. */
export type WindowStatusState =
  | {
      kind: "loading";
      windows: string[];
      startedAt: number | undefined;
      progress?: WindowStatusProgress;
      /** Labels of the windows that did not finish before these. */
      previous?: string[];
      /** Shorter windows the user may switch to (offered once the load is stuck). */
      choices?: Array<{ id: string; label: string }>;
    }
  | { kind: "retrying"; windows: string[] }
  | { kind: "extending"; shown: string; target: string; progress?: WindowStatusProgress }
  | { kind: "tooLarge"; shown: string; target: string }
  | { kind: "unreachable"; shown: string; target: string }
  | { kind: "ready"; shown: string; target: string }
  | { kind: "upgraded"; shown: string }
  | { kind: "stopped"; shown: string; target: string };

const elapsedSince = (startedAt: number) => Math.round((Date.now() - startedAt) / 1000);

/** One quiet line saying which window is loading or on screen. Its one button (keep the shorter window while a
 * longer one loads, try the longer one again, or show it once ready) calls `onAction` with what it does; a stuck load's
 * choice buttons call it with "switch" and the chosen window's id. A load is mentioned only after SLOW_AFTER_MS (at
 * once after a window did not finish); the other states show at once. */
export const WindowStatus = ({
  status,
  onAction,
}: {
  status: WindowStatusState | null | undefined;
  onAction?: (action: WindowStatusAction, id?: string) => void;
}) => {
  const startedAt = status?.kind === "loading" ? status.startedAt : undefined;
  // A cascade step (a window did not finish) is news from its first second, so it skips the quiet period.
  const stepDown = status?.kind === "loading" && (status.previous?.length ?? 0) > 0;
  const [slow, setSlow] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    setSlow(false);
    if (startedAt === undefined) return;
    const timer = setTimeout(() => {
      setElapsedSeconds(elapsedSince(startedAt));
      setSlow(true);
    }, Math.max(0, SLOW_AFTER_MS - (Date.now() - startedAt)));
    return () => clearTimeout(timer);
  }, [startedAt]);

  // Ticks only while the loading line is showing (it also brings in the choices at STUCK_AFTER_SECONDS).
  const ticking = (slow || stepDown) && startedAt !== undefined;
  useEffect(() => {
    if (!ticking || startedAt === undefined) return;
    setElapsedSeconds(elapsedSince(startedAt));
    const tick = setInterval(() => setElapsedSeconds(elapsedSince(startedAt)), 1000);
    return () => clearInterval(tick);
  }, [ticking, startedAt]);

  if (!status) return null;
  if (status.kind === "loading" && !ticking) return null;
  const text = windowStatusText(
    status.kind === "loading"
      ? {
          kind: "loading",
          windows: status.windows,
          elapsedSeconds,
          progress: status.progress,
          previous: status.previous,
          choices: status.choices,
        }
      : status
  );
  if (!text) return null;
  // The title is green while the window it names is complete and on screen ("Showing the last 7 days").
  const titleStyle = text.titleTone === "success" ? { color: Colors.Text.Success.Default } : undefined;
  const choices = text.choices ?? [];
  const hasButtons = !!onAction && (!!text.actionLabel || choices.length > 0);
  return (
    // The buttons sit inside the container at its right edge, vertically centred, not under the text.
    <div style={{ position: "relative" }}>
      <MessageContainer variant={text.tone}>
        <MessageContainer.Title>
          <span style={titleStyle}>{text.title}</span>
        </MessageContainer.Title>
        {text.detail && <MessageContainer.Description>{text.detail}</MessageContainer.Description>}
      </MessageContainer>
      {hasButtons && (
        <div style={{ position: "absolute", top: "50%", right: 16, transform: "translateY(-50%)", display: "flex", alignItems: "center", gap: 8 }}>
          {choices.map((choice) => (
            <Button key={choice.id} onClick={() => onAction?.("switch", choice.id)}>
              {choice.label}
            </Button>
          ))}
          {text.actionLabel && <Button onClick={() => text.action && onAction?.(text.action)}>{text.actionLabel}</Button>}
        </div>
      )}
    </div>
  );
};
