import {
  appSettingsObjectsClient,
  isConflictingResource,
  type AppSettingsObjectsList,
} from "@dynatrace-sdk/client-app-settings-v2";
import { documentsClient } from "@dynatrace-sdk/client-document";
import { resolveCurrentUser, type CurrentUser } from "./currentUser";

// R1 — shared config storage (Redesign Build Plan, PHASE R1).
//
// The admin list, rate card and app settings used to be three private Document-service
// documents, visible only to their owner (finding F1). They now live in App Settings v2:
// one `multiObject: false` schema each under settings/schemas/, with
// `ownerBasedAccessControl: false`, so every app user reads the same object.
//
// Writes: this file holds the ONLY two store-write calls in the app (`writeConfig` below).
// `writeConfig` is called only by the admin-gated set* functions (through
// api/rateCard.ts, api/appSettings.ts, api/adminAccess.ts) and by the one-time migration
// in `loadConfig`. App functions run as the calling user, so tenant IAM must also grant
// that user `app-settings:objects:write` for this app; a 403 maps to IAM_WRITE_MISSING.
//
// Concurrency: every update passes the version read before it (optimistic locking). A
// changed version fails with ConflictingResource, mapped to CONFLICT ("reload and retry").

export const CONFIG_SCHEMA_IDS = {
  rateCard: "rate-card",
  adminAccess: "admin-access",
  appSettings: "app-settings",
} as const;
export type ConfigSchemaId = (typeof CONFIG_SCHEMA_IDS)[keyof typeof CONFIG_SCHEMA_IDS];

/** Every error a config read/write function may return. Never internal detail. */
export type ConfigErrorCode =
  | "NOT_SIGNED_IN"
  | "NOT_ADMIN"
  | "LAST_ADMIN"
  | "INVALID_INPUT"
  | "CONFLICT"
  | "IAM_WRITE_MISSING"
  | "STORE_UNAVAILABLE";

export const CONFIG_ERROR_MESSAGES: Record<ConfigErrorCode, string> = {
  NOT_SIGNED_IN: "Your user ID couldn't be verified, so this change was refused.",
  NOT_ADMIN: "Only app admins can make this change.",
  LAST_ADMIN: "You can't remove the last admin. Add another admin first.",
  INVALID_INPUT: "The value entered isn't valid.",
  CONFLICT: "Someone else changed this at the same time. Reload and try again.",
  IAM_WRITE_MISSING:
    'You are an app admin, but saving also needs the IAM permission app-settings:objects:write for shared:app-id = "my.query.optimiser". Ask your Dynatrace administrator to grant it.',
  STORE_UNAVAILABLE: "The shared settings couldn't be saved or read right now. Please try again.",
};

export interface ConfigFailure {
  success: false;
  code: ConfigErrorCode;
  message: string;
}

export function configFailure(code: ConfigErrorCode, message?: string): ConfigFailure {
  return { success: false, code, message: message ?? CONFIG_ERROR_MESSAGES[code] };
}

export class ConfigStoreError extends Error {
  readonly code: ConfigErrorCode;
  /** The underlying SDK error and the SDK call, when known (R2 failure detail; never logged here). */
  readonly upstream?: { error: unknown; operation: string };
  constructor(code: ConfigErrorCode, upstream?: { error: unknown; operation: string }) {
    super(code);
    this.name = "ConfigStoreError";
    this.code = code;
    if (upstream) this.upstream = upstream;
  }
}

export function errorCodeOf(error: unknown): ConfigErrorCode {
  return error instanceof ConfigStoreError ? error.code : "STORE_UNAVAILABLE";
}

export interface StoredConfig<T> {
  objectId: string;
  /** Optimistic-locking version from the read; passed back on the next update. */
  version: string;
  value: T;
}

function httpStatusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const e = error as {
    response?: { status?: unknown };
    body?: { error?: { code?: unknown } };
    code?: unknown;
  };
  for (const candidate of [e.response?.status, e.body?.error?.code, e.code]) {
    if (typeof candidate === "number" && Number.isFinite(candidate)) return candidate;
  }
  return null;
}

