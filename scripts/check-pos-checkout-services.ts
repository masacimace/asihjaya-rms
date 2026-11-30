import assert from "node:assert/strict";

import {
  checkoutFailure,
  checkoutProcessing,
  checkoutSuccess,
} from "@/features/pos/checkout/action-results";
import {
  allocateLineDiscounts,
  createPosCartFingerprint,
  getDiscountPercent,
} from "@/features/pos/checkout/calculations";
import { CheckoutValidationError } from "@/features/pos/checkout/errors";
import {
  getPaymentProvider,
  isManualPaymentMethod,
} from "@/features/pos/checkout/payment-methods";
import { normalizeCheckoutPayments } from "@/features/pos/checkout/payment-normalization";

const firstFingerprint = createPosCartFingerprint({
  outletId: "outlet-1",
  itemIds: ["item-b", "item-a"],
  subtotalAmount: 2_000_000,
  discountAmount: 100_000,
});
const secondFingerprint = createPosCartFingerprint({
  outletId: "outlet-1",
  itemIds: ["item-a", "item-b"],
  subtotalAmount: 2_000_000,
  discountAmount: 100_000,
});

assert.equal(firstFingerprint, secondFingerprint);
assert.equal(getDiscountPercent(100_000, 2_000_000), 5);
assert.equal(getDiscountPercent(100_000, 0), 0);

const allocatedDiscounts = allocateLineDiscounts({
  itemAmounts: [500_000, 750_000, 750_000],
  discountAmount: 100_000,
});
assert.equal(
  allocatedDiscounts.reduce((total, amount) => total + amount, 0),
  100_000,
);
assert.deepEqual(
  allocateLineDiscounts({ itemAmounts: [100, 200], discountAmount: 0 }),
  [0, 0],
);

assert.equal(isManualPaymentMethod("cash"), true);
assert.equal(isManualPaymentMethod("trade_in"), true);
const tradeIn = normalizeCheckoutPayments({
  submittedPayments: [{ method: "trade_in", amount: 2_000_000, note: "Barang lama pelanggan" }],
  paymentProfilesById: new Map(),
})[0]!;
assert.equal(tradeIn.method, "trade_in");
assert.equal(tradeIn.amount, 2_000_000);
assert.equal(tradeIn.manualPaymentProfileId, null);
assert.equal(tradeIn.receivedAmount, null);
assert.equal(tradeIn.changeAmount, 0);
assert.equal(tradeIn.tradeInWeightGram, undefined);
assert.equal(normalizeCheckoutPayments({
  submittedPayments: [{ method: "trade_in", amount: 2_000_000, tradeInWeightGram: "4,25" }],
  paymentProfilesById: new Map(),
})[0]?.tradeInWeightGram, "4.250");
assert.equal(normalizeCheckoutPayments({
  submittedPayments: [{ method: "trade_in", amount: 1_149_500, tradeInValueAmount: 1_495_003 }],
  paymentProfilesById: new Map(),
})[0]?.tradeInValueAmount, 1_495_003);
for (const invalid of [
  { method: "trade_in" as const, amount: 0 },
  { method: "trade_in" as const, amount: -1 },
  { method: "trade_in" as const, amount: 2_000_000, receivedAmount: 2_000_000 },
  { method: "trade_in" as const, amount: 2_000_000, changeAmount: 100 },
  { method: "trade_in" as const, amount: 2_000_000, tradeInWeightGram: "0" },
  { method: "trade_in" as const, amount: 2_000_000, tradeInWeightGram: "0.0009" },
  { method: "trade_in" as const, amount: 2_000_000, tradeInValueAmount: 1_000_000 },
  { method: "cash" as const, amount: 2_000_000, receivedAmount: 2_000_000, tradeInValueAmount: 3_000_000 },
]) {
  assert.throws(() => normalizeCheckoutPayments({ submittedPayments: [invalid], paymentProfilesById: new Map() }), CheckoutValidationError);
}
assert.equal(isManualPaymentMethod("transfer"), false);
assert.equal(getPaymentProvider({ method: "cash", provider: null }), "cash");
assert.equal(
  getPaymentProvider({ method: "debit_card", provider: null }),
  "manual",
);
assert.equal(
  getPaymentProvider({ method: "bank_transfer", provider: "BCA" }),
  "BCA",
);

const normalizedCash = normalizeCheckoutPayments({
  submittedPayments: [
    {
      method: "cash",
      amount: 900_000,
      receivedAmount: 1_000_000,
      changeAmount: 100_000,
      note: "Tunai",
    },
  ],
  paymentProfilesById: new Map(),
});

assert.deepEqual(normalizedCash, [
  {
    method: "cash",
    amount: 900_000,
    receivedAmount: 1_000_000,
    changeAmount: 100_000,
    provider: null,
    reference: null,
    note: "Tunai",
    verificationSource: null,
    providerPaidAt: null,
    providerPaidAtIso: null,
    evidenceKey: null,
    manualPaymentProfileId: null,
    manualPaymentProfileName: null,
    manualPaymentProfileCode: null,
    manualPaymentProfileRegisterId: null,
    verificationDetails: {},
    normalizedProvider: null,
    normalizedReference: null,
  },
]);

assert.throws(
  () =>
    normalizeCheckoutPayments({
      submittedPayments: [
        {
          method: "cash",
          amount: 900_000,
          receivedAmount: 1_000_000,
          changeAmount: 0,
        },
      ],
      paymentProfilesById: new Map(),
    }),
  (error: unknown) =>
    error instanceof CheckoutValidationError &&
    error.message ===
      "Cash: nominal kembalian tidak sesuai dengan uang diterima.",
);

assert.deepEqual(checkoutFailure("Tidak valid", { payments: "Periksa" }), {
  status: "error",
  message: "Tidak valid",
  code: "validation_error",
  fieldErrors: { payments: "Periksa" },
});

const processing = checkoutProcessing("checkout-key", "Masih diproses");
if (processing.status !== "processing") {
  throw new Error(`Expected processing result, received ${processing.status}.`);
}

assert.equal(processing.message, "Masih diproses");
assert.equal(processing.idempotencyKey, "checkout-key");
assert.ok(processing.retryAfterMs > 0);

const success = checkoutSuccess({
  message: "Berhasil",
  sale: {
    id: "sale-1",
    invoiceNumber: "AJ-001",
    totalAmount: "900000",
    receiptCertificateJobId: null,
  },
  recovery: "created",
});
assert.equal(success.status, "success");



console.log("POS checkout service boundary checks passed.");
