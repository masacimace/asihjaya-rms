export type ClosingReportFigures = {
  sales: { amount: string; grams: string; missingWeight: number };
  buyback: { amount: string; grams: string };
  tradeIn: {
    amount: string;
    grams: string;
    missingWeight: number;
    cashPayoutAmount?: string;
    cashPayoutReturnedAmount?: string;
  };
  incoming: { amount: string; grams: string };
  atm: { amount: string; banks: { label: string; amount: string }[] };
  soldByWeight: { label: string; grams: string }[];
  reweigh: {
    grams: string;
    items: { invoice: string; sku: string; before: string; after: string; difference: string }[];
  };
  expenses: { label: string; amount: string }[];
};

export type ClosingReportSnapshot = ClosingReportFigures & {
  version: 1;
  outletName: string;
  registerName: string;
  closedBy: string;
  timezone: string;
  cashOpening: string;
  varianceReason: string | null;
};

export function closingReportHref(shiftId: string, revision?: number) {
  return `/laporan-closing/${shiftId}${revision === undefined ? "" : `?revisi=${revision}`}`;
}

const money = new Intl.NumberFormat("id-ID");

export function formatClosingMoney(amount: string) {
  return `Rp ${money.format(BigInt(amount))}`;
}

export function formatClosingGrams(grams: string) {
  return `${grams.replace(".", ",")} g`;
}
