import { requireAdmin } from "./adminAccess";
import { saveRateCardConnection, type RateCardConnection } from "./rateCard";
import { configFailure, errorCodeOf, type ConfigFailure } from "./lib/configStore";
import { normalizeAccountUuid, normalizeVaultCredentialId } from "./lib/rateCardModel";

// R2 — saves the rate-card connection identifiers (account UUID + Credential Vault entry ID).
// These are identifiers, not secrets: the OAuth client id/secret stay in the vault entry and
// never pass through the browser or the store. Admin only (server-side, by user ID).

interface SetRateCardConnectionPayload {
  accountUuid?: unknown;
  vaultCredentialId?: unknown;
  /** true removes the saved connection (fetched rates stay until overwritten). */
  clear?: unknown;
}

export type SetRateCardConnectionResult = { success: true; connection: RateCardConnection | null } | ConfigFailure;

export default async function (payload: SetRateCardConnectionPayload = {}): Promise<SetRateCardConnectionResult> {
  const gate = await requireAdmin();
  if (gate.ok === false) return gate.failure;

  try {
    if (payload?.clear === true) {
      return { success: true, connection: await saveRateCardConnection(null, gate.caller.id) };
    }
    const accountUuid = normalizeAccountUuid(payload?.accountUuid);
    if (!accountUuid) {
      return configFailure("INVALID_INPUT", "Enter the account UUID (8-4-4-4-12 hexadecimal characters).");
    }
    const vaultCredentialId = normalizeVaultCredentialId(payload?.vaultCredentialId);
    if (!vaultCredentialId) {
      return configFailure("INVALID_INPUT", "Enter the vault credential ID (CREDENTIALS_VAULT- followed by letters and digits).");
    }
    return { success: true, connection: await saveRateCardConnection({ accountUuid, vaultCredentialId }, gate.caller.id) };
  } catch (error) {
    return configFailure(errorCodeOf(error));
  }
}
