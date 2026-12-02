// R10 bug #25 — up-front input validation for the app functions that read Grail.
//
// Bad input (an unparsable timeframe, `to` not after `from`, a range over the supported
// maximum, too many document ids, too many or malformed text keys) used to be thrown from
// the input parsers and left uncaught, so the platform answered its generic HTTP 540
// "Execution crashed" envelope. A function now validates its input first and returns the
// app's existing enumerated error shape instead (the same `{ success: false, code, message }`
// as api/lib/configStore.ts's configFailure, code INVALID_INPUT), before any DQL runs. The
// message is a fixed sentence from the parser; never a stack trace, never the raw input.
//
// No imports on purpose: api/lib/dql.ts, api/lib/documentAccess.ts and api/lib/queriesBilled.ts
// throw InvalidInputError, and every function bundle includes this file.

/** Thrown by an input parser for input the caller must fix (never for a platform failure). */
export class InvalidInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidInputError";
  }
}

/** The app's enumerated error shape (api/lib/configStore.ts ConfigFailure), code INVALID_INPUT. */
export interface InvalidInputFailure {
  success: false;
  code: "INVALID_INPUT";
  message: string;
}

const DEFAULT_MESSAGE = "The value entered isn't valid.";

export function invalidInputFailure(message?: string): InvalidInputFailure {
  return { success: false, code: "INVALID_INPUT", message: message || DEFAULT_MESSAGE };
}

/** The failure for an InvalidInputError, else null (any other error is not an input error). */
export function inputFailureOf(err: unknown): InvalidInputFailure | null {
  return err instanceof InvalidInputError ? invalidInputFailure(err.message) : null;
}

/** Runs an input parser: its value, or the INVALID_INPUT failure when it throws an
 * InvalidInputError. Any other error is rethrown unchanged. */
export function parseInput<T>(parse: () => T): { ok: true; value: T } | { ok: false; failure: InvalidInputFailure } {
  try {
    return { ok: true, value: parse() };
  } catch (err) {
    const failure = inputFailureOf(err);
    if (failure) return { ok: false, failure };
    throw err;
  }
}

/** True for the INVALID_INPUT failure shape (a narrowing helper for callers and tests). */
export function isInvalidInputFailure(value: unknown): value is InvalidInputFailure {
  const v = value as { success?: unknown; code?: unknown } | null;
  return !!v && typeof v === "object" && v.success === false && v.code === "INVALID_INPUT";
}
