import { bootstrapFirstAdminIfEmpty, isFirstAdminTestOpen, resolveAdminContext } from "./adminAccess";
import { loadRateCardConnection, type RateCardConnection } from "./rateCard";
import type { ConfigErrorCode } from "./lib/configStore";
import {
  normalizeAccountUuid,
  normalizeVaultCredentialId,
  runRateCardChain,
  skippedChainSteps,
  type RateCardChainResult,
  type RateCardFunctionErrorCode,
} from "./lib/rateCardFetch";
import { functionErrorMessage } from "./lib/rateCardFunctions";

// R2 — "Test connection": vault → token → rate-cards → current quote → key mapping, with a
// pass/fail per step. Writes no rates and stores no connection.
//
// Who may run it (server-side, by user ID):
//   - an app admin: with the values typed into the form, each one falling back to the saved
//     value when not typed;
//   - while the stored admin list is empty, any signed-in user (O1), but ONLY with values they
//     typed in (never the saved ones). A successful test then makes them the first admin
//     (bootstrapFirstAdminIfEmpty). The vault entry is read as that user, so they must be
//     able to use it: the test proves they hold the account OAuth client.
// Never returned: the client id, client secret, access token, or any successful upstream
// body. A failing vault/token/rateCard step carries a sanitised `detail` (rateCardFetch.ts).

interface TestRateCardConnectionPayload {
  accountUuid?: unknown;
  vaultCredentialId?: unknown;
}

export interface TestRateCardConnectionResult {
  ok: boolean;
  errorCode: RateCardFunctionErrorCode | null;
  message: string | null;
  /** For OUTBOUND_BLOCKED: sso.dynatrace.com or api.dynatrace.com. */
  host: string | null;
  steps: RateCardChainResult["steps"];
  /** Which of the tested values came from the saved connection (admins only). */
  usedSaved: { accountUuid: boolean; vaultCredentialId: boolean };
  /** True when this successful test made the caller the first admin. */
  bootstrapped: boolean;
  /** Set when the test passed but the first-admin write failed (the caller is not an admin). */
  bootstrapErrorCode: ConfigErrorCode | null;
}

function refusal(
  code: RateCardFunctionErrorCode,
  message?: string,
  usedSaved = { accountUuid: false, vaultCredentialId: false }
): TestRateCardConnectionResult {
  return {
    ok: false,
    errorCode: code,
    message: message ?? functionErrorMessage(code),
    host: null,
    steps: skippedChainSteps(),
    usedSaved,
    bootstrapped: false,
    bootstrapErrorCode: null,
  };
}

const typed = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

export default async function (payload: TestRateCardConnectionPayload = {}): Promise<TestRateCardConnectionResult> {
  const context = await resolveAdminContext();
  if (!context.caller) return refusal("NOT_SIGNED_IN");
  const firstAdminPath = !context.isAdmin && isFirstAdminTestOpen(context);
  if (!context.isAdmin && !firstAdminPath) return refusal("NOT_ADMIN");

  const typedUuid = typed(payload?.accountUuid);
  const typedVault = typed(payload?.vaultCredentialId);
  let accountUuid = typedUuid === null ? null : normalizeAccountUuid(typedUuid);
  let vaultCredentialId = typedVault === null ? null : normalizeVaultCredentialId(typedVault);
  if (typedUuid !== null && !accountUuid) {
    return refusal("INVALID_INPUT", "Enter the account UUID (8-4-4-4-12 hexadecimal characters).");
  }
  if (typedVault !== null && !vaultCredentialId) {
    return refusal("INVALID_INPUT", "Enter the vault credential ID (CREDENTIALS_VAULT- followed by letters and digits).");
  }

  const usedSaved = { accountUuid: false, vaultCredentialId: false };
  if (firstAdminPath) {
    if (!accountUuid || !vaultCredentialId) {
      return refusal("NOT_CONFIGURED", "Enter the account UUID and the vault credential ID to test the connection.");
    }
  } else if (!accountUuid || !vaultCredentialId) {
    let saved: RateCardConnection | null = null;
    try {
      saved = (await loadRateCardConnection()).connection;
    } catch {
      saved = null;
    }
    if (!accountUuid && saved) {
      accountUuid = saved.accountUuid;
      usedSaved.accountUuid = true;
    }
    if (!vaultCredentialId && saved) {
      vaultCredentialId = saved.vaultCredentialId;
      usedSaved.vaultCredentialId = true;
    }
    if (!accountUuid || !vaultCredentialId) return refusal("NOT_CONFIGURED", undefined, usedSaved);
  }

  const chain = await runRateCardChain({ accountUuid, vaultCredentialId });
  const result: TestRateCardConnectionResult = {
    ok: chain.ok,
    errorCode: chain.errorCode,
    message: chain.message,
    host: chain.host,
    steps: chain.steps,
    usedSaved,
    bootstrapped: false,
    bootstrapErrorCode: null,
  };

  if (chain.ok && firstAdminPath) {
    const boot = await bootstrapFirstAdminIfEmpty(context.caller.id, context.caller.email);
    if (boot.success === true) result.bootstrapped = boot.bootstrapped;
    else result.bootstrapErrorCode = boot.code;
  }
  return result;
}
