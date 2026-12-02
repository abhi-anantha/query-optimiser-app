import test from "node:test";
import assert from "node:assert/strict";
import { STUCK_AFTER_SECONDS, windowStatusText } from "../ui/app/lib/windowStatusText";

const CHOICES = [
  { id: "1d", label: "today" },
  { id: "2h", label: "the last 2 hours" },
];

test("loading: windows joined with 'and', elapsed time without parts", () => {
  assert.deepEqual(windowStatusText({ kind: "loading", windows: ["the last 7 days", "today"], elapsedSeconds: 31 }), {
    tone: "primary",
    title: "Loading the last 7 days and today",
    detail: "Running for 31 s.",
  });
});

test("loading: a single window, and a single part counts as no progress", () => {
  assert.deepEqual(
    windowStatusText({ kind: "loading", windows: ["the last 14 days"], elapsedSeconds: 12.4, progress: { done: 0, total: 1, fromStore: 0 } }),
    { tone: "primary", title: "Loading the last 14 days", detail: "Running for 12 s." }
  );
});

test("loading: parts in, with and without parts already on this device", () => {
  assert.equal(
    windowStatusText({ kind: "loading", windows: ["the last 14 days"], elapsedSeconds: 40, progress: { done: 3, total: 8, fromStore: 0 } })?.detail,
    "3 of 8 parts are in."
  );
  assert.equal(
    windowStatusText({ kind: "loading", windows: ["the last 14 days"], elapsedSeconds: 40, progress: { done: 3, total: 8, fromStore: 2 } })?.detail,
    "3 of 8 parts are in. 2 were already on this device."
  );
  assert.equal(
    windowStatusText({ kind: "loading", windows: ["the last 14 days"], elapsedSeconds: 40, progress: { done: 3, total: 8, fromStore: 1 } })?.detail,
    "3 of 8 parts are in. 1 was already on this device."
  );
});

test("loading: nothing in flight says nothing", () => {
  assert.equal(windowStatusText({ kind: "loading", windows: [], elapsedSeconds: 20 }), null);
});

test("loading: stuck at exactly STUCK_AFTER_SECONDS with choices offers the shorter windows, not at 44 s", () => {
  assert.equal(STUCK_AFTER_SECONDS, 45);
  assert.deepEqual(windowStatusText({ kind: "loading", windows: ["the last 14 days", "the last 7 days"], elapsedSeconds: 45, choices: CHOICES }), {
    tone: "neutral",
    title: "This is taking longer than usual",
    detail: "Still loading the last 14 days and the last 7 days. Running for 45 s.",
    choices: [
      { id: "1d", label: "Show today" },
      { id: "2h", label: "Show the last 2 hours" },
    ],
  });
  assert.deepEqual(windowStatusText({ kind: "loading", windows: ["the last 14 days"], elapsedSeconds: 44, choices: CHOICES }), {
    tone: "primary",
    title: "Loading the last 14 days",
    detail: "Running for 44 s.",
  });
});

test("loading: stuck rounds the seconds and wins over previous and parts progress", () => {
  assert.deepEqual(
    windowStatusText({
      kind: "loading",
      windows: ["the last 7 days"],
      elapsedSeconds: 61.6,
      previous: ["the last 14 days"],
      progress: { done: 3, total: 8, fromStore: 0 },
      choices: [CHOICES[0]],
    }),
    {
      tone: "neutral",
      title: "This is taking longer than usual",
      detail: "Still loading the last 7 days. Running for 62 s.",
      choices: [{ id: "1d", label: "Show today" }],
    }
  );
});

test("loading: choices carry no action or actionLabel, and no choices means no stuck line", () => {
  const stuck = windowStatusText({ kind: "loading", windows: ["the last 14 days"], elapsedSeconds: 90, choices: CHOICES });
  assert.equal(stuck?.action, undefined);
  assert.equal(stuck?.actionLabel, undefined);
  for (const choice of stuck?.choices ?? []) assert.deepEqual(Object.keys(choice).sort(), ["id", "label"]);
  assert.deepEqual(windowStatusText({ kind: "loading", windows: ["the last 2 hours"], elapsedSeconds: 90, choices: [] }), {
    tone: "primary",
    title: "Loading the last 2 hours",
    detail: "Running for 90 s.",
  });
});

