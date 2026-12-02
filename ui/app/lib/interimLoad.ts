// Stages a long load: the newest days first, as a complete view of their own window, then the window asked for
// (pure of browser APIs: the load, the clock and the pause are passed in, so the logic is tested directly).
//
// Why: a 14-day window takes a while to load; its last 7 days take about half as long. The last 7 days are shown as
// soon as they are in (an exact view of that window, never a partial one), and the requested window replaces them
// when it is in. The closed slices the first load stored are read back by the second, so the second costs only what
// the first did not cover.
import { DAY_MS } from "./windowSlices";

export interface LoadWindow {
  from: string;
  to: string;
}

/** The interim window: the newest 7 days of the requested one. */
export const INTERIM_SPAN_MS = 7 * DAY_MS;
/** The pause before the one more try of the full window, after an interim is on screen. */
export const INTERIM_RETRY_PAUSE_MS = 5_000;

export interface InterimLoadOptions<R, P> {
  window: LoadWindow;
  /** Length of the interim window, ending where the requested one ends. */
  interimSpanMs?: number;
  /** Loads one complete window; reports its own progress through `onProgress`. */
  loadWindow: (window: LoadWindow, onProgress: (progress: P) => void) => Promise<R>;
  /** Called once with the interim result, before the full window is loaded. */
  onInterim: (result: R, interimWindow: LoadWindow) => void;
  /** Progress of the load in flight, with the window it is for (interim first, then the full one). */
  onProgress?: (progress: P, window: LoadWindow) => void;
  retryPauseMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
}

/** The interim window for a requested one, or null when the requested window is not at least a day longer than it. */
export function interimWindowOf(window: LoadWindow, interimSpanMs: number = INTERIM_SPAN_MS): LoadWindow | null {
  const fromMs = Date.parse(window.from);
  const toMs = Date.parse(window.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  if (toMs - fromMs < interimSpanMs + DAY_MS) return null;
  return { from: new Date(toMs - interimSpanMs).toISOString(), to: window.to };
}

const abortError = () => new DOMException("Aborted", "AbortError");

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Loads the requested window, showing its newest `interimSpanMs` first when it is longer (see the file comment).
 * The interim failing is not an error (the full window is loaded directly). The full window failing after an interim
 * was shown is tried once more after `retryPauseMs`; a second failure is thrown. An abort is thrown at once. */
export async function loadWithInterim<R, P = unknown>(options: InterimLoadOptions<R, P>): Promise<R> {
  const { window, signal } = options;
  const sleep = options.sleep ?? defaultSleep;
  const load = (w: LoadWindow) => {
    if (signal?.aborted) return Promise.reject(abortError());
    return options.loadWindow(w, (progress) => options.onProgress?.(progress, w));
  };

  const interimWindow = interimWindowOf(window, options.interimSpanMs ?? INTERIM_SPAN_MS);
  let interimShown = false;
  if (interimWindow) {
    try {
      const interim = await load(interimWindow);
      if (signal?.aborted) throw abortError();
      options.onInterim(interim, interimWindow);
      interimShown = true;
    } catch (error) {
      if (signal?.aborted) throw error;
      // The interim could not be loaded: the full window is loaded directly, with nothing shown before it.
    }
  }

  try {
    return await load(window);
  } catch (error) {
    if (!interimShown || signal?.aborted) throw error;
    await sleep(options.retryPauseMs ?? INTERIM_RETRY_PAUSE_MS, signal);
    return load(window);
  }
}