/** Maps an App Settings write failure to an enumerated code (never the raw error). */
export function mapStoreWriteError(error: unknown): ConfigErrorCode {
  if (error instanceof ConfigStoreError) return error.code;
  const status = httpStatusOf(error);
  if (isConflictingResource(error) || status === 409) return "CONFLICT";
  if (status === 403) return "IAM_WRITE_MISSING";
  return "STORE_UNAVAILABLE";
}

/**
 * Reads the single persisted object of a schema. Returns null when nothing is persisted.
 * Throws a ConfigStoreError with code STORE_UNAVAILABLE when the store can't be read (schema not
 * deployed yet, app scope missing on a dev server started before R1, outage, or an
 * incomplete list response): "can't read" must never be mistaken for "empty", because an
 * empty admin list opens the bootstrap path.
 */
export async function readConfig<T>(schemaId: ConfigSchemaId): Promise<StoredConfig<T> | null> {
  let list: AppSettingsObjectsList;
  try {
    list = await appSettingsObjectsClient.getAppSettingsObjects({ schemaId, addFields: "value", pageSize: 1 });
  } catch {
    throw new ConfigStoreError("STORE_UNAVAILABLE");
  }
  const item = list?.items?.[0];
  if (!item) {
    if (list?.error) throw new ConfigStoreError("STORE_UNAVAILABLE");
    return null;
  }
  if (typeof item.objectId !== "string" || typeof item.version !== "string") {
    throw new ConfigStoreError("STORE_UNAVAILABLE");
  }
  return { objectId: item.objectId, version: item.version, value: (item.value ?? {}) as T };
}

/**
 * The only store write in the app. Creates the object when `current` is null (first
 * write), otherwise updates it with `current.version` as the optimistic-locking version.
 * Throws ConfigStoreError with CONFLICT / IAM_WRITE_MISSING / STORE_UNAVAILABLE.
 */
export async function writeConfig(
  schemaId: ConfigSchemaId,
  value: Record<string, unknown>,
  current: StoredConfig<unknown> | null
): Promise<void> {
  try {
    if (!current) {
      await appSettingsObjectsClient.postAppSettingsObject({ body: { schemaId, value } });
    } else {
      await appSettingsObjectsClient.putAppSettingsObjectByObjectId({
        objectId: current.objectId,
        optimisticLockingVersion: current.version,
        body: { value },
      });
    }
  } catch (error) {
    const code = mapStoreWriteError(error);
    const upstream: { error: unknown; operation: string } = {
      error: error as unknown,
      operation: current
        ? "appSettingsObjectsClient.putAppSettingsObjectByObjectId"
        : "appSettingsObjectsClient.postAppSettingsObject",
    };
    // A create can also lose a race to another first write (multiObject: false allows one
    // object). Whatever status that returns, report it as CONFLICT when an object now exists.
    if (!current && code === "STORE_UNAVAILABLE") {
      let now: StoredConfig<unknown> | null = null;
      try {
        now = await readConfig<unknown>(schemaId);
      } catch {
        now = null;
      }
      if (now) throw new ConfigStoreError("CONFLICT", upstream);
    }
    throw new ConfigStoreError(code, upstream);
  }
}

// ---------------------------------------------------------------------------------------
// Legacy documents (read-only). The three private documents stay in place (no deletes) and
// are read only for the one-time migration below, or as a read-only fallback while the
// store can't be read at all.

async function binaryToString(input: unknown): Promise<string> {
  if (!input) return "";
  if (typeof input === "string") return input;
  if (
    typeof input === "object" &&
    input !== null &&
    "get" in input &&
    typeof (input as { get?: unknown }).get === "function"
  ) {
    try {
      return await (input as { get: (type: "text") => Promise<string> }).get("text");
    } catch {
      return "";
    }
  }
  if (input instanceof Uint8Array) return new TextDecoder().decode(input);
  if (Array.isArray(input)) return new TextDecoder().decode(new Uint8Array(input));
  return "";
}

export interface LegacyDocument {
  id: string;
  owner: string | null;
  content: unknown;
}