test("loading: choices are ignored under STUCK_AFTER_SECONDS", () => {
  for (const elapsedSeconds of [0, 12, 44.4]) {
    const text = windowStatusText({ kind: "loading", windows: ["the last 14 days"], elapsedSeconds, choices: CHOICES });
    assert.equal(text?.choices, undefined);
    assert.equal(text?.title, "Loading the last 14 days");
    assert.equal(text?.tone, "primary");
  }
});

test("loading: previous windows that did not finish lead the detail, with elapsed time or parts", () => {
  assert.deepEqual(
    windowStatusText({ kind: "loading", windows: ["the last 3 days"], elapsedSeconds: 4, previous: ["the last 14 days", "the last 7 days"] }),
    { tone: "primary", title: "Loading the last 3 days", detail: "The last 14 days and the last 7 days did not finish. Running for 4 s." }
  );
  assert.equal(
    windowStatusText({ kind: "loading", windows: ["today"], elapsedSeconds: 4, previous: ["the last 7 days"], progress: { done: 3, total: 8, fromStore: 2 } })
      ?.detail,
    "The last 7 days did not finish. 3 of 8 parts are in. 2 were already on this device."
  );
  assert.equal(windowStatusText({ kind: "loading", windows: ["today"], elapsedSeconds: 4, previous: [] })?.detail, "Running for 4 s.");
});

test("retrying: names the window being tried again, says nothing when none", () => {
  assert.deepEqual(windowStatusText({ kind: "retrying", windows: ["the last 14 days"] }), {
    tone: "primary",
    title: "Trying the last 14 days again",
    detail: "The last try did not finish.",
  });
  assert.equal(windowStatusText({ kind: "retrying", windows: [] }), null);
});

test("unreachable: neutral, green title, says the app could not be reached, Try again", () => {
  assert.deepEqual(windowStatusText({ kind: "unreachable", shown: "the last 7 days", target: "the last 14 days" }), {
    tone: "neutral",
    title: "Showing the last 7 days",
    titleTone: "success",
    detail: "Can't reach the app to load the last 14 days.",
    actionLabel: "Try again",
    action: "retry",
  });
});

test("extending: shown window, then the target, plus parts when given", () => {
  assert.deepEqual(windowStatusText({ kind: "extending", shown: "the last 7 days", target: "the last 14 days" }), {
    tone: "primary",
    title: "Showing the last 7 days",
    titleTone: "success",
    detail: "Extending to the last 14 days.",
    actionLabel: "Keep the last 7 days",
    action: "stop",
  });
  assert.equal(
    windowStatusText({ kind: "extending", shown: "the last 7 days", target: "the last 14 days", progress: { done: 5, total: 14, fromStore: 7 } })?.detail,
    "Extending to the last 14 days. 5 of 14 parts are in. 7 were already on this device."
  );
});

test("tooLarge: neutral, target capitalised", () => {
  assert.deepEqual(windowStatusText({ kind: "tooLarge", shown: "the last 7 days", target: "the last 14 days" }), {
    tone: "neutral",
    title: "Showing the last 7 days",
    titleTone: "success",
    detail: "The last 14 days is too large for this tenant right now.",
    actionLabel: "Try again",
    action: "retry",
  });
  assert.equal(windowStatusText({ kind: "tooLarge", shown: "today", target: "the last 7 days" })?.title, "Showing today");
});

test("ready: primary, shown window, target capitalised in the detail, one action naming the target", () => {
  assert.deepEqual(windowStatusText({ kind: "ready", shown: "the last 7 days", target: "the last 14 days" }), {
    tone: "primary",
    title: "Showing the last 7 days",
    titleTone: "success",
    detail: "The last 14 days is ready.",
    actionLabel: "Show the last 14 days",
    action: "show",
  });
  assert.deepEqual(windowStatusText({ kind: "ready", shown: "today", target: "the last 7 days" }), {
    tone: "primary",
    title: "Showing today",
    titleTone: "success",
    detail: "The last 7 days is ready.",
    actionLabel: "Show the last 7 days",
    action: "show",
  });
});

