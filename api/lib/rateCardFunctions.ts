import { CONFIG_ERROR_MESSAGES, type ConfigErrorCode } from "./configStore";
import {
  RATE_CARD_ERROR_MESSAGES,
  rateCardErrorMessage,
  type RateCardErrorCode,
  type RateCardFunctionErrorCode,
} from "./rateCardModel";

// R2 — shared helpers for testRateCardConnection / fetchRateCard: one message per code.

export function functionErrorMessage(code: RateCardFunctionErrorCode, host?: string | null): string {
  if (Object.hasOwn(RATE_CARD_ERROR_MESSAGES, code)) {
    return rateCardErrorMessage(code as RateCardErrorCode, host);
  }
  return CONFIG_ERROR_MESSAGES[code as ConfigErrorCode];
}
