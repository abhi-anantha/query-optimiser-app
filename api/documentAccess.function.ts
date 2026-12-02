import { checkDocumentAccess, documentAccessIdsOf, type DocumentAccessResult } from "./lib/documentAccess";
import { parseInput, type InvalidInputFailure } from "./lib/inputValidation";

// Private label (2026-11-02) — whether the viewing user can open each dashboard / notebook.
// Input `{ ids: string[] }` (at most 300 after dedupe; ids failing the document-id rules are
// left out). Output `{ access: { [id]: { status: "accessible" | "private" | "error", name? } } }`,
// `name` (from the same metadata answer) only for an accessible document.
// This function runs as the viewing user: "private" means the Document API answered 403 or
// 404 to YOU (not shared with you, or deleted). Metadata only; never the content. Names are
// display only and never sent to Davis Assist.
// See api/lib/documentAccess.ts.
// R10 bug #25: more than 300 ids answers INVALID_INPUT (api/lib/inputValidation.ts), no call.
export default async function (payload: unknown = undefined): Promise<DocumentAccessResult | InvalidInputFailure> {
  const parsed = parseInput(() => documentAccessIdsOf(payload));
  if (parsed.ok === false) return parsed.failure;
  const ids = parsed.value;
  if (ids.length === 0) return { access: {} };
  return { access: await checkDocumentAccess(ids) };
}
