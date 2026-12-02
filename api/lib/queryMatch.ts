// Phase 26c — API-side mirror of ui/app/lib/queryMatch.ts's normalizeQueryText, kept as
// a separate copy rather than a shared import (same runtime/tsconfig-split convention
// already used throughout this app for api/lib/documentId.ts vs ui/app/lib/documentId.ts
// — the UI bundle and the App Function sandbox are different runtimes). Used here to
// consolidate Asset Workspace query evidence by normalised pattern (Part C) — the SAME
// normalisation already used by True Duplicate detection, so a query counted as "the
// same pattern" here matches what the rest of this app already considers one query.
export function normalizeQueryText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[0-9]+/g, "?")
    .replace(/\r\n/g, " ")
    .replace(/\r/g, " ")
    .replace(/\n/g, " ")
    .replace(/\t/g, " ")
    .replace(/ +/g, " ")
    .trim();
}
