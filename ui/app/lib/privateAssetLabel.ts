// Document labels in the new view (2026-11-02, user), from api/documentAccess (Document API
// metadata, run as the viewing user):
// - private (403 / 404 to this user): "Private Dashboard 80e5cbcb…" / "Private Notebook …";
// - accessible with a name: "<name> Dashboard" / "<name> Notebook" (the type word is not
//   added again when the name already ends with it, e.g. "K8s Dashboard"). The user lifted
//   the "no name resolution" rule for accessible documents only; names come from metadata
//   only and are display only: never sent to Davis Assist, never used to filter;
// - unchecked, pending, failed, or no name: the existing id label.
// Assets that are not a document (App, Query API / Integration, Workflow, Davis, document
// residuals) are never relabelled. Filters, facet values, ids and links keep the asset id.

/** UI copy of api/lib/documentAccess.ts DocumentAccessStatus / DocumentAccessEntry. */
export type DocumentAccessStatus = "accessible" | "private" | "error";
export interface DocumentAccessEntry {
  status: DocumentAccessStatus;
  name?: string;
}

/** The session's answers that change a label (useDocumentAccess). */
export interface DocumentLabels {
  /** Ids the viewer verifiably cannot open. */
  privateIds: ReadonlySet<string>;
  /** Names of accessible documents, by id. */
  names: ReadonlyMap<string, string>;
}

export const PRIVATE_DOCUMENT_TOOLTIP = "You don't have access to this document (not shared with you, or deleted).";

const DOCUMENT_ASSET_TYPES: ReadonlySet<string> = new Set(["Dashboard", "Notebook"]);
const SHORT_ID_LENGTH = 8;

interface DocumentRef {
  assetType: string;
  documentId: string;
}

function isDocument(row: DocumentRef): boolean {
  return Boolean(row.documentId) && DOCUMENT_ASSET_TYPES.has(row.assetType);
}

/** True only for a Dashboard / Notebook the check found private. `labels` undefined (the
 * classic view) is never private. */
export function isPrivateDocument(row: DocumentRef, labels: DocumentLabels | undefined): boolean {
  return Boolean(labels && isDocument(row) && labels.privateIds.has(row.documentId));
}

/** "80e5cbcb…": the first 8 characters and "…" (an id of 8 or fewer characters in full). */
export function shortDocumentId(documentId: string): string {
  return documentId.length > SHORT_ID_LENGTH ? `${documentId.slice(0, SHORT_ID_LENGTH)}…` : documentId;
}

/** "Private Dashboard 80e5cbcb…". */
export function privateDocumentLabel(row: DocumentRef): string {
  return `Private ${row.assetType} ${shortDocumentId(row.documentId)}`;
}

/** "Private Dashboard <full id>" (the hover title). */
export function privateDocumentFullLabel(row: DocumentRef): string {
  return `Private ${row.assetType} ${row.documentId}`;
}

/** The hover title of a Private label: the full id and why. */
export function privateDocumentTitle(row: DocumentRef): string {
  return `${privateDocumentFullLabel(row)}. ${PRIVATE_DOCUMENT_TOOLTIP}`;
}

/** "<name> Dashboard", or the name alone when it already ends with the type word. */
export function namedDocumentLabel(name: string, assetType: string): string {
  return new RegExp(`\\b${assetType}$`, "i").test(name) ? name : `${name} ${assetType}`;
}

/** The named label of an accessible document with a name; undefined otherwise. */
export function documentNameLabel(row: DocumentRef, labels: DocumentLabels | undefined): string | undefined {
  if (!labels || !isDocument(row) || labels.privateIds.has(row.documentId)) return undefined;
  const name = labels.names.get(row.documentId);
  return name ? namedDocumentLabel(name, row.assetType) : undefined;
}

/** What the view shows: the Private label, the named label, else `label` unchanged. */
export function assetDisplayLabel(row: DocumentRef, label: string, labels: DocumentLabels | undefined): string {
  if (isPrivateDocument(row, labels)) return privateDocumentLabel(row);
  return documentNameLabel(row, labels) ?? label;
}

/** The hover title: private → full id and why; named → full name and id; else undefined. */
export function assetDisplayTitle(row: DocumentRef, labels: DocumentLabels | undefined): string | undefined {
  if (isPrivateDocument(row, labels)) return privateDocumentTitle(row);
  const named = documentNameLabel(row, labels);
  return named ? `${named} (${row.documentId})` : undefined;
}

/** The distinct document ids of Dashboard / Notebook rows, for useDocumentAccess. */
export function documentIdsOf(rows: ReadonlyArray<DocumentRef>): string[] {
  const ids = new Set<string>();
  for (const row of rows) if (isDocument(row)) ids.add(row.documentId);
  return [...ids].sort();
}
