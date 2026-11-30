import { getCashOutCategoryLabel } from "@/features/cash-movements/contracts";
import { getTradeInCashPayoutAmount } from "@/features/pos/trade-in";
import type { ClosingReportFigures } from "./contracts";

const ZERO = BigInt(0);
const THOUSAND = BigInt(1000);
const WEIGHT_GROUPS = ["30%/40%", "40% SA", "70%", "75%", "90%", "LM", "Kadar lain", "Kadar belum tercatat"];
const REPORT_BANKS = ["BCA", "MANDIRI", "BRI", "BNI"];

type SaleLine = {
  invoice: string;
  snapshot: Record<string, unknown>;
};

type PaymentLine = {
  method: string;
  provider: string | null;
  amount: string;
  metadata: Record<string, unknown>;
};

function gramsToMilligrams(value: unknown): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(String(value).trim());
  if (!match?.[1]) return null;
  const milligrams = BigInt(match[1]) * THOUSAND + BigInt((match[2] ?? "").padEnd(3, "0"));
  return milligrams > ZERO ? milligrams : null;
}

function formatGrams(value: bigint): string {
  const absolute = value < ZERO ? -value : value;
  return `${value < ZERO ? "-" : ""}${absolute / THOUSAND}.${String(absolute % THOUSAND).padStart(3, "0")}`;
}

function weightGroup(snapshot: Record<string, unknown>) {
  const category = String(snapshot.categoryName ?? "").trim().toLowerCase();
  if (snapshot.categoryCode === "PRECIOUS_METAL" || category === "logam mulia") return "LM";

  const purity = Number(snapshot.purityPercent ?? 0);
  const color = String(snapshot.color ?? "").trim().toLowerCase();
  if (purity === 40 && /^(putih|emas putih|white|white gold|sa)$/.test(color)) return "40% SA";
  if (purity === 30 || purity === 40) return "30%/40%";
  if ([70, 75, 90].includes(purity)) return `${purity}%`;
  return purity > 0 ? "Kadar lain" : "Kadar belum tercatat";
}

function bankLabel(payment: PaymentLine) {
  const profile = payment.metadata.manualPaymentProfile;
  const profileName = profile && typeof profile === "object" && "name" in profile ? profile.name : "";
  const provider = payment.provider?.trim();
  const label = (provider && !/^manual$/i.test(provider) ? provider : String(profileName ?? ""))
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
  for (const bank of REPORT_BANKS) {
    if (new RegExp(`\\b${bank}\\b`).test(label)) return bank;
  }
  return label || "Bank belum tercatat";
}

function addAmount(groups: Map<string, bigint>, label: string, amount: bigint) {
  groups.set(label, (groups.get(label) ?? ZERO) + amount);
}

export function buildClosingReportFigures(input: {
  salesAmount: string;
  saleItems: SaleLine[];
  buybackAmount: string;
  buybackItems: { weightGram: string }[];
  payments: PaymentLine[];
  cashOut: { category: string | null; categoryLabel?: string | null; amount: string }[];
  tradeInCash?: { payoutAmount: string; returnedAmount: string };
}): ClosingReportFigures {
  const groupedWeight = new Map<string, bigint>();
  const banks = new Map<string, bigint>(REPORT_BANKS.map((bank) => [bank, ZERO]));
  const expenses = new Map<string, { label: string; amount: bigint }>();
  const reweighItems: ClosingReportFigures["reweigh"]["items"] = [];
  let salesWeight = ZERO;
  let salesMissingWeight = 0;
  let reweighWeight = ZERO;
  let atmAmount = ZERO;
  let tradeInAmount = ZERO;
  let tradeInWeight = ZERO;
  let tradeInMissingWeight = 0;

  for (const { invoice, snapshot } of input.saleItems) {
    const before = gramsToMilligrams(snapshot.storedWeightGram);
    const measured = gramsToMilligrams(snapshot.weightGram);
    const weight = measured ?? before;
    if (weight === null) {
      salesMissingWeight++;
      continue;
    }
    salesWeight += weight;
    addAmount(groupedWeight, weightGroup(snapshot), weight);

    if (before !== null && measured !== null && measured !== before) {
      const difference = measured - before;
      reweighWeight += difference;
      reweighItems.push({
        invoice,
        sku: String(snapshot.sku ?? snapshot.itemDisplayName ?? "–"),
        before: formatGrams(before),
        after: formatGrams(measured),
        difference: formatGrams(difference),
      });
    }
  }

  for (const payment of input.payments) {
    const amount = BigInt(payment.amount);
    if (payment.method === "trade_in") {
      tradeInAmount += amount + BigInt(getTradeInCashPayoutAmount(payment.amount, payment.metadata.tradeInValueAmount));
      const weight = gramsToMilligrams(payment.metadata.tradeInWeightGram);
      if (weight === null) tradeInMissingWeight++;
      else tradeInWeight += weight;
    } else if (["bank_transfer", "debit_card", "credit_card"].includes(payment.method)) {
      atmAmount += amount;
      addAmount(banks, bankLabel(payment), amount);
    }
  }

  for (const movement of input.cashOut) {
    const label = getCashOutCategoryLabel(movement.category, movement.categoryLabel);
    const key = label.toLocaleLowerCase("id-ID");
    const existing = expenses.get(key);
    expenses.set(key, {
      label: existing?.label ?? label,
      amount: (existing?.amount ?? ZERO) + BigInt(movement.amount),
    });
  }

  const buybackAmount = BigInt(input.buybackAmount);
  const buybackWeight = input.buybackItems.reduce(
    (total, item) => total + (gramsToMilligrams(item.weightGram) ?? ZERO),
    ZERO,
  );

  return {
    sales: { amount: input.salesAmount, grams: formatGrams(salesWeight), missingWeight: salesMissingWeight },
    buyback: { amount: input.buybackAmount, grams: formatGrams(buybackWeight) },
    tradeIn: {
      amount: String(tradeInAmount),
      grams: formatGrams(tradeInWeight),
      missingWeight: tradeInMissingWeight,
      ...(input.tradeInCash?.payoutAmount && input.tradeInCash.payoutAmount !== "0"
        ? { cashPayoutAmount: input.tradeInCash.payoutAmount } : {}),
      ...(input.tradeInCash?.returnedAmount && input.tradeInCash.returnedAmount !== "0"
        ? { cashPayoutReturnedAmount: input.tradeInCash.returnedAmount } : {}),
    },
    incoming: { amount: String(buybackAmount + tradeInAmount), grams: formatGrams(buybackWeight + tradeInWeight) },
    atm: {
      amount: String(atmAmount),
      banks: Array.from(banks, ([label, amount]) => ({ label, amount: String(amount) })),
    },
    soldByWeight: WEIGHT_GROUPS
      .filter((label) => groupedWeight.has(label) || !label.startsWith("Kadar "))
      .map((label) => ({ label, grams: formatGrams(groupedWeight.get(label) ?? ZERO) })),
    reweigh: { grams: formatGrams(reweighWeight), items: reweighItems },
    expenses: Array.from(expenses.values(), ({ label, amount }) => ({ label, amount: String(amount) }))
      .sort((left, right) => left.label.localeCompare(right.label, "id")),
  };
}