test("actions: ready shows, extending keeps the shorter window, tooLarge, unreachable and stopped load again; loading and updated have none", () => {
  const w = { shown: "the last 7 days", target: "the last 14 days" };
  assert.deepEqual(
    (["extending", "tooLarge", "unreachable", "stopped", "ready"] as const).map((kind) => {
      const t = windowStatusText({ kind, ...w });
      return [t?.actionLabel, t?.action];
    }),
    [
      ["Keep the last 7 days", "stop"],
      ["Try again", "retry"],
      ["Try again", "retry"],
      ["Load the last 14 days", "retry"],
      ["Show the last 14 days", "show"],
    ]
  );
  assert.equal(windowStatusText({ kind: "upgraded", shown: "the last 14 days" })?.actionLabel, undefined);
  assert.equal(windowStatusText({ kind: "loading", windows: ["today"], elapsedSeconds: 12 })?.actionLabel, undefined);
  assert.equal(windowStatusText({ kind: "loading", windows: ["today"], elapsedSeconds: 50, choices: CHOICES })?.actionLabel, undefined);
  assert.equal(windowStatusText({ kind: "loading", windows: ["today"], elapsedSeconds: 5, previous: ["the last 7 days"] })?.actionLabel, undefined);
});

test("stopped: neutral, green title, says what was stopped", () => {
  assert.deepEqual(windowStatusText({ kind: "stopped", shown: "the last 7 days", target: "the last 14 days" }), {
    tone: "neutral",
    title: "Showing the last 7 days",
    titleTone: "success",
    detail: "Stopped loading the last 14 days.",
    actionLabel: "Load the last 14 days",
    action: "retry",
  });
});

test("only the \"Showing <window>\" titles are green: loading and updated are not", () => {
  assert.equal(windowStatusText({ kind: "loading", windows: ["today"], elapsedSeconds: 12 })?.titleTone, undefined);
  assert.equal(windowStatusText({ kind: "upgraded", shown: "today" })?.titleTone, undefined);
  assert.equal(windowStatusText({ kind: "loading", windows: ["today"], elapsedSeconds: 50, choices: CHOICES })?.titleTone, undefined);
  for (const kind of ["extending", "tooLarge", "unreachable", "ready", "stopped"] as const) {
    assert.equal(windowStatusText({ kind, shown: "today", target: "the last 7 days" })?.titleTone, "success");
  }
});

test("upgraded: success, no detail", () => {
  assert.deepEqual(windowStatusText({ kind: "upgraded", shown: "the last 14 days" }), { tone: "success", title: "Updated to the last 14 days" });
});

test("settled and nothing: null", () => {
  assert.equal(windowStatusText({ kind: "settled" }), null);
  assert.equal(windowStatusText(null), null);
  assert.equal(windowStatusText(undefined), null);
});

test("copy rules: no please, no exclamation, no successfully", () => {
  const all = [
    windowStatusText({ kind: "loading", windows: ["the last 7 days", "today"], elapsedSeconds: 31, progress: { done: 1, total: 4, fromStore: 2 } }),
    windowStatusText({ kind: "extending", shown: "the last 7 days", target: "the last 14 days" }),
    windowStatusText({ kind: "tooLarge", shown: "the last 7 days", target: "the last 14 days" }),
    windowStatusText({ kind: "ready", shown: "the last 7 days", target: "the last 14 days" }),
    windowStatusText({ kind: "upgraded", shown: "the last 14 days" }),
    windowStatusText({ kind: "stopped", shown: "the last 7 days", target: "the last 14 days" }),
    windowStatusText({ kind: "unreachable", shown: "the last 7 days", target: "the last 14 days" }),
    windowStatusText({ kind: "loading", windows: ["the last 7 days"], elapsedSeconds: 4, previous: ["the last 14 days"] }),
    windowStatusText({ kind: "loading", windows: ["the last 7 days"], elapsedSeconds: 45, choices: CHOICES }),
  ];
  for (const text of all) {
    const choices = (text?.choices ?? []).map((choice) => choice.label).join(" ");
    const words = `${text?.title} ${text?.detail ?? ""} ${text?.actionLabel ?? ""} ${choices}`;
    assert.doesNotMatch(words, /please|!|successfully/i);
  }
});