/** Reads one of the old config documents by its fixed ID; null when not visible/unreadable. */
export async function readLegacyDocument(id: string): Promise<LegacyDocument | null> {
  try {
    const metadata = await documentsClient.getDocumentMetadata({ id });
    const loaded = await documentsClient.getDocument({ id });
    const text = await binaryToString(loaded?.content);
    return {
      id: metadata?.id ?? id,
      owner: typeof metadata?.owner === "string" ? metadata.owner : null,
      content: JSON.parse(text || "{}") as unknown,
    };
  } catch {
    return null;
  }
}

export type LoadedConfig<T> =
  /** The store holds the object. */
  | { status: "stored"; stored: StoredConfig<T>; value: T }
  /** The store is readable and holds nothing (and no migration applied). */
  | { status: "empty"; stored: null; value: null }
  /** Old-document values served read-only: the store is readable but the migration write
   * was refused (`storeReadable: true`, e.g. the owner lacks IAM write), or the store
   * can't be read at all (`storeReadable: false`). */
  | { status: "legacy"; stored: null; value: T; storeReadable: boolean }
  /** The store can't be read and no old document is visible to this caller. */
  | { status: "unavailable"; stored: null; value: null };

export interface LoadConfigOptions<T> {
  schemaId: ConfigSchemaId;
  /** Fixed ID of the old private document this schema replaces. */
  legacyDocumentId: string;
  /** Converts the old document's parsed content to the new value; null = nothing to migrate.
   * Must keep every value identical. */
  fromLegacy: (content: unknown, owner: CurrentUser, legacyId: string) => T | null;
}

/**
 * Reads a config object, running the one-time migration when needed:
 *
 * - Store holds the object → use it (migration skipped: idempotent).
 * - Store empty → if the caller is the OWNER of the old private document
 *   (`metadata.owner === caller id`, document read by its fixed ID only), convert it and
 *   create the object, then re-read. The old document is left in place. If the create is
 *   refused (IAM write missing, or another caller's migration won the race), re-read; if
 *   still empty, serve the old values read-only to this owner.
 * - Store unreadable → serve the old document read-only when this caller can see it
 *   (keeps pre-R1 behaviour on a dev server without the new scope/schemas); never writes.
 */
export async function loadConfig<T>(options: LoadConfigOptions<T>): Promise<LoadedConfig<T>> {
  const { schemaId, legacyDocumentId, fromLegacy } = options;
  const caller = resolveCurrentUser();

  let stored: StoredConfig<T> | null;
  try {
    stored = await readConfig<T>(schemaId);
  } catch {
    const legacy = caller ? await readLegacyDocument(legacyDocumentId) : null;
    const value = legacy && caller && legacy.owner === caller.id ? fromLegacy(legacy.content, caller, legacy.id) : null;
    return value
      ? { status: "legacy", stored: null, value, storeReadable: false }
      : { status: "unavailable", stored: null, value: null };
  }
  if (stored) return { status: "stored", stored, value: stored.value };

  if (!caller) return { status: "empty", stored: null, value: null };
  const legacy = await readLegacyDocument(legacyDocumentId);
  if (!legacy || legacy.owner !== caller.id) return { status: "empty", stored: null, value: null };
  const migrated = fromLegacy(legacy.content, caller, legacy.id);
  if (!migrated) return { status: "empty", stored: null, value: null };

  try {
    await writeConfig(schemaId, migrated as Record<string, unknown>, null);
  } catch {
    // Refused or lost the race: the re-read below decides.
  }
  let after: StoredConfig<T> | null = null;
  try {
    after = await readConfig<T>(schemaId);
  } catch {
    after = null;
  }
  if (after) return { status: "stored", stored: after, value: after.value };
  return { status: "legacy", stored: null, value: migrated, storeReadable: true };
}

/** True when a write may be attempted (the store itself is readable). */
export function isStoreWritable(loaded: LoadedConfig<unknown>): boolean {
  return loaded.status === "stored" || loaded.status === "empty" || (loaded.status === "legacy" && loaded.storeReadable);
}
