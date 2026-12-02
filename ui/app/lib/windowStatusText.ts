// The one quiet status line for an automatic window load (Prioritise and Query Explorer): which window is loading or
// on screen, with at most one action button, or (a load stuck with nothing on screen) a few shorter windows to switch
// to. Pure, so every state's wording is pinned by tests/windowStatusText.test.ts.

/** A load with nothing on screen running this long offers the shorter windows (choices) instead of only waiting. */
export const STUCK_AFTER_SECONDS = 45;

export interface WindowStatusProgress {
  done: number;
  total: number;
  fromStore: number;
}

export type WindowStatusTextState =
  | {
      kind: "loading";
      windows: string[];
      elapsedSeconds: number;
      progress?: WindowStatusProgress;
      /** Labels of the windows that did not finish before these (a step down the cascade). */
      previous?: string[];
      /** Shorter windows the user may switch to; offered once the load runs STUCK_AFTER_SECONDS. */
      choices?: Array<{ id: string; label: string }>;
    }
  /** A try failed and the next one is a few seconds away (nothing is running, nothing is on screen). */
  | { kind: "retrying"; windows: string[] }
  | { kind: "extending"; shown: string; target: string; progress?: WindowStatusProgress }
  | { kind: "tooLarge"; shown: string; target: string }
  /** Like tooLarge, but the longer window was lost to a dropped connection, not to its size. */
  | { kind: "unreachable"; shown: string; target: string }
  /** A longer window finished while the shorter one was being read: offered, not swapped in. */
  | { kind: "ready"; shown: string; target: string }
  | { kind: "upgraded"; shown: string }
  /** The user chose to keep the shorter window; a longer one that still finishes is offered. */
  | { kind: "stopped"; shown: string; target: string }
  | { kind: "settled" };

/** What the line's one button does: show the ready window, keep the shorter one, or load the longer one (again);
 * "switch" is a choice button (with the chosen window's id). */
export type WindowStatusAction = "show" | "stop" | "retry" | "switch";

export interface WindowStatusText {
  tone: "primary" | "neutral" | "success";
  title: string;
  /** "success" when the title names a window that is complete and on screen ("Showing the last 7 days"): drawn green. */
  titleTone?: "success";
  detail?: string;
  /** The line's one button: its label and what it does (ready, extending, tooLarge, unreachable and stopped have one). */
  actionLabel?: string;
  action?: WindowStatusAction;
  /** Shorter windows to switch to (a stuck load): each is a button whose action is "switch" with its id. */
  choices?: Array<{ label: string; id: string }>;
}

const capitalise = (text: string) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);

/** "3 of 8 parts are in. 2 were already on this device." Null when there is only one part (nothing to count). */
function progressSentence(progress: WindowStatusProgress | undefined): string | null {
  if (!progress || progress.total <= 1) return null;
  const parts = `${progress.done} of ${progress.total} parts are in.`;
  if (progress.fromStore <= 0) return parts;
  return `${parts} ${progress.fromStore} ${progress.fromStore === 1 ? "was" : "were"} already on this device.`;
}

export function windowStatusText(state: WindowStatusTextState | null | undefined): WindowStatusText | null {
  if (!state) return null;
  switch (state.kind) {
    case "loading": {
      if (state.windows.length === 0) return null;
      const windows = state.windows.join(" and ");
      const running = `Running for ${Math.max(0, Math.round(state.elapsedSeconds))} s.`;
      if (state.elapsedSeconds >= STUCK_AFTER_SECONDS && state.choices && state.choices.length > 0) {
        // Long enough that waiting is no longer the obvious choice: offer the shorter windows.
        return {
          tone: "neutral",
          title: "This is taking longer than usual",
          detail: `Still loading ${windows}. ${running}`,
          choices: state.choices.map((choice) => ({ id: choice.id, label: `Show ${choice.label}` })),
        };
      }
      const progress = progressSentence(state.progress) ?? running;
      // A step down the cascade says why a shorter window is loading now.
      const previous = state.previous && state.previous.length > 0 ? `${capitalise(state.previous.join(" and "))} did not finish. ` : "";
      return { tone: "primary", title: `Loading ${windows}`, detail: `${previous}${progress}` };
    }
    case "retrying":
      if (state.windows.length === 0) return null;
      return { tone: "primary", title: `Trying ${state.windows.join(" and ")} again`, detail: "The last try did not finish." };
    case "extending": {
      const progress = progressSentence(state.progress);
      return {
        tone: "primary",
        title: `Showing ${state.shown}`,
        titleTone: "success",
        detail: progress ?`Extending to ${state.target}. ${progress}` : `Extending to ${state.target}.`,
        actionLabel: `Keep ${state.shown}`,
        action: "stop",
      };
    }
    case "tooLarge":
      return { tone: "neutral", title: `Showing ${state.shown}`, titleTone: "success", detail:`${capitalise(state.target)} is too large for this tenant right now.`, actionLabel: "Try again", action: "retry" };
    case "unreachable":
      return { tone: "neutral", title: `Showing ${state.shown}`, titleTone: "success", detail: `Can't reach the app to load ${state.target}.`, actionLabel: "Try again", action: "retry" };
    case "stopped":
      return { tone: "neutral", title: `Showing ${state.shown}`, titleTone: "success", detail: `Stopped loading ${state.target}.`, actionLabel: `Load ${state.target}`, action: "retry" };
    case "ready":
      return { tone: "primary", title: `Showing ${state.shown}`, titleTone: "success", detail: `${capitalise(state.target)} is ready.`, actionLabel: `Show ${state.target}`, action: "show" };
    case "upgraded":
      return { tone: "success", title: `Updated to ${state.shown}` };
    default:
      return null;
  }
}
