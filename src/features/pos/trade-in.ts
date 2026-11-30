export const TRADE_IN_PAYOUT_REFERENCE = "trade_in_payout";
export const TRADE_IN_PAYOUT_REVERSAL_REFERENCE = "trade_in_payout_reversal";

export function getTradeInCashPayoutAmount(
  appliedAmount: string | number,
  valueAmount: unknown,
): number {
  if (typeof valueAmount !== "number" && typeof valueAmount !== "string") {
    return 0;
  }

  const applied = Number(appliedAmount);
  const value = Number(valueAmount);

  return Number.isSafeInteger(applied) && applied > 0 &&
    Number.isSafeInteger(value) && value > applied
    ? value - applied
    : 0;
}
