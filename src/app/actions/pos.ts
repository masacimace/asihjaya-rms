"use server";

import { randomUUID } from "node:crypto";

import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { db } from "@/db";
import {
  auditLogs,
  cashMovements,
  customerDepositLedger,
  customers,
  hardwareAgents,
  inventoryMovements,
  manualPaymentProfiles,
  outlets,
  payments,
  posHeldCartItems,
  posHeldCarts,
  productCategories,
  productItems,
  productMasters,
  registers,
  saleItems,
  sales,
  shifts,
  users,
} from "@/db/schema";
import {
  type PosCheckoutActionResult,
  type PosBasePriceSource,
  type PosCartPricingInput,
  type PosCartPricingRefreshResult,
  type PosCheckoutPayload,
  type PosCatalogCursor,
  type PosCatalogPageActionResult,
  type PosHeldCartActionResult,
  type PosHeldCartItem,
  type PosHeldCartSummary,
  type PosHoldCartPayload,
  type PosCustomerSearchActionResult,
  type PosPriceSource,
  type PosQuickCustomerActionResult,
  type PosQuickCustomerPayload,
  type PosScanLookupResult,
  type PosShiftActionState,
} from "@/features/pos/contracts";
import {
  getPosCustomerPhoneVariants,
  normalizePosCustomerPhone,
} from "@/features/pos/customer-state";
import {
  claimPosCheckoutAttempt,
  getPosCheckoutAttemptByKey,
  markPosCheckoutAttemptCompleted,
  markPosCheckoutAttemptFailed,
} from "@/features/pos/checkout-attempt-service";
import {
  getPosCheckoutRecoveryStatus,
  getPosCheckoutSaleResult,
} from "@/features/pos/checkout-recovery";
import { isValidPosCheckoutIdempotencyKey } from "@/features/pos/checkout-fingerprint";
import { closingReportHref } from "@/features/closing-reports/contracts";
import { reconcileCheckoutFinancials } from "@/features/pos/checkout-financials";
import {
  checkoutFailure,
  checkoutProcessing,
  checkoutSuccess,
} from "@/features/pos/checkout/action-results";
import {
  formatServerCurrency,
  generateInvoiceNumber,
} from "@/features/pos/checkout/calculations";
import { CheckoutValidationError } from "@/features/pos/checkout/errors";
import {
  getPaymentProvider,
  manualPaymentMethodLabels,
} from "@/features/pos/checkout/payment-methods";
import {
  normalizeCheckoutPayments,
  type CheckoutPaymentProfile,
} from "@/features/pos/checkout/payment-normalization";
import type { NormalizedCheckoutPayment } from "@/features/pos/checkout/types";
import { claimProductItemsForSale } from "@/features/pos/inventory-sale-claim";
import {
  normalizePosCartPricingInputs,
  PosTransactionPricingError,
  resolvePosTransactionPricing,
} from "@/features/pos/transaction-pricing-server";
import {
  DEFAULT_POS_REGISTER_MISSING_MESSAGE,
  DEFAULT_POS_REGISTER_SHIFT_MESSAGE,
  getDefaultPosRegisterCondition,
} from "@/features/pos/context";
import {
  getPosCatalogPage,
  getPosCustomerOptions,
  lookupPosItemByScanValue,
} from "@/features/pos/queries";
import { lockCustomerDepositBalance } from "@/features/customers/deposit-balance-lock";
import { getTradeInCashPayoutAmount, TRADE_IN_PAYOUT_REFERENCE } from "@/features/pos/trade-in";
import { getClientIp } from "@/lib/http/client-ip";
import {
  getBusinessCompactDate,
  getBusinessDateKey,
} from "@/lib/time/business-time";
import {
  publishSaleCompletedNotificationInTransaction,
  publishSaleRecoveryNotification,
  publishSaleRecoveryNotificationInTransaction,
} from "@/features/notifications/sales";
import { hasPermission, requirePermission, type AuthContext } from "@/lib/auth/session";
import { isPostgresUniqueViolation } from "@/lib/db/postgres-errors";
import { getOutletReceiptPrintMode } from "@/features/hardware/receipt-print-settings";
import { RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1 } from "@/features/sales/documents/receipt-document-profiles";
import { buildReceiptDocumentPayloadV2 } from "@/lib/hardware/job-payload-contracts-v2";
import {
  createHardwareJobV2,
  createHardwareJobV2InTransaction,
} from "@/lib/hardware/job-producer-v2";
import {
  closeShiftWithReconciliation,
  parseShiftClosingActualCash,
  ShiftClosingError,
} from "@/lib/shifts/shift-closing";
import { finishPosShift, PosShiftFinishError } from "@/lib/shifts/pos-shift-finish";
import {
  reopenClosedShift,
  ShiftReopenError,
} from "@/lib/shifts/shift-reopen";
import { enqueueTelegramOpeningNotification } from "@/server/integrations/telegram/telegram-opening-service";
import { getTelegramRuntimeOutboxConfig } from "@/server/integrations/telegram/telegram-runtime-config";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POS_TRANSACTIONS_PATH = "/pos/transaksi";
const POS_CUSTOMERS_PATH = "/pos/pelanggan";
const POS_HELD_CARTS_PATH = "/pos/ditahan";
const HARDWARE_AGENT_ONLINE_WINDOW_MS = 90 * 1000;
const HARDWARE_AGENT_STALE_WINDOW_MS = 5 * 60 * 1000;

function failure(
  message: string,
  fieldErrors?: Record<string, string>,
): PosShiftActionState {
  return {
    status: "error",
    message,
    fieldErrors,
  };
}

function success(message: string): PosShiftActionState {
  return {
    status: "success",
    message,
  };
}

function getSafePosTransactionsReturnTo(value: string) {
  const trimmedValue = value.trim();

  if (
    !trimmedValue ||
    trimmedValue.includes("\n") ||
    trimmedValue.includes("\r") ||
    !trimmedValue.startsWith(POS_TRANSACTIONS_PATH)
  ) {
    return POS_TRANSACTIONS_PATH;
  }

  return trimmedValue.slice(0, 500);
}

function redirectPosTransactionsWithFeedback({
  returnTo,
  type,
  message,
}: {
  returnTo: string;
  type: "success" | "error" | "info";
  message: string;
}): never {
  const safeReturnTo = getSafePosTransactionsReturnTo(returnTo);
  const queryStartIndex = safeReturnTo.indexOf("?");
  const path =
    queryStartIndex >= 0
      ? safeReturnTo.slice(0, queryStartIndex)
      : safeReturnTo;
  const search =
    queryStartIndex >= 0 ? safeReturnTo.slice(queryStartIndex + 1) : "";
  const params = new URLSearchParams(search);

  params.set("feedbackType", type);
  params.set("feedbackMessage", message);

  redirect(`${path}?${params.toString()}`);
}

function getSafePosCustomersReturnTo(value: string) {
  const trimmedValue = value.trim();

  if (
    !trimmedValue ||
    trimmedValue.includes("\n") ||
    trimmedValue.includes("\r") ||
    !trimmedValue.startsWith(POS_CUSTOMERS_PATH)
  ) {
    return POS_CUSTOMERS_PATH;
  }

  return trimmedValue.slice(0, 2048);
}

function redirectPosCustomersWithFeedback({
  returnTo,
  type,
  message,
}: {
  returnTo: string;
  type: "success" | "error" | "info";
  message: string;
}): never {
  const safeReturnTo = getSafePosCustomersReturnTo(returnTo);
  const queryStartIndex = safeReturnTo.indexOf("?");
  const path =
    queryStartIndex >= 0
      ? safeReturnTo.slice(0, queryStartIndex)
      : safeReturnTo;
  const search =
    queryStartIndex >= 0 ? safeReturnTo.slice(queryStartIndex + 1) : "";
  const params = new URLSearchParams(search);

  params.set("feedbackType", type);
  params.set("feedbackMessage", message);

  redirect(`${path}?${params.toString()}`);
}

function getHardwareAgentQueueState(
  agents: Array<{
    status: "online" | "offline" | "disabled";
    lastSeenAt: Date | null;
  }>,
  now: Date,
) {
  const activeAgents = agents.filter((agent) => agent.status !== "disabled");

  if (activeAgents.length === 0) {
    return "not_configured" as const;
  }

  if (
    activeAgents.some(
      (agent) =>
        agent.status === "online" &&
        agent.lastSeenAt &&
        now.getTime() - agent.lastSeenAt.getTime() <=
          HARDWARE_AGENT_ONLINE_WINDOW_MS,
    )
  ) {
    return "online" as const;
  }

  if (
    activeAgents.some(
      (agent) =>
        agent.lastSeenAt &&
        now.getTime() - agent.lastSeenAt.getTime() <=
          HARDWARE_AGENT_STALE_WINDOW_MS,
    )
  ) {
    return "stale" as const;
  }

  return "offline" as const;
}

function getReprintQueuedMessage({
  invoiceNumber,
  duplicate,
  queueState,
}: {
  invoiceNumber: string;
  duplicate: boolean;
  queueState: "online" | "stale" | "offline";
}) {
  if (duplicate) {
    return `Job cetak ulang invoice ${invoiceNumber} masih aktif di antrean. Cek statusnya di bagian Dokumen & Print Job.`;
  }

  if (queueState === "online") {
    return `Job cetak ulang invoice ${invoiceNumber} sudah masuk antrean printer.`;
  }

  if (queueState === "stale") {
    return `Job cetak ulang invoice ${invoiceNumber} sudah masuk antrean, tetapi Hardware Hub terakhir terlihat beberapa menit lalu. Cek Mini PC jika belum tercetak.`;
  }

  return `Job cetak ulang invoice ${invoiceNumber} sudah masuk antrean, tetapi Hardware Hub sedang offline. Nyalakan Mini PC Hardware Hub agar job diproses.`;
}

function getSystemErrorMessage(error: unknown) {
  if (error instanceof Error) {
    const extraDetails: string[] = [];
    const maybeDbError = error as Error & {
      code?: string;
      detail?: string;
      constraint?: string;
      table?: string;
      column?: string;
      cause?: unknown;
    };

    if (maybeDbError.code) {
      extraDetails.push(`code=${maybeDbError.code}`);
    }

    if (maybeDbError.table) {
      extraDetails.push(`table=${maybeDbError.table}`);
    }

    if (maybeDbError.column) {
      extraDetails.push(`column=${maybeDbError.column}`);
    }

    if (maybeDbError.constraint) {
      extraDetails.push(`constraint=${maybeDbError.constraint}`);
    }

    if (maybeDbError.detail) {
      extraDetails.push(maybeDbError.detail);
    }

    const cause = maybeDbError.cause;

    if (cause instanceof Error && cause.message !== error.message) {
      extraDetails.push(`cause=${cause.message}`);
    }

    return [error.message, ...extraDetails].filter(Boolean).join(" | ");
  }

  return String(error);
}

function readText(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}

function parseCashAmount(value: string) {
  if (!value) {
    return 0;
  }

  const numericValue = value.replace(/[^0-9]/g, "");

  if (!numericValue) {
    return 0;
  }

  const parsedAmount = Number(numericValue);

  return Number.isSafeInteger(parsedAmount) ? parsedAmount : Number.NaN;
}

function parseDbAmount(amount: string | null) {
  if (!amount) {
    return 0;
  }

  const parsedAmount = Number(amount);

  return Number.isSafeInteger(parsedAmount) ? parsedAmount : 0;
}

function readSnapshotText(
  snapshot: Record<string, unknown> | null | undefined,
  key: string,
) {
  const value = snapshot?.[key];
  return typeof value === "string" ? value : null;
}

function readSnapshotMoney(
  snapshot: Record<string, unknown> | null | undefined,
  key: string,
) {
  const value = readSnapshotText(snapshot, key);
  return value ? parseDbAmount(value) : 0;
}

function readSnapshotPriceSource(
  snapshot: Record<string, unknown> | null | undefined,
): PosPriceSource {
  return readSnapshotText(snapshot, "priceSource") === "manual_override"
    ? "manual_override"
    : "global";
}

function readSnapshotBasePriceSource(
  snapshot: Record<string, unknown> | null | undefined,
): PosBasePriceSource {
  return readSnapshotText(snapshot, "basePriceSource") === "manual_override"
    ? "manual_override"
    : "calculated";
}

function normalizeNullableText(value: string | null | undefined, maxLength: number) {
  const trimmedValue = String(value ?? "").trim();

  if (!trimmedValue) {
    return null;
  }

  return trimmedValue.slice(0, maxLength);
}

function normalizeRequiredText(value: string | null | undefined, maxLength: number) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function normalizeEmail(value: string | null | undefined) {
  const email = normalizeNullableText(value, 254)?.toLowerCase() ?? null;

  if (!email) {
    return null;
  }

  return email;
}

function generateCustomerCode(date: Date, timeZone: string) {
  const dateKey = getBusinessCompactDate(date, timeZone);
  const randomSuffix = randomUUID().slice(0, 8).toUpperCase();

  return `CUST-${dateKey}-${randomSuffix}`;
}

function generateHoldNumber({
  outletCode,
  date,
  timeZone,
}: {
  outletCode: string;
  date: Date;
  timeZone: string;
}) {
  const dateKey = getBusinessCompactDate(date, timeZone);
  const randomSuffix = randomUUID().slice(0, 8).toUpperCase();

  return `HOLD-${outletCode}-${dateKey}-${randomSuffix}`.slice(0, 80);
}

function heldCartFailure(
  message: string,
  fieldErrors?: Record<string, string>,
): PosHeldCartActionResult {
  return {
    status: "error",
    message,
    fieldErrors,
  };
}

function heldCartSuccess({
  message,
  heldCart,
  items,
}: {
  message: string;
  heldCart: PosHeldCartSummary;
  items?: PosHeldCartItem[];
}): PosHeldCartActionResult {
  return {
    status: "success",
    message,
    heldCart,
    items,
  };
}

function mapHeldCartSummary(row: {
  id: string;
  holdNumber: string;
  status: "active" | "resumed" | "canceled";
  title: string | null;
  note: string | null;
  itemCount: number;
  subtotalAmount: string;
  discountAmount: string;
  totalAmount: string;
  createdAt: Date;
  updatedAt: Date;
  shiftId: string;
  registerId: string;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  heldByUserId: string;
  heldByName: string;
}): PosHeldCartSummary {
  return {
    id: row.id,
    holdNumber: row.holdNumber,
    status: row.status,
    title: row.title,
    note: row.note,
    itemCount: row.itemCount,
    subtotalAmount: row.subtotalAmount,
    discountAmount: row.discountAmount,
    totalAmount: row.totalAmount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    customer: row.customerId
      ? {
          id: row.customerId,
          customerCode: row.customerCode,
          fullName: row.customerName ?? "Customer tanpa nama",
          phone: row.customerPhone,
          email: row.customerEmail,
          customerDepositBalanceAmount: "0",
          customerDepositBalance: 0,
          customerDepositLastLedgerEntryAt: null,
        }
      : null,
    heldBy: {
      id: row.heldByUserId,
      fullName: row.heldByName,
    },
    shiftId: row.shiftId,
    registerId: row.registerId,
  };
}

async function getRequestMetadata() {
  const headerStore = await headers();

  const ipAddress = getClientIp(headerStore);

  return {
    ipAddress,
    userAgent: headerStore.get("user-agent"),
  };
}

export async function createPosQuickCustomerAction(
  payload: PosQuickCustomerPayload,
): Promise<PosQuickCustomerActionResult> {
  const auth = await requirePermission("pos.access");
  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];
  const fullName = normalizeRequiredText(payload.fullName, 180);
  const rawPhone = normalizeRequiredText(payload.phone, 32);
  const phone = normalizePosCustomerPhone(rawPhone);
  const email = normalizeEmail(payload.email);
  const notes = normalizeNullableText(payload.notes, 500);
  const fieldErrors: Partial<
    Record<keyof PosQuickCustomerPayload, string>
  > = {};

  if (fullName.length < 2) {
    fieldErrors.fullName = "Nama customer wajib diisi minimal 2 karakter.";
  }

  if (!phone) {
    fieldErrors.phone = "Nomor telepon customer wajib diisi.";
  } else if (phone.length < 8 || phone.length > 15) {
    fieldErrors.phone = "Nomor telepon harus terdiri dari 8–15 digit.";
  }

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fieldErrors.email = "Format email customer belum valid.";
  }

  if (Object.keys(fieldErrors).length > 0 || !phone) {
    return {
      status: "error",
      message: "Periksa kembali data customer.",
      fieldErrors,
    };
  }

  const requestMetadata = await getRequestMetadata();
  const phoneVariants = getPosCustomerPhoneVariants(phone);

  try {
    const result = await db.transaction(async (transaction) => {
      const lockKeys = [
        `pos-customer-phone:${auth.organization.id}:${phone}`,
        ...(email
          ? [`pos-customer-email:${auth.organization.id}:${email}`]
          : []),
      ].sort();

      for (const lockKey of lockKeys) {
        await transaction.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
        );
      }

      const duplicateConditions: SQL[] = phoneVariants.map(
        (phoneVariant) =>
          sql`regexp_replace(coalesce(${customers.phone}, ''), '[^0-9]', '', 'g') = ${phoneVariant}`,
      );

      if (email) {
        duplicateConditions.push(
          sql`lower(coalesce(${customers.email}, '')) = ${email}`,
        );
      }

      const duplicateMatch =
        duplicateConditions.length === 1
          ? duplicateConditions[0]
          : or(...duplicateConditions);
      const duplicateCustomerRows = duplicateMatch
        ? await transaction
            .select({
              id: customers.id,
              customerCode: customers.customerCode,
              fullName: customers.fullName,
              phone: customers.phone,
              email: customers.email,
            })
            .from(customers)
            .where(
              and(
                eq(customers.organizationId, auth.organization.id),
                eq(customers.isActive, true),
                duplicateMatch,
              ),
            )
            .limit(1)
        : [];
      const duplicateCustomer = duplicateCustomerRows[0];

      if (duplicateCustomer) {
        const latestDepositRows = primaryOutlet
          ? await transaction
              .select({
                balanceAfter: customerDepositLedger.balanceAfter,
                occurredAt: customerDepositLedger.occurredAt,
              })
              .from(customerDepositLedger)
              .where(
                and(
                  eq(
                    customerDepositLedger.organizationId,
                    auth.organization.id,
                  ),
                  eq(customerDepositLedger.outletId, primaryOutlet.id),
                  eq(
                    customerDepositLedger.customerId,
                    duplicateCustomer.id,
                  ),
                ),
              )
              .orderBy(
                desc(customerDepositLedger.occurredAt),
                desc(customerDepositLedger.createdAt),
              )
              .limit(1)
          : [];
        const latestDeposit = latestDepositRows[0] ?? null;
        const balanceAmount = latestDeposit?.balanceAfter ?? "0";

        return {
          status: "duplicate" as const,
          message: `Nomor telepon atau email sudah terdaftar untuk ${duplicateCustomer.fullName}. Gunakan customer yang sudah ada agar data tidak dobel.`,
          customer: {
            ...duplicateCustomer,
            customerDepositBalanceAmount: balanceAmount,
            customerDepositBalance: parseDbAmount(balanceAmount),
            customerDepositLastLedgerEntryAt:
              latestDeposit?.occurredAt ?? null,
          },
        };
      }

      const now = new Date();
      const customerCode = generateCustomerCode(
        now,
        auth.organization.timezone,
      );
      const createdCustomerRows = await transaction
        .insert(customers)
        .values({
          organizationId: auth.organization.id,
          customerCode,
          fullName,
          phone,
          email,
          address: null,
          notes,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        })
        .returning({
          id: customers.id,
          customerCode: customers.customerCode,
          fullName: customers.fullName,
          phone: customers.phone,
          email: customers.email,
        });
      const createdCustomer = createdCustomerRows[0];

      if (!createdCustomer) {
        throw new Error("POS_QUICK_CUSTOMER_INSERT_FAILED");
      }

      await transaction.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: primaryOutlet?.id ?? null,
        actorUserId: auth.user.id,
        action: "customer.create",
        entityType: "customer",
        entityId: createdCustomer.id,
        beforeData: null,
        afterData: {
          customerId: createdCustomer.id,
          customerCode: createdCustomer.customerCode,
          fullName,
          phone,
          email,
          notes,
        },
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source: "pos.customer.quick_create.inline",
        },
      });

      return {
        status: "success" as const,
        message: `Customer ${createdCustomer.fullName} berhasil ditambahkan dan dipilih.`,
        customer: {
          ...createdCustomer,
          customerDepositBalanceAmount: "0",
          customerDepositBalance: 0,
          customerDepositLastLedgerEntryAt: null,
        },
      };
    });

    if (result.status === "success") {
      revalidatePath("/pos");
      revalidatePath("/pos/pelanggan");
      revalidatePath("/admin/pelanggan");
    }

    return result;
  } catch (error) {
    console.error("Failed to create inline POS customer", error);

    return {
      status: "error",
      message:
        "Customer belum bisa disimpan karena terjadi kendala sistem. Coba ulang.",
    };
  }
}

export async function createPosCustomerAction(formData: FormData) {
  const auth = await requirePermission("pos.access");
  const returnTo = readText(formData, "returnTo") || POS_CUSTOMERS_PATH;
  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

  const fullName = normalizeRequiredText(readText(formData, "fullName"), 180);
  const phone = normalizeNullableText(readText(formData, "phone"), 32);
  const email = normalizeEmail(readText(formData, "email"));
  const address = normalizeNullableText(readText(formData, "address"), 1000);
  const notes = normalizeNullableText(readText(formData, "notes"), 500);

  if (fullName.length < 2) {
    redirectPosCustomersWithFeedback({
      returnTo,
      type: "error",
      message: "Nama customer wajib diisi minimal 2 karakter.",
    });
  }

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    redirectPosCustomersWithFeedback({
      returnTo,
      type: "error",
      message: "Format email customer belum valid.",
    });
  }

  const duplicateConditions: SQL[] = [];

  if (phone) {
    duplicateConditions.push(eq(customers.phone, phone));
  }

  if (email) {
    duplicateConditions.push(eq(customers.email, email));
  }

  if (duplicateConditions.length > 0) {
    const duplicateMatch =
      duplicateConditions.length === 1
        ? duplicateConditions[0]
        : or(...duplicateConditions);

    if (duplicateMatch) {
      const duplicateCustomerRows = await db
        .select({
          id: customers.id,
          fullName: customers.fullName,
          customerCode: customers.customerCode,
        })
        .from(customers)
        .where(
          and(
            eq(customers.organizationId, auth.organization.id),
            eq(customers.isActive, true),
            duplicateMatch,
          ),
        )
        .limit(1);

      const duplicateCustomer = duplicateCustomerRows[0];

      if (duplicateCustomer) {
        redirectPosCustomersWithFeedback({
          returnTo,
          type: "info",
          message: `Customer ${duplicateCustomer.fullName} sudah ada (${duplicateCustomer.customerCode ?? "tanpa kode"}). Gunakan data customer tersebut agar tidak dobel.`,
        });
      }
    }
  }

  const requestMetadata = await getRequestMetadata();
  let createdCustomer:
    | {
        id: string;
        customerCode: string | null;
        fullName: string;
      }
    | null = null;

  try {
    createdCustomer = await db.transaction(async (transaction) => {
      const now = new Date();
      const customerCode = generateCustomerCode(
        now,
        auth.organization.timezone,
      );
      const createdCustomerRows = await transaction
        .insert(customers)
        .values({
          organizationId: auth.organization.id,
          customerCode,
          fullName,
          phone,
          email,
          address,
          notes,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        })
        .returning({
          id: customers.id,
          customerCode: customers.customerCode,
          fullName: customers.fullName,
        });

      const customer = createdCustomerRows[0];

      if (!customer) {
        throw new Error("CUSTOMER_INSERT_FAILED");
      }

      await transaction.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: primaryOutlet?.id ?? null,
        actorUserId: auth.user.id,
        action: "customer.create",
        entityType: "customer",
        entityId: customer.id,
        beforeData: null,
        afterData: {
          customerId: customer.id,
          customerCode: customer.customerCode,
          fullName,
          phone,
          email,
          address,
          notes,
        },
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source: "pos.customer.quick_create",
        },
      });

      return customer;
    });
  } catch (error) {
    console.error("Failed to create POS customer", error);

    redirectPosCustomersWithFeedback({
      returnTo,
      type: "error",
      message:
        "Customer belum bisa dibuat karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    });
  }

  revalidatePath("/pos/pelanggan");
  revalidatePath("/admin/pelanggan");

  redirectPosCustomersWithFeedback({
    returnTo: buildPosCustomerCreatedReturnTo(returnTo, createdCustomer?.fullName),
    type: "success",
    message: `Customer ${createdCustomer?.fullName ?? fullName} berhasil dibuat.`,
  });
}

function buildPosCustomerCreatedReturnTo(returnTo: string, fullName?: string | null) {
  const safeReturnTo = getSafePosCustomersReturnTo(returnTo);

  if (!fullName) {
    return safeReturnTo;
  }

  const queryStartIndex = safeReturnTo.indexOf("?");
  const path =
    queryStartIndex >= 0
      ? safeReturnTo.slice(0, queryStartIndex)
      : safeReturnTo;
  const search =
    queryStartIndex >= 0 ? safeReturnTo.slice(queryStartIndex + 1) : "";
  const params = new URLSearchParams(search);

  params.set("q", fullName);
  params.delete("page");
  if (params.get("status") === "inactive") {
    params.delete("status");
  }

  return `${path}?${params.toString()}`;
}

export async function searchPosCustomersAction(
  query: string,
): Promise<PosCustomerSearchActionResult> {
  const auth = await requirePermission("pos.access");
  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

  if (!primaryOutlet) {
    return { status: "error", message: "Outlet aktif tidak ditemukan." };
  }

  if (typeof query !== "string" || !query.trim()) {
    return { status: "success", customers: [] };
  }

  try {
    const customers = await getPosCustomerOptions({
      organizationId: auth.organization.id,
      outletId: primaryOutlet.id,
      searchQuery: query,
    });

    return { status: "success", customers };
  } catch (error) {
    console.error("Failed to search POS customers", error);
    return { status: "error", message: "Pencarian customer gagal." };
  }
}

export async function getPosCatalogPageAction(
  input: {
    cursor?: PosCatalogCursor | null;
    searchQuery?: string | null;
    categoryId?: string | null;
  } = {},
): Promise<PosCatalogPageActionResult> {
  const auth = await requirePermission("pos.access");
  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

  if (!primaryOutlet) {
    return {
      status: "error",
      message:
        "Outlet aktif tidak ditemukan. Hubungi manager/admin untuk mengatur akses outlet staff ini.",
    };
  }

  try {
    const page = await getPosCatalogPage({
      organizationId: auth.organization.id,
      outletId: primaryOutlet.id,
      cursor: input.cursor ?? null,
      searchQuery: input.searchQuery ?? null,
      categoryId: input.categoryId ?? null,
    });

    return { status: "success", ...page };
  } catch (error) {
    console.error("Failed to load POS catalog page", error);

    return {
      status: "error",
      message:
        "Produk berikutnya belum bisa dimuat. Scroll lagi atau ubah pencarian untuk mencoba ulang.",
    };
  }
}

export async function lookupPosScanValueAction(
  scanValue: string,
): Promise<PosScanLookupResult> {
  const auth = await requirePermission("pos.access");

  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

  if (!primaryOutlet) {
    return {
      status: "invalid",
      message:
        "Outlet aktif tidak ditemukan. Hubungi manager/admin untuk mengatur akses outlet staff ini.",
    };
  }

  return lookupPosItemByScanValue({
    organizationId: auth.organization.id,
    outletId: primaryOutlet.id,
    scanValue,
  });
}

export async function refreshPosCartPricingAction(
  pricingInput: PosCartPricingInput[],
): Promise<PosCartPricingRefreshResult> {
  const auth = await requirePermission("sales.create");

  if (!auth.permissionCodes.includes("pos.access")) {
    return { status: "error", message: "User ini belum memiliki akses POS." };
  }

  try {
    const pricingInputs = normalizePosCartPricingInputs(pricingInput);
    const primaryOutlet =
      auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

    if (!primaryOutlet) {
      return {
        status: "error",
        message:
          "Outlet aktif tidak ditemukan. Hubungi manager/admin untuk mengatur akses outlet staff ini.",
      };
    }

    const itemIds = pricingInputs.map((input) => input.itemId);

    return await db.transaction(async (transaction) => {
      const now = new Date();
      const itemRows = await transaction
        .select({
          id: productItems.id,
          sku: productItems.sku,
          weightGram: productItems.weightGram,
          purityPercent: productItems.purityPercent,
          currentOutletId: productItems.currentOutletId,
          availability: productItems.availability,
          condition: productItems.condition,
          locationState: productItems.locationState,
          isActive: productItems.isActive,
          productStatus: productMasters.status,
          categoryIsActive: productCategories.isActive,
        })
        .from(productItems)
        .innerJoin(
          productMasters,
          eq(productItems.productMasterId, productMasters.id),
        )
        .innerJoin(
          productCategories,
          eq(productMasters.categoryId, productCategories.id),
        )
        .where(
          and(
            eq(productItems.organizationId, auth.organization.id),
            inArray(productItems.id, itemIds),
          ),
        );

      if (itemRows.length !== itemIds.length) {
        return {
          status: "error" as const,
          message: "Sebagian item tidak ditemukan. Refresh POS lalu coba ulang.",
        };
      }

      const itemMap = new Map(itemRows.map((item) => [item.id, item]));
      const orderedItems = itemIds.map((itemId) => itemMap.get(itemId));

      for (const item of orderedItems) {
        if (!item) {
          throw new PosTransactionPricingError(
            "Ada item transaksi yang tidak ditemukan.",
          );
        }

        if (
          !item.isActive ||
          item.productStatus !== "active" ||
          !item.categoryIsActive ||
          item.currentOutletId !== primaryOutlet.id ||
          item.availability !== "available" ||
          !["good", "used"].includes(item.condition) ||
          item.locationState !== "outlet"
        ) {
          throw new PosTransactionPricingError(
            `${item.sku} sudah tidak tersedia untuk dijual. Refresh POS lalu cek ulang.`,
          );
        }
      }

      const resolved = await resolvePosTransactionPricing({
        transaction,
        organizationId: auth.organization.id,
        at: now,
        items: orderedItems as NonNullable<(typeof orderedItems)[number]>[],
        pricingInputs,
      });

      return {
        status: "success" as const,
        message: resolved.some((item) => item.rateChanged)
          ? "Harga standar berubah dan item yang mengikuti rate global sudah diperbarui."
          : "Pricing item sudah tervalidasi. Harga khusus transaksi tetap dipertahankan.",
        changed: resolved.some((item) => item.rateChanged),
        items: resolved.map((item) => ({
          itemId: item.itemId,
          transactionWeightGram: item.transactionWeightGram,
          weightSource: item.weightSource,
          priceSource: item.priceSource,
          activePricePerGram: item.activePricePerGram,
          pricePerGram: item.pricePerGram,
          basePriceSource: item.basePriceSource,
          calculatedBasePriceAmount: String(item.calculatedBasePriceAmount),
          basePriceAmount: String(item.basePriceAmount),
          finalPriceAmount: String(item.finalPriceAmount),
        })),
      };
    });
  } catch (error) {
    if (error instanceof PosTransactionPricingError) {
      return { status: "error", message: error.message };
    }

    return {
      status: "error",
      message: "Harga cart belum bisa diperbarui karena terjadi kendala sistem.",
    };
  }
}

type HeldCartActionItemRow = {
  id: string;
  sku: string;
  barcode: string;
  qrValue: string | null;
  serialNumber: string | null;
  currentOutletId: string | null;
  weightGram: string | null;
  purityPercent: string | null;
  exchangePurityPercent: string | null;
  size: string | null;
  color: string | null;
  gemstone: string | null;
  deductionPerGram: string | null;
  sellingAmount: string | null;
  imageKey: string | null;
  outletId: string | null;
  outletCode: string | null;
  outletName: string | null;
  availability:
    | "draft"
    | "migration_hold"
    | "processing"
    | "available"
    | "reserved"
    | "inspection"
    | "sold";
  condition: "good" | "used" | "damaged" | "lost" | "returned";
  locationState: "outlet" | "warehouse" | "in_transit" | "customer" | "repair";
  isActive: boolean;
  productMasterId: string;
  productCode: string;
  itemDisplayName: string | null;
  masterProductName: string;
  productName: string;
  productImageKey: string | null;
  productStatus: "draft" | "active" | "inactive";
  categoryId: string;
  categoryCode: string;
  categoryName: string;
  categoryIsActive: boolean;
  lineNumber?: number;
  listPriceAmount?: string;
  activePricePerGram?: string | null;
  transactionWeightGram?: string;
  priceSource?: PosPriceSource;
  pricePerGram?: string;
  basePriceSource?: PosBasePriceSource;
  calculatedBasePriceAmount?: string;
  basePriceAmount?: string;
  discountAmount?: string;
  laborAmount?: string;
  adjustmentAmount?: string;
  finalPriceAmount?: string;
};

function mapHeldCartActionItem(row: HeldCartActionItemRow): PosHeldCartItem {
  const finalPriceAmount = row.finalPriceAmount ?? row.sellingAmount ?? "0";

  return {
    id: row.id,
    sku: row.sku,
    barcode: row.barcode,
    qrValue: row.qrValue,
    serialNumber: row.serialNumber,
    productId: row.productMasterId,
    productCode: row.productCode,
    productName: row.productName,
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    weightGram: row.weightGram,
    purityPercent: row.purityPercent,
    exchangePurityPercent: row.exchangePurityPercent,
    size: row.size,
    color: row.color,
    gemstone: row.gemstone,
    deductionPerGram: row.deductionPerGram,
    sellingAmount: row.sellingAmount,
    activePricePerGram: row.activePricePerGram ?? null,
    transactionWeightGram: row.transactionWeightGram ?? row.weightGram ?? undefined,
    priceSource: row.priceSource ?? "global",
    pricePerGram: row.pricePerGram ?? row.activePricePerGram ?? "0",
    basePriceSource: row.basePriceSource ?? "calculated",
    calculatedBasePriceAmount:
      row.calculatedBasePriceAmount ??
      row.basePriceAmount ??
      row.listPriceAmount ??
      finalPriceAmount,
    basePriceAmount: row.basePriceAmount ?? row.listPriceAmount ?? finalPriceAmount,
    imageKey: row.imageKey,
    productImageKey: row.productImageKey,
    outletId: row.outletId,
    outletCode: row.outletCode,
    outletName: row.outletName,
    lineNumber: row.lineNumber ?? 1,
    listPriceAmount: row.listPriceAmount ?? finalPriceAmount,
    discountAmount: row.discountAmount ?? "0",
    laborAmount: row.laborAmount ?? "0",
    adjustmentAmount: row.adjustmentAmount ?? "0",
    finalPriceAmount,
  };
}

async function getPrimaryPosContextForHeldCart(auth: Awaited<ReturnType<typeof requirePermission>>) {
  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

  if (!primaryOutlet) {
    throw new CheckoutValidationError(
      "Outlet aktif tidak ditemukan. Hubungi manager/admin untuk mengatur akses outlet staff ini.",
    );
  }

  const registerRows = await db
    .select({
      id: registers.id,
      code: registers.code,
      name: registers.name,
      outletId: registers.outletId,
    })
    .from(registers)
    .where(getDefaultPosRegisterCondition(primaryOutlet.id))
    .orderBy(registers.name)
    .limit(1);

  const register = registerRows[0];

  if (!register) {
    throw new CheckoutValidationError(DEFAULT_POS_REGISTER_MISSING_MESSAGE);
  }

  return { primaryOutlet, register };
}

export async function holdPosCartAction(
  payload: PosHoldCartPayload,
): Promise<PosHeldCartActionResult> {
  const auth = await requirePermission("sales.create");

  if (!auth.permissionCodes.includes("pos.access")) {
    return heldCartFailure("User ini belum memiliki akses POS.");
  }

  const fieldErrors: Record<string, string> = {};
  let pricingInputs: PosCartPricingInput[];

  try {
    pricingInputs = normalizePosCartPricingInputs(payload.items);
  } catch (error) {
    return heldCartFailure(
      error instanceof PosTransactionPricingError
        ? error.message
        : "Pricing item hold tidak valid.",
    );
  }

  const itemIds = pricingInputs.map((input) => input.itemId);
  const customerId = normalizeNullableText(payload.customerId, 36);
  const title = normalizeNullableText(payload.title, 160);
  const note = normalizeNullableText(payload.note, 500);

  if (itemIds.length === 0) {
    fieldErrors.items = "Tambahkan minimal satu item sebelum menahan transaksi.";
  }

  if (itemIds.length > 50) {
    fieldErrors.items = "Maksimal 50 item dalam satu hold cart.";
  }

  if (itemIds.some((itemId) => !UUID_PATTERN.test(itemId))) {
    fieldErrors.items = "Ada item hold yang tidak valid.";
  }

  if (customerId && !UUID_PATTERN.test(customerId)) {
    fieldErrors.customerId = "Customer yang dipilih tidak valid.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return heldCartFailure("Periksa kembali data transaksi ditahan.", fieldErrors);
  }

  const requestMetadata = await getRequestMetadata();

  try {
    const createdHeldCart = await db.transaction(async (transaction) => {
      const now = new Date();
      const { primaryOutlet, register } = await getPrimaryPosContextForHeldCart(auth);

      const activeShiftRows = await transaction
        .select({
          id: shifts.id,
          status: shifts.status,
        })
        .from(shifts)
        .where(
          and(
            eq(shifts.outletId, primaryOutlet.id),
            eq(shifts.registerId, register.id),
            eq(shifts.status, "open"),
          ),
        )
        .orderBy(sql`${shifts.openedAt} desc`)
        .limit(1);

      const activeShift = activeShiftRows[0];

      if (!activeShift) {
        throw new CheckoutValidationError(
          "Shift aktif belum dibuka. Buka shift terlebih dahulu sebelum menahan transaksi.",
        );
      }

      const selectedCustomer = customerId
        ? (
            await transaction
              .select({
                id: customers.id,
                customerCode: customers.customerCode,
                fullName: customers.fullName,
                phone: customers.phone,
                email: customers.email,
              })
              .from(customers)
              .where(
                and(
                  eq(customers.id, customerId),
                  eq(customers.organizationId, auth.organization.id),
                  eq(customers.isActive, true),
                ),
              )
              .limit(1)
          )[0]
        : null;

      if (customerId && !selectedCustomer) {
        throw new CheckoutValidationError(
          "Customer yang dipilih tidak ditemukan atau sudah tidak aktif.",
        );
      }

      const itemRows = await transaction
        .select({
          id: productItems.id,
          sku: productItems.sku,
          barcode: productItems.barcode,
          qrValue: productItems.qrValue,
          serialNumber: productItems.serialNumber,
          currentOutletId: productItems.currentOutletId,
          weightGram: productItems.weightGram,
          purityPercent: productItems.purityPercent,
          exchangePurityPercent: productItems.exchangePurityPercent,
          size: productItems.size,
          color: productItems.color,
          gemstone: productItems.gemstone,
          sellingAmount: productItems.sellingAmount,
          deductionPerGram: productItems.deductionPerGram,
          imageKey: productItems.imageKey,
          outletId: outlets.id,
          outletCode: outlets.code,
          outletName: outlets.name,
          availability: productItems.availability,
          condition: productItems.condition,
          locationState: productItems.locationState,
          isActive: productItems.isActive,
          productMasterId: productMasters.id,
          productCode: productMasters.code,
          itemDisplayName: productItems.displayName,
          masterProductName: productMasters.name,
          productName: sql<string>`coalesce(${productItems.displayName}, ${productMasters.name})`,
          productImageKey: productMasters.imageKey,
          productStatus: productMasters.status,
          categoryId: productCategories.id,
          categoryCode: productCategories.code,
          categoryName: productCategories.name,
          categoryIsActive: productCategories.isActive,
        })
        .from(productItems)
        .innerJoin(productMasters, eq(productItems.productMasterId, productMasters.id))
        .innerJoin(productCategories, eq(productMasters.categoryId, productCategories.id))
        .leftJoin(outlets, eq(productItems.currentOutletId, outlets.id))
        .where(
          and(
            eq(productItems.organizationId, auth.organization.id),
            inArray(productItems.id, itemIds),
          ),
        );

      if (itemRows.length !== itemIds.length) {
        throw new CheckoutValidationError(
          "Sebagian item tidak ditemukan. Refresh POS lalu coba ulang.",
        );
      }

      const activeHeldRows = await transaction
        .select({
          productItemId: posHeldCartItems.productItemId,
          holdNumber: posHeldCarts.holdNumber,
          title: posHeldCarts.title,
        })
        .from(posHeldCartItems)
        .innerJoin(posHeldCarts, eq(posHeldCartItems.heldCartId, posHeldCarts.id))
        .where(
          and(
            inArray(posHeldCartItems.productItemId, itemIds),
            eq(posHeldCartItems.isActive, true),
            eq(posHeldCarts.organizationId, auth.organization.id),
            eq(posHeldCarts.outletId, primaryOutlet.id),
            eq(posHeldCarts.status, "active"),
          ),
        )
        .limit(1);

      const activeHeldItem = activeHeldRows[0];

      if (activeHeldItem) {
        const heldItem = itemRows.find((item) => item.id === activeHeldItem.productItemId);
        throw new CheckoutValidationError(
          `${heldItem?.sku ?? "Item"} sudah ditahan di ${activeHeldItem.holdNumber}${activeHeldItem.title ? ` (${activeHeldItem.title})` : ""}.`,
        );
      }

      const itemMap = new Map(itemRows.map((item) => [item.id, item]));
      const orderedItems = itemIds.map((itemId) => itemMap.get(itemId));

      for (const item of orderedItems) {
        if (!item) {
          throw new CheckoutValidationError("Ada item hold yang tidak ditemukan.");
        }

        if (!item.isActive) {
          throw new CheckoutValidationError(`${item.sku} tidak aktif atau sudah diarsipkan.`);
        }

        if (item.productStatus !== "active" || !item.categoryIsActive) {
          throw new CheckoutValidationError(
            `${item.sku} belum bisa ditahan karena produk/kategori belum aktif.`,
          );
        }

        if (item.currentOutletId !== primaryOutlet.id) {
          throw new CheckoutValidationError(
            `${item.sku} tidak berada di outlet aktif POS ini.`,
          );
        }

        if (
          item.availability !== "available" ||
          !["good", "used"].includes(item.condition) ||
          item.locationState !== "outlet"
        ) {
          throw new CheckoutValidationError(
            `${item.sku} sudah tidak tersedia untuk ditahan. Refresh POS lalu cek ulang.`,
          );
        }

      }

      const resolvedPricing = await resolvePosTransactionPricing({
        transaction,
        organizationId: auth.organization.id,
        at: now,
        items: orderedItems as NonNullable<(typeof orderedItems)[number]>[],
        pricingInputs,
      });
      const pricingMap = new Map(
        resolvedPricing.map((pricing) => [pricing.itemId, pricing]),
      );
      const subtotalAmount = resolvedPricing.reduce(
        (total, pricing) => total + pricing.basePriceAmount,
        0,
      );
      const discountAmount = resolvedPricing.reduce(
        (total, pricing) => total + pricing.discountAmount,
        0,
      );
      const totalAmount = resolvedPricing.reduce(
        (total, pricing) => total + pricing.finalPriceAmount,
        0,
      );
      const holdNumber = generateHoldNumber({
        outletCode: primaryOutlet.code,
        date: now,
        timeZone: auth.organization.timezone,
      });
      const holdTitle =
        title ??
        selectedCustomer?.fullName ??
        `${orderedItems.length} item ditahan`;

      const heldCartRows = await transaction
        .insert(posHeldCarts)
        .values({
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          registerId: register.id,
          shiftId: activeShift.id,
          customerId: selectedCustomer?.id ?? null,
          heldByUserId: auth.user.id,
          holdNumber,
          title: holdTitle,
          note,
          status: "active",
          itemCount: orderedItems.length,
          subtotalAmount: String(subtotalAmount),
          discountAmount: String(discountAmount),
          totalAmount: String(totalAmount),
          createdAt: now,
          updatedAt: now,
        })
        .returning({
          id: posHeldCarts.id,
          holdNumber: posHeldCarts.holdNumber,
          status: posHeldCarts.status,
          title: posHeldCarts.title,
          note: posHeldCarts.note,
          itemCount: posHeldCarts.itemCount,
          subtotalAmount: posHeldCarts.subtotalAmount,
          discountAmount: posHeldCarts.discountAmount,
          totalAmount: posHeldCarts.totalAmount,
          createdAt: posHeldCarts.createdAt,
          updatedAt: posHeldCarts.updatedAt,
          shiftId: posHeldCarts.shiftId,
          registerId: posHeldCarts.registerId,
        });

      const heldCart = heldCartRows[0];

      if (!heldCart) {
        throw new Error("POS_HELD_CART_INSERT_FAILED");
      }

      await transaction.insert(posHeldCartItems).values(
        orderedItems.map((item, index) => {
          const pricing = pricingMap.get(item!.id);

          if (!pricing) {
            throw new PosTransactionPricingError(
              `Pricing ${item!.sku} tidak ditemukan saat hold cart.`,
            );
          }

          return {
            heldCartId: heldCart.id,
            productItemId: item!.id,
            lineNumber: index + 1,
            listPriceAmount: String(pricing.basePriceAmount),
            discountAmount: String(pricing.discountAmount),
            finalPriceAmount: String(pricing.finalPriceAmount),
            snapshot: {
              sku: item!.sku,
              barcode: item!.barcode,
              qrValue: item!.qrValue,
              serialNumber: item!.serialNumber,
              productMasterId: item!.productMasterId,
              productCode: item!.productCode,
              itemDisplayName: item!.itemDisplayName,
              masterProductName: item!.masterProductName,
              productName: item!.productName,
              categoryId: item!.categoryId,
              categoryCode: item!.categoryCode,
              categoryName: item!.categoryName,
              storedWeightGram: pricing.storedWeightGram,
              weightGram: pricing.transactionWeightGram,
              weightSource: pricing.weightSource,
              purityPercent: item!.purityPercent,
              exchangePurityPercent: item!.exchangePurityPercent,
              size: item!.size,
              color: item!.color,
              gemstone: item!.gemstone,
              sellingAmount: item!.sellingAmount,
              deductionPerGram: item!.deductionPerGram,
              priceSource: pricing.priceSource,
              globalPricePerGram: pricing.activePricePerGram,
              pricePerGram: pricing.pricePerGram,
              basePriceSource: pricing.basePriceSource,
              calculatedBasePriceAmount: String(pricing.calculatedBasePriceAmount),
              basePriceAmount: String(pricing.basePriceAmount),
              discountAmount: String(pricing.discountAmount),
              laborAmount: String(pricing.laborAmount),
              adjustmentAmount: String(pricing.adjustmentAmount),
              finalPriceAmount: String(pricing.finalPriceAmount),
              imageKey: item!.imageKey,
              productImageKey: item!.productImageKey,
            },
            isActive: true,
            releasedAt: null,
            createdAt: now,
          };
        }),
      );

      await transaction.insert(inventoryMovements).values(
        orderedItems.map((item) => ({
          organizationId: auth.organization.id,
          itemId: item!.id,
          movementType: "reservation" as const,
          fromOutletId: primaryOutlet.id,
          toOutletId: null,
          referenceType: "pos_held_cart",
          referenceId: heldCart.id,
          reason: `Ditahan melalui POS ${holdNumber}.`,
          metadata: {
            holdNumber,
            registerId: register.id,
            shiftId: activeShift.id,
            heldByUserId: auth.user.id,
            storedWeightGram: pricingMap.get(item!.id)?.storedWeightGram ?? null,
            transactionWeightGram: pricingMap.get(item!.id)?.transactionWeightGram ?? null,
            weightSource: pricingMap.get(item!.id)?.weightSource ?? null,
            priceSource: pricingMap.get(item!.id)?.priceSource ?? null,
            globalPricePerGram: pricingMap.get(item!.id)?.activePricePerGram ?? null,
            pricePerGram: pricingMap.get(item!.id)?.pricePerGram ?? null,
            basePriceSource: pricingMap.get(item!.id)?.basePriceSource ?? null,
            calculatedBasePriceAmount:
              pricingMap.get(item!.id)?.calculatedBasePriceAmount ?? null,
            basePriceAmount: pricingMap.get(item!.id)?.basePriceAmount ?? null,
            finalPriceAmount: pricingMap.get(item!.id)?.finalPriceAmount ?? null,
          },
          performedBy: auth.user.id,
          approvedBy: null,
          occurredAt: now,
          createdAt: now,
        })),
      );

      await transaction.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        actorUserId: auth.user.id,
        action: "pos.held_cart.create",
        entityType: "pos_held_cart",
        entityId: heldCart.id,
        beforeData: null,
        afterData: {
          heldCartId: heldCart.id,
          holdNumber,
          outletId: primaryOutlet.id,
          registerId: register.id,
          shiftId: activeShift.id,
          customerId: selectedCustomer?.id ?? null,
          itemCount: orderedItems.length,
          totalAmount: String(totalAmount),
          itemIds,
        },
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source: "pos.hold_cart",
        },
        createdAt: now,
      });

      return {
        summary: mapHeldCartSummary({
          ...heldCart,
          customerId: selectedCustomer?.id ?? null,
          customerCode: selectedCustomer?.customerCode ?? null,
          customerName: selectedCustomer?.fullName ?? null,
          customerPhone: selectedCustomer?.phone ?? null,
          customerEmail: selectedCustomer?.email ?? null,
          heldByUserId: auth.user.id,
          heldByName: auth.user.fullName,
        }),
        items: orderedItems.map((item, index) => {
          const pricing = pricingMap.get(item!.id);

          if (!pricing) {
            throw new PosTransactionPricingError(
              `Pricing ${item!.sku} tidak ditemukan saat menyusun hold cart.`,
            );
          }

          return mapHeldCartActionItem({
            ...item!,
            lineNumber: index + 1,
            listPriceAmount: String(pricing.basePriceAmount),
            activePricePerGram: pricing.activePricePerGram,
            transactionWeightGram: pricing.transactionWeightGram,
            priceSource: pricing.priceSource,
            pricePerGram: pricing.pricePerGram,
            basePriceSource: pricing.basePriceSource,
            calculatedBasePriceAmount: String(pricing.calculatedBasePriceAmount),
            basePriceAmount: String(pricing.basePriceAmount),
            discountAmount: String(pricing.discountAmount),
            laborAmount: String(pricing.laborAmount),
            adjustmentAmount: String(pricing.adjustmentAmount),
            finalPriceAmount: String(pricing.finalPriceAmount),
          });
        }),
      };
    });

    revalidatePath("/pos");
    revalidatePath(POS_HELD_CARTS_PATH);

    return heldCartSuccess({
      message: `Transaksi berhasil ditahan sebagai ${createdHeldCart.summary.holdNumber}.`,
      heldCart: createdHeldCart.summary,
      items: createdHeldCart.items,
    });
  } catch (error) {
    if (error instanceof CheckoutValidationError || error instanceof PosTransactionPricingError) {
      return heldCartFailure(error.message);
    }

    if (isPostgresUniqueViolation(error, "pos_held_cart_items_active_item_uq")) {
      return heldCartFailure(
        "Sebagian item sudah ditahan oleh transaksi lain. Refresh POS lalu coba ulang.",
      );
    }

    console.error("Failed to hold POS cart", error);

    return heldCartFailure(
      "Transaksi belum bisa ditahan karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    );
  }
}

export async function cancelPosHeldCartAction({
  heldCartId,
  reason,
}: {
  heldCartId: string;
  reason?: string | null;
}): Promise<PosHeldCartActionResult> {
  const auth = await requirePermission("sales.create");

  if (!auth.permissionCodes.includes("pos.access")) {
    return heldCartFailure("User ini belum memiliki akses POS.");
  }

  if (!UUID_PATTERN.test(heldCartId)) {
    return heldCartFailure("Transaksi ditahan tidak valid.");
  }

  const cancelReason = normalizeNullableText(reason, 500);
  const requestMetadata = await getRequestMetadata();

  try {
    const result = await db.transaction(async (transaction) => {
      const now = new Date();
      const { primaryOutlet, register } = await getPrimaryPosContextForHeldCart(auth);

      const heldCartRows = await transaction
        .select({
          id: posHeldCarts.id,
          holdNumber: posHeldCarts.holdNumber,
          status: posHeldCarts.status,
          title: posHeldCarts.title,
          note: posHeldCarts.note,
          itemCount: posHeldCarts.itemCount,
          subtotalAmount: posHeldCarts.subtotalAmount,
          discountAmount: posHeldCarts.discountAmount,
          totalAmount: posHeldCarts.totalAmount,
          createdAt: posHeldCarts.createdAt,
          updatedAt: posHeldCarts.updatedAt,
          shiftId: posHeldCarts.shiftId,
          registerId: posHeldCarts.registerId,
          customerId: customers.id,
          customerCode: customers.customerCode,
          customerName: customers.fullName,
          customerPhone: customers.phone,
          customerEmail: customers.email,
          heldByUserId: users.id,
          heldByName: users.fullName,
        })
        .from(posHeldCarts)
        .leftJoin(customers, eq(posHeldCarts.customerId, customers.id))
        .innerJoin(users, eq(posHeldCarts.heldByUserId, users.id))
        .where(
          and(
            eq(posHeldCarts.id, heldCartId),
            eq(posHeldCarts.organizationId, auth.organization.id),
            eq(posHeldCarts.outletId, primaryOutlet.id),
            eq(posHeldCarts.registerId, register.id),
            eq(posHeldCarts.status, "active"),
          ),
        )
        .limit(1);

      const heldCart = heldCartRows[0];

      if (!heldCart) {
        throw new CheckoutValidationError(
          "Transaksi ditahan tidak ditemukan, sudah dibatalkan, atau sudah di-resume.",
        );
      }

      await transaction
        .update(posHeldCarts)
        .set({
          status: "canceled",
          canceledAt: now,
          canceledByUserId: auth.user.id,
          cancelReason,
          updatedAt: now,
        })
        .where(eq(posHeldCarts.id, heldCart.id));

      await transaction
        .update(posHeldCartItems)
        .set({
          isActive: false,
          releasedAt: now,
        })
        .where(eq(posHeldCartItems.heldCartId, heldCart.id));

      const heldItemRows = await transaction
        .select({
          productItemId: posHeldCartItems.productItemId,
        })
        .from(posHeldCartItems)
        .where(eq(posHeldCartItems.heldCartId, heldCart.id));

      if (heldItemRows.length > 0) {
        await transaction.insert(inventoryMovements).values(
          heldItemRows.map((item) => ({
            organizationId: auth.organization.id,
            itemId: item.productItemId,
            movementType: "reservation_release" as const,
            fromOutletId: primaryOutlet.id,
            toOutletId: null,
            referenceType: "pos_held_cart",
            referenceId: heldCart.id,
            reason: cancelReason || `Hold ${heldCart.holdNumber} dibatalkan.`,
            metadata: {
              holdNumber: heldCart.holdNumber,
              releaseType: "cancel",
              registerId: register.id,
              canceledByUserId: auth.user.id,
            },
            performedBy: auth.user.id,
            approvedBy: null,
            occurredAt: now,
            createdAt: now,
          })),
        );
      }

      await transaction.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        actorUserId: auth.user.id,
        action: "pos.held_cart.cancel",
        entityType: "pos_held_cart",
        entityId: heldCart.id,
        beforeData: {
          status: "active",
        },
        afterData: {
          status: "canceled",
          heldCartId: heldCart.id,
          holdNumber: heldCart.holdNumber,
          reason: cancelReason,
        },
        reason: cancelReason,
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source: "pos.hold_cart.cancel",
        },
        createdAt: now,
      });

      return mapHeldCartSummary({
        ...heldCart,
        status: "canceled",
        updatedAt: now,
      });
    });

    revalidatePath("/pos");
    revalidatePath(POS_HELD_CARTS_PATH);

    return heldCartSuccess({
      message: `Hold ${result.holdNumber} berhasil dibatalkan.`,
      heldCart: result,
    });
  } catch (error) {
    if (error instanceof CheckoutValidationError) {
      return heldCartFailure(error.message);
    }

    console.error("Failed to cancel POS held cart", error);

    return heldCartFailure(
      "Transaksi ditahan belum bisa dibatalkan karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    );
  }
}

export async function resumePosHeldCartAction({
  heldCartId,
}: {
  heldCartId: string;
}): Promise<PosHeldCartActionResult> {
  const auth = await requirePermission("sales.create");

  if (!auth.permissionCodes.includes("pos.access")) {
    return heldCartFailure("User ini belum memiliki akses POS.");
  }

  if (!UUID_PATTERN.test(heldCartId)) {
    return heldCartFailure("Transaksi ditahan tidak valid.");
  }

  const requestMetadata = await getRequestMetadata();

  try {
    const result = await db.transaction(async (transaction) => {
      const now = new Date();
      const { primaryOutlet, register } = await getPrimaryPosContextForHeldCart(auth);

      const heldCartRows = await transaction
        .select({
          id: posHeldCarts.id,
          holdNumber: posHeldCarts.holdNumber,
          status: posHeldCarts.status,
          title: posHeldCarts.title,
          note: posHeldCarts.note,
          itemCount: posHeldCarts.itemCount,
          subtotalAmount: posHeldCarts.subtotalAmount,
          discountAmount: posHeldCarts.discountAmount,
          totalAmount: posHeldCarts.totalAmount,
          createdAt: posHeldCarts.createdAt,
          updatedAt: posHeldCarts.updatedAt,
          shiftId: posHeldCarts.shiftId,
          registerId: posHeldCarts.registerId,
          customerId: customers.id,
          customerCode: customers.customerCode,
          customerName: customers.fullName,
          customerPhone: customers.phone,
          customerEmail: customers.email,
          heldByUserId: users.id,
          heldByName: users.fullName,
        })
        .from(posHeldCarts)
        .leftJoin(customers, eq(posHeldCarts.customerId, customers.id))
        .innerJoin(users, eq(posHeldCarts.heldByUserId, users.id))
        .where(
          and(
            eq(posHeldCarts.id, heldCartId),
            eq(posHeldCarts.organizationId, auth.organization.id),
            eq(posHeldCarts.outletId, primaryOutlet.id),
            eq(posHeldCarts.registerId, register.id),
            eq(posHeldCarts.status, "active"),
          ),
        )
        .limit(1);

      const heldCart = heldCartRows[0];

      if (!heldCart) {
        throw new CheckoutValidationError(
          "Transaksi ditahan tidak ditemukan, sudah dibatalkan, atau sudah di-resume.",
        );
      }

      const itemRows = await transaction
        .select({
          id: productItems.id,
          sku: productItems.sku,
          barcode: productItems.barcode,
          qrValue: productItems.qrValue,
          serialNumber: productItems.serialNumber,
          currentOutletId: productItems.currentOutletId,
          weightGram: productItems.weightGram,
          purityPercent: productItems.purityPercent,
          exchangePurityPercent: productItems.exchangePurityPercent,
          size: productItems.size,
          color: productItems.color,
          gemstone: productItems.gemstone,
          deductionPerGram: productItems.deductionPerGram,
          sellingAmount: productItems.sellingAmount,
          imageKey: productItems.imageKey,
          outletId: outlets.id,
          outletCode: outlets.code,
          outletName: outlets.name,
          availability: productItems.availability,
          condition: productItems.condition,
          locationState: productItems.locationState,
          isActive: productItems.isActive,
          productMasterId: productMasters.id,
          productCode: productMasters.code,
          itemDisplayName: productItems.displayName,
          masterProductName: productMasters.name,
          productName: sql<string>`coalesce(${productItems.displayName}, ${productMasters.name})`,
          productImageKey: productMasters.imageKey,
          productStatus: productMasters.status,
          categoryId: productCategories.id,
          categoryCode: productCategories.code,
          categoryName: productCategories.name,
          categoryIsActive: productCategories.isActive,
          lineNumber: posHeldCartItems.lineNumber,
          listPriceAmount: posHeldCartItems.listPriceAmount,
          discountAmount: posHeldCartItems.discountAmount,
          finalPriceAmount: posHeldCartItems.finalPriceAmount,
          snapshot: posHeldCartItems.snapshot,
        })
        .from(posHeldCartItems)
        .innerJoin(productItems, eq(posHeldCartItems.productItemId, productItems.id))
        .innerJoin(productMasters, eq(productItems.productMasterId, productMasters.id))
        .innerJoin(productCategories, eq(productMasters.categoryId, productCategories.id))
        .leftJoin(outlets, eq(productItems.currentOutletId, outlets.id))
        .where(
          and(
            eq(posHeldCartItems.heldCartId, heldCart.id),
            eq(posHeldCartItems.isActive, true),
          ),
        )
        .orderBy(posHeldCartItems.lineNumber);

      if (itemRows.length === 0) {
        throw new CheckoutValidationError(
          "Transaksi ditahan ini tidak memiliki item aktif untuk di-resume.",
        );
      }

      for (const item of itemRows) {
        if (!item.isActive) {
          throw new CheckoutValidationError(`${item.sku} tidak aktif atau sudah diarsipkan.`);
        }

        if (item.productStatus !== "active" || !item.categoryIsActive) {
          throw new CheckoutValidationError(
            `${item.sku} belum bisa di-resume karena produk/kategori belum aktif.`,
          );
        }

        if (item.currentOutletId !== primaryOutlet.id) {
          throw new CheckoutValidationError(
            `${item.sku} tidak berada di outlet aktif POS ini.`,
          );
        }

        if (
          item.availability !== "available" ||
          !["good", "used"].includes(item.condition) ||
          item.locationState !== "outlet"
        ) {
          throw new CheckoutValidationError(
            `${item.sku} sudah tidak tersedia untuk dijual. Batalkan hold dan cek inventory.`,
          );
        }
      }

      const pricingInputs = itemRows.map((item) => ({
        itemId: item.id,
        transactionWeightGram:
          readSnapshotText(item.snapshot, "weightGram") ?? item.weightGram ?? undefined,
        priceSource: readSnapshotPriceSource(item.snapshot),
        pricePerGram: readSnapshotText(item.snapshot, "pricePerGram") ?? "0",
        basePriceSource: readSnapshotBasePriceSource(item.snapshot),
        basePriceAmount:
          readSnapshotMoney(item.snapshot, "basePriceAmount") ||
          parseDbAmount(item.listPriceAmount),
        discountAmount: parseDbAmount(item.discountAmount),
        laborAmount: readSnapshotMoney(item.snapshot, "laborAmount"),
        adjustmentAmount: readSnapshotMoney(item.snapshot, "adjustmentAmount"),
      }));
      const resolvedPricing = await resolvePosTransactionPricing({
        transaction,
        organizationId: auth.organization.id,
        at: now,
        items: itemRows,
        pricingInputs,
      });
      const pricingMap = new Map(
        resolvedPricing.map((pricing) => [pricing.itemId, pricing]),
      );

      await transaction
        .update(posHeldCarts)
        .set({
          status: "resumed",
          resumedAt: now,
          resumedByUserId: auth.user.id,
          updatedAt: now,
        })
        .where(eq(posHeldCarts.id, heldCart.id));

      await transaction
        .update(posHeldCartItems)
        .set({
          isActive: false,
          releasedAt: now,
        })
        .where(eq(posHeldCartItems.heldCartId, heldCart.id));

      await transaction.insert(inventoryMovements).values(
        itemRows.map((item) => ({
          organizationId: auth.organization.id,
          itemId: item.id,
          movementType: "reservation_release" as const,
          fromOutletId: primaryOutlet.id,
          toOutletId: null,
          referenceType: "pos_held_cart",
          referenceId: heldCart.id,
          reason: `Hold ${heldCart.holdNumber} di-resume ke cart POS.`,
          metadata: {
            holdNumber: heldCart.holdNumber,
            releaseType: "resume",
            registerId: register.id,
            resumedByUserId: auth.user.id,
          },
          performedBy: auth.user.id,
          approvedBy: null,
          occurredAt: now,
          createdAt: now,
        })),
      );

      await transaction.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        actorUserId: auth.user.id,
        action: "pos.held_cart.resume",
        entityType: "pos_held_cart",
        entityId: heldCart.id,
        beforeData: {
          status: "active",
        },
        afterData: {
          status: "resumed",
          heldCartId: heldCart.id,
          holdNumber: heldCart.holdNumber,
          itemCount: itemRows.length,
        },
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source: "pos.hold_cart.resume",
        },
        createdAt: now,
      });

      return {
        summary: mapHeldCartSummary({
          ...heldCart,
          status: "resumed",
          updatedAt: now,
        }),
        items: itemRows.map((item) => {
          const pricing = pricingMap.get(item.id);

          if (!pricing) {
            throw new PosTransactionPricingError(
              `Pricing ${item.sku} tidak ditemukan saat resume hold.`,
            );
          }

          return mapHeldCartActionItem({
            ...item,
            activePricePerGram: pricing.activePricePerGram,
            transactionWeightGram: pricing.transactionWeightGram,
            priceSource: pricing.priceSource,
            pricePerGram: pricing.pricePerGram,
            basePriceSource: pricing.basePriceSource,
            calculatedBasePriceAmount: String(pricing.calculatedBasePriceAmount),
            basePriceAmount: String(pricing.basePriceAmount),
            listPriceAmount: String(pricing.basePriceAmount),
            discountAmount: String(pricing.discountAmount),
            laborAmount: String(pricing.laborAmount),
            adjustmentAmount: String(pricing.adjustmentAmount),
            finalPriceAmount: String(pricing.finalPriceAmount),
          });
        }),
      };
    });

    revalidatePath("/pos");
    revalidatePath(POS_HELD_CARTS_PATH);

    return heldCartSuccess({
      message: `Hold ${result.summary.holdNumber} berhasil di-resume ke cart POS.`,
      heldCart: result.summary,
      items: result.items,
    });
  } catch (error) {
    if (error instanceof CheckoutValidationError || error instanceof PosTransactionPricingError) {
      return heldCartFailure(error.message);
    }

    console.error("Failed to resume POS held cart", error);

    return heldCartFailure(
      "Transaksi ditahan belum bisa di-resume karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    );
  }
}

export async function completePosCheckoutAction(
  payload: PosCheckoutPayload,
): Promise<PosCheckoutActionResult> {
  const auth = await requirePermission("sales.create");

  if (!auth.permissionCodes.includes("pos.access")) {
    return checkoutFailure("User ini belum memiliki akses POS.");
  }

  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

  if (!primaryOutlet) {
    return checkoutFailure(
      "Outlet aktif tidak ditemukan. Hubungi manager/admin untuk mengatur akses outlet staff ini.",
    );
  }

  const fieldErrors: Record<string, string> = {};
  let pricingInputs: PosCartPricingInput[];

  try {
    pricingInputs = normalizePosCartPricingInputs(payload.itemPricing);
  } catch (error) {
    return checkoutFailure(
      error instanceof PosTransactionPricingError
        ? error.message
        : "Pricing item transaksi tidak valid.",
    );
  }

  const itemIds = pricingInputs.map((input) => input.itemId);
  const submittedItemIds = payload.itemIds ?? [];
  const idempotencyKey = String(payload.idempotencyKey ?? "").trim();
  const customerId = normalizeNullableText(payload.customerId, 36);
  const saleNote = normalizeNullableText(payload.note, 240);
  const customerDepositUsedAmount = Number(payload.customerDepositUsedAmount ?? 0);
  const customerDepositInAmount = Number(payload.customerDepositInAmount ?? 0);

  if (itemIds.length === 0) {
    fieldErrors.items = "Tambahkan minimal satu item sebelum checkout.";
  }

  if (itemIds.length > 50) {
    fieldErrors.items = "Maksimal 50 item dalam satu transaksi POS.";
  }

  if (itemIds.some((itemId) => !UUID_PATTERN.test(itemId))) {
    fieldErrors.items = "Ada item transaksi yang tidak valid.";
  }

  if (
    submittedItemIds.length !== itemIds.length ||
    submittedItemIds.some((itemId, index) => itemId !== itemIds[index])
  ) {
    fieldErrors.items = "Item cart dan pricing transaksi tidak sinkron. Kembali ke cart lalu coba lagi.";
  }

  if (!isValidPosCheckoutIdempotencyKey(idempotencyKey)) {
    fieldErrors.idempotencyKey = "Kode transaksi POS tidak valid.";
  }

  if (customerId && !UUID_PATTERN.test(customerId)) {
    fieldErrors.customerId = "Customer yang dipilih tidak valid.";
  }

  if (
    !Number.isSafeInteger(customerDepositUsedAmount) ||
    customerDepositUsedAmount < 0
  ) {
    fieldErrors.customerDepositUsedAmount = "Nominal Dana Titip digunakan tidak valid.";
  }

  if (
    !Number.isSafeInteger(customerDepositInAmount) ||
    customerDepositInAmount < 0
  ) {
    fieldErrors.customerDepositInAmount = "Nominal Dana Titip baru tidak valid.";
  }

  if ((customerDepositUsedAmount > 0 || customerDepositInAmount > 0) && !customerId) {
    fieldErrors.customerId = "Dana Titip wajib terikat ke customer terdaftar.";
  }


  const submittedPayments = payload.payments ?? [];

  if (submittedPayments.some((payment) => payment.method === "trade_in") && !customerId) {
    fieldErrors.customerId = "Tukar Tambah wajib terikat ke customer terdaftar agar rincian tersedia di portal pelanggan.";
  }

  if (submittedPayments.length === 0 && customerDepositUsedAmount <= 0) {
    fieldErrors.payments = "Tambahkan minimal satu pembayaran atau gunakan Dana Titip customer.";
  }

  if (submittedPayments.length > 8) {
    fieldErrors.payments = "Maksimal 8 pembayaran dalam satu transaksi.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return checkoutFailure(
      `Periksa kembali data checkout: ${Object.values(fieldErrors).join(" ")}`,
      fieldErrors,
    );
  }

  let normalizedPayments: NormalizedCheckoutPayment[] = [];
  const submittedProfileIds = Array.from(
    new Set(
      submittedPayments
        .filter((payment) => payment.method === "debit_card" || payment.method === "bank_transfer")
        .map((payment) => String(payment.manualPaymentProfileId ?? "").trim())
        .filter((profileId) => UUID_PATTERN.test(profileId)),
    ),
  );
  const profileRows = submittedProfileIds.length
    ? await db
        .select({
          id: manualPaymentProfiles.id,
          profileType: manualPaymentProfiles.profileType,
          code: manualPaymentProfiles.code,
          name: manualPaymentProfiles.name,
          provider: manualPaymentProfiles.provider,
          verificationSource: manualPaymentProfiles.verificationSource,
          merchantId: manualPaymentProfiles.merchantId,
          terminalId: manualPaymentProfiles.terminalId,
          destinationAccount: manualPaymentProfiles.destinationAccount,
          registerId: manualPaymentProfiles.registerId,
        })
        .from(manualPaymentProfiles)
        .where(
          and(
            eq(manualPaymentProfiles.organizationId, auth.organization.id),
            eq(manualPaymentProfiles.outletId, primaryOutlet.id),
            eq(manualPaymentProfiles.isActive, true),
            inArray(manualPaymentProfiles.id, submittedProfileIds),
          ),
        )
    : [];
  const paymentProfilesById = new Map<string, CheckoutPaymentProfile>(
    profileRows.map((profile: CheckoutPaymentProfile) => [profile.id, profile]),
  );
  try {
    normalizedPayments = normalizeCheckoutPayments({
      submittedPayments,
      paymentProfilesById,
    });
  } catch (error) {
    if (error instanceof CheckoutValidationError) {
      return checkoutFailure(error.message);
    }

    throw error;
  }

  const normalizedCheckoutPayload: PosCheckoutPayload = {
    itemIds,
    itemPricing: pricingInputs,
    payments: normalizedPayments.map((payment) => ({
      method: payment.method,
      amount: payment.amount,
      tradeInWeightGram: payment.tradeInWeightGram,
      tradeInValueAmount: payment.tradeInValueAmount,
      manualPaymentProfileId: payment.manualPaymentProfileId,
      verificationConfirmed: null,
      receivedAmount: payment.receivedAmount,
      changeAmount: payment.changeAmount,
      provider: payment.provider,
      reference: payment.reference,
      note: payment.note,
      verificationSource:
        payment.verificationSource as PosCheckoutPayload["payments"][number]["verificationSource"],
      providerPaidAtIso: payment.providerPaidAtIso,
      evidenceKey: payment.evidenceKey,
      verificationDetails: payment.verificationDetails,
    })),
    idempotencyKey,
    customerId,
    note: saleNote,
    discountApprovalId: null,
    discountAmount: null,
    discountReason: null,
    customerDepositUsedAmount: customerDepositUsedAmount || null,
    customerDepositInAmount: customerDepositInAmount || null,
  };

  const requestMetadata = await getRequestMetadata();

  let claimedAttemptId: string | null = null;
  let claimedAttemptCount: number | null = null;

  try {
    const existingAttempt = await getPosCheckoutAttemptByKey(idempotencyKey);

    if (!existingAttempt) {
      const legacySale = await getPosCheckoutSaleResult({
        organizationId: auth.organization.id,
        cashierId: auth.user.id,
        outletIds: [primaryOutlet.id],
        idempotencyKey,
      });

      if (legacySale) {
        await db.insert(auditLogs).values({
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          actorUserId: auth.user.id,
          action: "pos.checkout.replayed",
          entityType: "sale",
          entityId: legacySale.id,
          beforeData: null,
          afterData: {
            invoiceNumber: legacySale.invoiceNumber,
            recoveryMode: "legacy_sale_without_attempt",
          },
          ipAddress: requestMetadata.ipAddress,
          userAgent: requestMetadata.userAgent,
          metadata: {
            source: "pos.checkout",
            idempotencyKey,
          },
          createdAt: new Date(),
        });

        await publishSaleRecoveryNotification({
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          cashierId: auth.user.id,
          saleId: legacySale.id,
          invoiceNumber: legacySale.invoiceNumber,
          totalAmount: legacySale.totalAmount,
          idempotencyKey,
          recoveryReason: "legacy_sale_without_attempt",
          source: "pos.checkout.legacy_recovery",
        }).catch((notificationError) => {
          console.error("Failed to publish legacy sale recovery notification", {
            saleId: legacySale.id,
            error: notificationError,
          });
        });

        return checkoutSuccess({
          message: `Transaksi ${legacySale.invoiceNumber} sudah pernah diproses dan berhasil dipulihkan.`,
          sale: legacySale,
          recovery: "replayed",
        });
      }
    }

    let checkoutRegisterId = existingAttempt?.registerId ?? null;
    let checkoutShiftId = existingAttempt?.shiftId ?? null;

    if (!checkoutRegisterId || !checkoutShiftId) {
      const [register] = await db
        .select({
          id: registers.id,
        })
        .from(registers)
        .where(getDefaultPosRegisterCondition(primaryOutlet.id))
        .orderBy(registers.name)
        .limit(1);

      if (!register) {
        throw new CheckoutValidationError(DEFAULT_POS_REGISTER_MISSING_MESSAGE);
      }

      const [activeShift] = await db
        .select({ id: shifts.id })
        .from(shifts)
        .where(
          and(
            eq(shifts.outletId, primaryOutlet.id),
            eq(shifts.registerId, register.id),
            eq(shifts.status, "open"),
          ),
        )
        .orderBy(sql`${shifts.openedAt} desc`)
        .limit(1);

      if (!activeShift) {
        throw new CheckoutValidationError(
          "Shift aktif belum dibuka. Buka shift terlebih dahulu sebelum checkout.",
        );
      }

      checkoutRegisterId = register.id;
      checkoutShiftId = activeShift.id;
    }

    const incompatibleProfile = normalizedPayments.find(
      (payment) =>
        payment.manualPaymentProfileRegisterId &&
        payment.manualPaymentProfileRegisterId !== checkoutRegisterId,
    );

    if (incompatibleProfile) {
      throw new CheckoutValidationError(
        `${incompatibleProfile.manualPaymentProfileName ?? "Terminal pembayaran"} hanya boleh dipakai pada register yang sudah dipetakan.`,
      );
    }

    const claimResult = await claimPosCheckoutAttempt({
      context: {
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        registerId: checkoutRegisterId,
        shiftId: checkoutShiftId,
        cashierId: auth.user.id,
      },
      payload: normalizedCheckoutPayload,
    });

    if (claimResult.status === "conflict") {
      await db.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        actorUserId: auth.user.id,
        action: "pos.checkout.idempotency_conflict",
        entityType: "pos_checkout_attempt",
        entityId: claimResult.attempt.id,
        beforeData: {
          requestFingerprint: claimResult.attempt.requestFingerprint,
          attemptStatus: claimResult.attempt.status,
        },
        afterData: {
          requestFingerprint: claimResult.fingerprint,
        },
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source: "pos.checkout",
          idempotencyKey,
        },
        createdAt: new Date(),
      });

      return checkoutFailure(
        "Kode checkout yang sama digunakan untuk isi transaksi yang berbeda. Reset payment lalu proses sebagai transaksi baru.",
        {
          idempotencyKey: "Checkout attempt bertabrakan dengan payload lain.",
        },
        "idempotency_conflict",
      );
    }

    if (
      claimResult.status === "completed" ||
      claimResult.status === "processing"
    ) {
      const recoveryStatus = await getPosCheckoutRecoveryStatus({
        auth,
        idempotencyKey,
        recordRepairAudit: true,
      });

      if (recoveryStatus.status === "completed") {
        await db.insert(auditLogs).values({
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          actorUserId: auth.user.id,
          action: "pos.checkout.replayed",
          entityType: "sale",
          entityId: recoveryStatus.sale.id,
          beforeData: null,
          afterData: {
            invoiceNumber: recoveryStatus.sale.invoiceNumber,
            attemptId: claimResult.attempt.id,
          },
          ipAddress: requestMetadata.ipAddress,
          userAgent: requestMetadata.userAgent,
          metadata: {
            source: "pos.checkout",
            idempotencyKey,
          },
          createdAt: new Date(),
        });

        return checkoutSuccess({
          message: `Transaksi ${recoveryStatus.sale.invoiceNumber} sudah berhasil diproses dan dipulihkan.`,
          sale: recoveryStatus.sale,
          recovery: "replayed",
        });
      }

      return checkoutProcessing(idempotencyKey, recoveryStatus.message);
    }

    claimedAttemptId = claimResult.attempt.id;
    claimedAttemptCount = claimResult.attempt.attemptCount;
    const checkoutFingerprint = claimResult.fingerprint;

    const createdSale = await db.transaction(async (transaction) => {
      const now = new Date();

      const [register] = await transaction
        .select({
          id: registers.id,
          code: registers.code,
          name: registers.name,
          outletId: registers.outletId,
        })
        .from(registers)
        .where(
          and(
            eq(registers.id, checkoutRegisterId),
            eq(registers.outletId, primaryOutlet.id),
            eq(registers.isActive, true),
          ),
        )
        .limit(1);

      if (!register) {
        throw new CheckoutValidationError(DEFAULT_POS_REGISTER_MISSING_MESSAGE);
      }

      const [activeShift] = await transaction
        .select({
          id: shifts.id,
          status: shifts.status,
        })
        .from(shifts)
        .where(
          and(
            eq(shifts.id, checkoutShiftId),
            eq(shifts.outletId, primaryOutlet.id),
            eq(shifts.registerId, register.id),
            eq(shifts.status, "open"),
          ),
        )
        .limit(1)
        .for("update");

      if (!activeShift) {
        throw new CheckoutValidationError(
          "Shift checkout sudah tidak aktif. Periksa status transaksi sebelum membuat transaksi baru.",
        );
      }

      const activeManualProfileIds = Array.from(
        new Set(
          normalizedPayments
            .map((payment) => payment.manualPaymentProfileId)
            .filter((profileId): profileId is string => Boolean(profileId)),
        ),
      );

      if (activeManualProfileIds.length > 0) {
        const activeProfileRows = await transaction
          .select({ id: manualPaymentProfiles.id })
          .from(manualPaymentProfiles)
          .where(
            and(
              eq(manualPaymentProfiles.organizationId, auth.organization.id),
              eq(manualPaymentProfiles.outletId, primaryOutlet.id),
              eq(manualPaymentProfiles.isActive, true),
              inArray(manualPaymentProfiles.id, activeManualProfileIds),
              or(
                isNull(manualPaymentProfiles.registerId),
                eq(manualPaymentProfiles.registerId, register.id),
              ),
            ),
          );

        if (activeProfileRows.length !== activeManualProfileIds.length) {
          throw new CheckoutValidationError(
            "Salah satu akun/terminal pembayaran sudah dinonaktifkan atau tidak sesuai register. Pilih ulang preset payment.",
          );
        }
      }

      const selectedCustomer = customerId
        ? (
            await transaction
              .select({
                id: customers.id,
                customerCode: customers.customerCode,
                fullName: customers.fullName,
                phone: customers.phone,
                email: customers.email,
              })
              .from(customers)
              .where(
                and(
                  eq(customers.id, customerId),
                  eq(customers.organizationId, auth.organization.id),
                  eq(customers.isActive, true),
                ),
              )
              .limit(1)
          )[0]
        : null;

      if (customerId && !selectedCustomer) {
        throw new CheckoutValidationError(
          "Customer yang dipilih tidak ditemukan atau sudah tidak aktif.",
        );
      }

      let customerDepositRunningBalance = 0;

      if (customerDepositUsedAmount > 0 || customerDepositInAmount > 0) {
        if (!selectedCustomer) {
          throw new CheckoutValidationError(
            "Dana Titip wajib memakai customer terdaftar.",
          );
        }

        customerDepositRunningBalance = await lockCustomerDepositBalance(
          transaction,
          {
            organizationId: auth.organization.id,
            outletId: primaryOutlet.id,
            customerId: selectedCustomer.id,
          },
        );

        if (customerDepositUsedAmount > customerDepositRunningBalance) {
          throw new CheckoutValidationError(
            "Saldo Dana Titip customer tidak mencukupi untuk transaksi ini.",
          );
        }
      }

      const itemRows = await transaction
        .select({
          id: productItems.id,
          sku: productItems.sku,
          barcode: productItems.barcode,
          qrValue: productItems.qrValue,
          serialNumber: productItems.serialNumber,
          currentOutletId: productItems.currentOutletId,
          weightGram: productItems.weightGram,
          purityPercent: productItems.purityPercent,
          exchangePurityPercent: productItems.exchangePurityPercent,
          size: productItems.size,
          color: productItems.color,
          gemstone: productItems.gemstone,
          deductionPerGram: productItems.deductionPerGram,
          sellingAmount: productItems.sellingAmount,
          costAmount: productItems.costAmount,
          imageKey: productItems.imageKey,
          availability: productItems.availability,
          condition: productItems.condition,
          locationState: productItems.locationState,
          isActive: productItems.isActive,
          productMasterId: productMasters.id,
          productCode: productMasters.code,
          itemDisplayName: productItems.displayName,
          masterProductName: productMasters.name,
          productName: sql<string>`coalesce(${productItems.displayName}, ${productMasters.name})`,
          productImageKey: productMasters.imageKey,
          productStatus: productMasters.status,
          categoryId: productCategories.id,
          categoryCode: productCategories.code,
          categoryName: productCategories.name,
          categoryIsActive: productCategories.isActive,
        })
        .from(productItems)
        .innerJoin(
          productMasters,
          eq(productItems.productMasterId, productMasters.id),
        )
        .innerJoin(
          productCategories,
          eq(productMasters.categoryId, productCategories.id),
        )
        .where(
          and(
            eq(productItems.organizationId, auth.organization.id),
            inArray(productItems.id, itemIds),
          ),
        );

      if (itemRows.length !== itemIds.length) {
        throw new CheckoutValidationError(
          "Sebagian item tidak ditemukan. Refresh POS lalu coba ulang.",
        );
      }

      const activeHeldRows = await transaction
        .select({
          productItemId: posHeldCartItems.productItemId,
          holdNumber: posHeldCarts.holdNumber,
          title: posHeldCarts.title,
        })
        .from(posHeldCartItems)
        .innerJoin(posHeldCarts, eq(posHeldCartItems.heldCartId, posHeldCarts.id))
        .where(
          and(
            inArray(posHeldCartItems.productItemId, itemIds),
            eq(posHeldCartItems.isActive, true),
            eq(posHeldCarts.organizationId, auth.organization.id),
            eq(posHeldCarts.outletId, primaryOutlet.id),
            eq(posHeldCarts.status, "active"),
          ),
        )
        .limit(1);

      const activeHeldItem = activeHeldRows[0];

      if (activeHeldItem) {
        const heldItem = itemRows.find((item) => item.id === activeHeldItem.productItemId);
        throw new CheckoutValidationError(
          `${heldItem?.sku ?? "Item"} sedang ditahan di ${activeHeldItem.holdNumber}${activeHeldItem.title ? ` (${activeHeldItem.title})` : ""}. Resume atau batalkan hold tersebut sebelum checkout.`,
        );
      }

      const itemMap = new Map(itemRows.map((item) => [item.id, item]));
      const orderedItems = itemIds.map((itemId) => itemMap.get(itemId));

      for (const item of orderedItems) {
        if (!item) {
          throw new CheckoutValidationError(
            "Ada item transaksi yang tidak ditemukan.",
          );
        }

        if (!item.isActive) {
          throw new CheckoutValidationError(
            `${item.sku} tidak aktif atau sudah diarsipkan.`,
          );
        }

        if (item.productStatus !== "active" || !item.categoryIsActive) {
          throw new CheckoutValidationError(
            `${item.sku} belum bisa dijual karena produk/kategori belum aktif.`,
          );
        }

        if (item.currentOutletId !== primaryOutlet.id) {
          throw new CheckoutValidationError(
            `${item.sku} tidak berada di outlet aktif POS ini.`,
          );
        }

        if (
          item.availability !== "available" ||
          !["good", "used"].includes(item.condition) ||
          item.locationState !== "outlet"
        ) {
          throw new CheckoutValidationError(
            `${item.sku} sudah tidak tersedia untuk dijual. Refresh POS lalu cek ulang.`,
          );
        }

      }

      const resolvedPricing = await resolvePosTransactionPricing({
        transaction,
        organizationId: auth.organization.id,
        at: now,
        items: orderedItems as NonNullable<(typeof orderedItems)[number]>[],
        pricingInputs,
      });

      if (resolvedPricing.some((pricing) => pricing.rateChanged)) {
        throw new CheckoutValidationError(
          "Harga standar berubah setelah pembayaran disiapkan. Kembali ke cart lalu klik Lanjut ke Pembayaran lagi agar item yang mengikuti rate global menggunakan harga terbaru.",
        );
      }

      const pricingMap = new Map(
        resolvedPricing.map((pricing) => [pricing.itemId, pricing]),
      );
      const pricingOverrides = orderedItems.flatMap((item) => {
        const pricing = pricingMap.get(item!.id);

        if (!pricing || pricing.priceSource !== "manual_override") {
          return [];
        }

        const globalPrice = pricing.activePricePerGram
          ? Number(pricing.activePricePerGram)
          : null;
        const transactionPrice = Number(pricing.pricePerGram);

        return [
          {
            itemId: item!.id,
            sku: item!.sku,
            purityPercent: item!.purityPercent,
            globalPricePerGram: pricing.activePricePerGram,
            pricePerGram: pricing.pricePerGram,
            differencePerGram:
              globalPrice !== null &&
              Number.isSafeInteger(globalPrice) &&
              Number.isSafeInteger(transactionPrice)
                ? String(transactionPrice - globalPrice)
                : null,
          },
        ];
      });
      const basePriceOverrides = orderedItems.flatMap((item) => {
        const pricing = pricingMap.get(item!.id);

        if (!pricing || pricing.basePriceSource !== "manual_override") {
          return [];
        }

        return [
          {
            itemId: item!.id,
            sku: item!.sku,
            calculatedBasePriceAmount: String(pricing.calculatedBasePriceAmount),
            basePriceAmount: String(pricing.basePriceAmount),
            differenceAmount: String(
              pricing.basePriceAmount - pricing.calculatedBasePriceAmount,
            ),
          },
        ];
      });
      const weightCorrections = orderedItems.flatMap((item) => {
        const pricing = pricingMap.get(item!.id);

        if (!pricing || pricing.weightSource !== "reweighed") {
          return [];
        }

        return [
          {
            itemId: item!.id,
            sku: item!.sku,
            beforeWeightGram: pricing.storedWeightGram,
            afterWeightGram: pricing.transactionWeightGram,
          },
        ];
      });

      const subtotalAmount = resolvedPricing.reduce(
        (total, pricing) => total + pricing.basePriceAmount,
        0,
      );
      const approvedDiscountAmount = resolvedPricing.reduce(
        (total, pricing) => total + pricing.discountAmount,
        0,
      );
      const additionalFeeAmount = resolvedPricing.reduce(
        (total, pricing) =>
          total + pricing.laborAmount + pricing.adjustmentAmount,
        0,
      );
      const tradeInCashPayoutAmount = normalizedPayments.reduce(
        (total, payment) => total + getTradeInCashPayoutAmount(payment.amount, payment.tradeInValueAmount),
        0,
      );
      const financialReconciliation = reconcileCheckoutFinancials({
        subtotalAmount,
        discountAmount: approvedDiscountAmount,
        additionalFeeAmount,
        customerDepositUsedAmount,
        customerDepositInAmount,
        paymentAmounts: normalizedPayments.map((payment) => payment.amount),
        tradeInAmount: normalizedPayments
          .filter((payment) => payment.method === "trade_in")
          .reduce((total, payment) => total + payment.amount, 0),
        tradeInCashPayoutAmount,
      });

      if (!financialReconciliation.ok) {
        if (financialReconciliation.code === "non_positive_total") {
          throw new CheckoutValidationError(
            "Total transaksi tidak valid. Periksa pricing setiap item.",
          );
        }

        if (financialReconciliation.code === "deposit_exceeds_total") {
          throw new CheckoutValidationError(
            "Dana Titip digunakan tidak boleh lebih besar dari total transaksi.",
          );
        }

        if (financialReconciliation.code === "payment_mismatch") {
          throw new CheckoutValidationError(
            `Total pembayaran eksternal harus sama dengan ${formatServerCurrency(financialReconciliation.expectedAmount ?? 0)} setelah Dana Titip.`,
          );
        }

        if (financialReconciliation.code === "trade_in_exceeds_total") {
          throw new CheckoutValidationError(
            "Nilai Tukar Tambah tidak boleh melebihi total belanja setelah penggunaan saldo. Dana Titip baru harus dibayar melalui Cash, EDC, atau Transfer.",
          );
        }

        throw new CheckoutValidationError(
          "Total pembayaran eksternal tidak valid setelah Dana Titip.",
        );
      }

      const { totalAmount, externalPaymentDueAmount } = financialReconciliation;
      const cashPaidAmount = normalizedPayments
        .filter((payment) => payment.method === "cash")
        .reduce((total, payment) => total + payment.amount, 0);

      const invoiceNumber = generateInvoiceNumber({
        outletCode: primaryOutlet.code,
        date: now,
        timeZone: auth.organization.timezone,
      });

      const saleRows = await transaction
        .insert(sales)
        .values({
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          registerId: register.id,
          shiftId: activeShift.id,
          customerId: selectedCustomer?.id ?? null,
          cashierId: auth.user.id,
          invoiceNumber,
          idempotencyKey,
          checkoutFingerprint,
          status: "completed",
          subtotalAmount: String(subtotalAmount),
          discountAmount: String(approvedDiscountAmount),
          discountReason: null,
          additionalFeeAmount: String(additionalFeeAmount),
          totalAmount: String(totalAmount),
          completedAt: now,
          notes: saleNote,
          createdAt: now,
          updatedAt: now,
        })
        .returning({
          id: sales.id,
          invoiceNumber: sales.invoiceNumber,
          totalAmount: sales.totalAmount,
        });

      const sale = saleRows[0];

      if (!sale) {
        throw new Error("SALE_INSERT_FAILED");
      }

      await transaction.insert(saleItems).values(
        orderedItems.map((item, index) => {
          const pricing = pricingMap.get(item!.id);

          if (!pricing) {
            throw new PosTransactionPricingError(
              `Pricing ${item!.sku} tidak ditemukan saat checkout.`,
            );
          }

          return {
            saleId: sale.id,
            productItemId: item!.id,
            lineNumber: index + 1,
            listPriceAmount: String(pricing.basePriceAmount),
            discountAmount: String(pricing.discountAmount),
            finalPriceAmount: String(pricing.finalPriceAmount),
            costAmountSnapshot: item!.costAmount,
            snapshot: {
              sku: item!.sku,
              barcode: item!.barcode,
              qrValue: item!.qrValue,
              serialNumber: item!.serialNumber,
              productMasterId: item!.productMasterId,
              productCode: item!.productCode,
              itemDisplayName: item!.itemDisplayName,
              masterProductName: item!.masterProductName,
              productName: item!.productName,
              categoryId: item!.categoryId,
              categoryCode: item!.categoryCode,
              categoryName: item!.categoryName,
              storedWeightGram: pricing.storedWeightGram,
              weightGram: pricing.transactionWeightGram,
              weightSource: pricing.weightSource,
              purityPercent: item!.purityPercent,
              exchangePurityPercent: item!.exchangePurityPercent,
              size: item!.size,
              color: item!.color,
              gemstone: item!.gemstone,
              deductionPerGram: item!.deductionPerGram,
              priceSource: pricing.priceSource,
              globalPricePerGram: pricing.activePricePerGram,
              pricePerGram: pricing.pricePerGram,
              basePriceSource: pricing.basePriceSource,
              calculatedBasePriceAmount: String(pricing.calculatedBasePriceAmount),
              basePriceAmount: String(pricing.basePriceAmount),
              discountAmount: String(pricing.discountAmount),
              laborAmount: String(pricing.laborAmount),
              adjustmentAmount: String(pricing.adjustmentAmount),
              finalPriceAmount: String(pricing.finalPriceAmount),
              sellingAmount: item!.sellingAmount,
              costAmountSnapshot: item!.costAmount,
              imageKey: item!.imageKey,
              productImageKey: item!.productImageKey,
            },
            createdAt: now,
          };
        }),
      );

      const itemClaim = await claimProductItemsForSale(transaction, {
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        itemIds,
        now,
      });

      if (!itemClaim.allClaimed) {
        throw new CheckoutValidationError(
          "Sebagian item sudah berubah status saat checkout. Transaksi dibatalkan, refresh POS lalu coba ulang.",
        );
      }

      for (const correction of weightCorrections) {
        await transaction
          .update(productItems)
          .set({
            weightGram: correction.afterWeightGram,
            updatedAt: now,
          })
          .where(
            and(
              eq(productItems.organizationId, auth.organization.id),
              eq(productItems.id, correction.itemId),
            ),
          );
      }

      if (weightCorrections.length > 0) {
        await transaction.insert(auditLogs).values(
          weightCorrections.map((correction) => ({
            organizationId: auth.organization.id,
            outletId: primaryOutlet.id,
            actorUserId: auth.user.id,
            action: "product_item.weight_reweighed_at_sale",
            entityType: "product_item",
            entityId: correction.itemId,
            beforeData: {
              weightGram: correction.beforeWeightGram,
            },
            afterData: {
              weightGram: correction.afterWeightGram,
            },
            ipAddress: requestMetadata.ipAddress,
            userAgent: requestMetadata.userAgent,
            metadata: {
              source: "pos.checkout",
              saleId: sale.id,
              invoiceNumber,
              sku: correction.sku,
            },
            createdAt: now,
          })),
        );
      }

      await transaction.insert(inventoryMovements).values(
        orderedItems.map((item) => ({
          organizationId: auth.organization.id,
          itemId: item!.id,
          movementType: "sale" as const,
          fromOutletId: primaryOutlet.id,
          toOutletId: null,
          referenceType: "sale",
          referenceId: sale.id,
          reason: `Terjual melalui POS ${invoiceNumber}.`,
          metadata: {
            invoiceNumber,
            registerId: register.id,
            shiftId: activeShift.id,
            cashierId: auth.user.id,
            storedWeightGram: pricingMap.get(item!.id)?.storedWeightGram ?? null,
            transactionWeightGram: pricingMap.get(item!.id)?.transactionWeightGram ?? null,
            weightSource: pricingMap.get(item!.id)?.weightSource ?? null,
            priceSource: pricingMap.get(item!.id)?.priceSource ?? null,
            globalPricePerGram: pricingMap.get(item!.id)?.activePricePerGram ?? null,
            pricePerGram: pricingMap.get(item!.id)?.pricePerGram ?? null,
            basePriceSource: pricingMap.get(item!.id)?.basePriceSource ?? null,
            calculatedBasePriceAmount:
              pricingMap.get(item!.id)?.calculatedBasePriceAmount ?? null,
            basePriceAmount: pricingMap.get(item!.id)?.basePriceAmount ?? null,
            finalPriceAmount: pricingMap.get(item!.id)?.finalPriceAmount ?? null,
          },
          performedBy: auth.user.id,
          approvedBy: null,
          occurredAt: now,
          createdAt: now,
        })),
      );

      if (normalizedPayments.length > 0) {
        await transaction.insert(payments).values(
          normalizedPayments.map((payment) => ({
            saleId: sale.id,
            method: payment.method,
            provider: getPaymentProvider({
              method: payment.method,
              provider: payment.provider,
            }),
            amount: String(payment.amount),
            status: "paid" as const,
            providerReference: null,
            manualPaymentProfileId: payment.manualPaymentProfileId,
            verifiedBy: auth.user.id,
            verifiedAt: now,
            paidAt: now,
            metadata: {
              source: "pos.simple_payment_v1",
              methodLabel: manualPaymentMethodLabels[payment.method],
              ...(payment.tradeInWeightGram ? { tradeInWeightGram: payment.tradeInWeightGram } : {}),
              ...(payment.tradeInValueAmount !== undefined ? { tradeInValueAmount: payment.tradeInValueAmount } : {}),
              receivedAmount: payment.receivedAmount,
              changeAmount: payment.changeAmount,
              note: payment.note,
              customerDepositUsedAmount: String(customerDepositUsedAmount),
              customerDepositInAmount: String(customerDepositInAmount),
              manualPaymentProfile: payment.manualPaymentProfileId
                ? {
                    id: payment.manualPaymentProfileId,
                    code: payment.manualPaymentProfileCode,
                    name: payment.manualPaymentProfileName,
                  }
                : null,
            },
            createdAt: now,
            updatedAt: now,
          })),
        );
      }

      if (cashPaidAmount > 0) {
        await transaction.insert(cashMovements).values({
          shiftId: activeShift.id,
          type: "cash_sale",
          amount: String(cashPaidAmount),
          referenceType: "sale",
          referenceId: sale.id,
          reason: `Pembayaran cash transaksi ${invoiceNumber}.`,
          createdBy: auth.user.id,
          createdAt: now,
        });
      }

      if (tradeInCashPayoutAmount > 0) {
        await transaction.insert(cashMovements).values({
          shiftId: activeShift.id,
          type: "cash_out",
          amount: String(tradeInCashPayoutAmount),
          referenceType: TRADE_IN_PAYOUT_REFERENCE,
          referenceId: sale.id,
          reason: `Selisih tunai Tukar Tambah ${invoiceNumber}.`,
          createdBy: auth.user.id,
          createdAt: now,
        });
      }

      if (cashPaidAmount !== tradeInCashPayoutAmount) {
        await transaction
          .update(shifts)
          .set({
            expectedCash: sql`coalesce(${shifts.expectedCash}, ${shifts.openingCash}) + ${cashPaidAmount - tradeInCashPayoutAmount}`,
            updatedAt: now,
          })
          .where(eq(shifts.id, activeShift.id));
      }

      if (selectedCustomer && customerDepositUsedAmount > 0) {
        const nextBalance = customerDepositRunningBalance - customerDepositUsedAmount;

        await transaction.insert(customerDepositLedger).values({
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          customerId: selectedCustomer.id,
          saleId: sale.id,
          paymentId: null,
          cashMovementId: null,
          entryType: "deposit_used",
          direction: "debit",
          amount: String(customerDepositUsedAmount),
          balanceAfter: String(nextBalance),
          idempotencyKey: `pos:${idempotencyKey}:customer_deposit_used`,
          referenceType: "sale",
          referenceId: sale.id,
          description: `Dana Titip digunakan untuk transaksi ${invoiceNumber}.`,
          metadata: {
            source: "pos.checkout",
            invoiceNumber,
            subtotalAmount: String(subtotalAmount),
            discountAmount: String(approvedDiscountAmount),
            additionalFeeAmount: String(additionalFeeAmount),
            totalAmount: String(totalAmount),
            externalPaymentDueAmount: String(externalPaymentDueAmount),
          },
          createdBy: auth.user.id,
          occurredAt: now,
          createdAt: now,
        });

        customerDepositRunningBalance = nextBalance;
      }

      if (selectedCustomer && customerDepositInAmount > 0) {
        const nextBalance = customerDepositRunningBalance + customerDepositInAmount;

        await transaction.insert(customerDepositLedger).values({
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          customerId: selectedCustomer.id,
          saleId: sale.id,
          paymentId: null,
          cashMovementId: null,
          entryType: "deposit_in",
          direction: "credit",
          amount: String(customerDepositInAmount),
          balanceAfter: String(nextBalance),
          idempotencyKey: `pos:${idempotencyKey}:customer_deposit_in`,
          referenceType: "sale",
          referenceId: sale.id,
          description: `Dana Titip masuk dari transaksi ${invoiceNumber}.`,
          metadata: {
            source: "pos.checkout",
            invoiceNumber,
            subtotalAmount: String(subtotalAmount),
            discountAmount: String(approvedDiscountAmount),
            additionalFeeAmount: String(additionalFeeAmount),
            totalAmount: String(totalAmount),
            externalPaymentDueAmount: String(externalPaymentDueAmount),
          },
          createdBy: auth.user.id,
          occurredAt: now,
          createdAt: now,
        });
      }

      await transaction.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        actorUserId: auth.user.id,
        action: "sale.completed",
        entityType: "sale",
        entityId: sale.id,
        beforeData: null,
        afterData: {
          saleId: sale.id,
          invoiceNumber,
          outletId: primaryOutlet.id,
          outletCode: primaryOutlet.code,
          registerId: register.id,
          registerCode: register.code,
          shiftId: activeShift.id,
          cashierId: auth.user.id,
          customerId: selectedCustomer?.id ?? null,
          customerCode: selectedCustomer?.customerCode ?? null,
          customerName: selectedCustomer?.fullName ?? null,
          itemCount: itemIds.length,
          manualPriceOverrideCount: pricingOverrides.length,
          pricingOverrides,
          manualBasePriceOverrideCount: basePriceOverrides.length,
          basePriceOverrides,
          reweighedItemCount: weightCorrections.length,
          weightCorrections,
          subtotalAmount: String(subtotalAmount),
          discountAmount: String(approvedDiscountAmount),
          discountReason: null,
          discountApprovalId: null,
          additionalFeeAmount: String(additionalFeeAmount),
          totalAmount: String(totalAmount),
          customerDepositUsedAmount: String(customerDepositUsedAmount),
          customerDepositInAmount: String(customerDepositInAmount),
          externalPaymentDueAmount: String(externalPaymentDueAmount),
          ...(tradeInCashPayoutAmount > 0 ? { tradeInCashPayoutAmount: String(tradeInCashPayoutAmount) } : {}),
          payments: normalizedPayments.map((payment) => ({
            method: payment.method,
            amount: String(payment.amount),
            ...(payment.tradeInValueAmount !== undefined ? { tradeInValueAmount: String(payment.tradeInValueAmount) } : {}),
            provider: payment.provider,
            reference: payment.reference,
            changeAmount: payment.changeAmount,
          })),
        },
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source: "pos.checkout",
          idempotencyKey,
          manualPriceOverrideCount: pricingOverrides.length,
          manualBasePriceOverrideCount: basePriceOverrides.length,
          reweighedItemCount: weightCorrections.length,
          customerId: selectedCustomer?.id ?? null,
          discountApprovalId: null,
          customerDepositUsedAmount: String(customerDepositUsedAmount),
          customerDepositInAmount: String(customerDepositInAmount),
        },
        createdAt: now,
      });

      const totalWeightGram = resolvedPricing.reduce((total, pricing) => {
        const weight = Number(pricing.transactionWeightGram);
        return Number.isFinite(weight) ? total + weight : total;
      }, 0);

      await publishSaleCompletedNotificationInTransaction(transaction, {
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        outletCode: primaryOutlet.code,
        outletName: primaryOutlet.name,
        registerId: register.id,
        registerCode: register.code,
        shiftId: activeShift.id,
        cashierId: auth.user.id,
        cashierName: auth.user.fullName,
        saleId: sale.id,
        invoiceNumber,
        subtotalAmount,
        discountAmount: approvedDiscountAmount,
        totalAmount,
        itemCount: itemIds.length,
        totalWeightGram,
        payments: normalizedPayments.map((payment) => ({
          method: payment.method,
          methodLabel: manualPaymentMethodLabels[payment.method],
          amount: payment.amount,
          provider: payment.provider,
        })),
        occurredAt: now,
      });

      if (claimResult.replay) {
        await publishSaleRecoveryNotificationInTransaction(transaction, {
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          cashierId: auth.user.id,
          saleId: sale.id,
          invoiceNumber,
          totalAmount,
          idempotencyKey,
          recoveryReason: "checkout_retry",
          occurredAt: now,
          source: "pos.checkout.reclaimed_attempt",
        });
      }

      const receiptCertificateJob = await createHardwareJobV2InTransaction(
        transaction,
        {
          organizationId: auth.organization.id,
          outletId: primaryOutlet.id,
          registerId: register.id,
          createdByUserId: auth.user.id,
          jobType: "print_receipt_certificate",
          mode: "automatic",
          payload: buildReceiptDocumentPayloadV2({
            saleId: sale.id,
            invoiceNumber,
            requestSource: "pos.checkout",
            documentProfileId: RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
            renderMode: await getOutletReceiptPrintMode(auth.organization.id, primaryOutlet.id, transaction),
            reprint: false,
            requestedAt: now,
          }),
          idempotencyKey: `receipt:${sale.id}:initial`,
          sourceType: "sale",
          sourceId: sale.id,
          now,
          audit: {
            source: "pos.checkout",
            requestId: idempotencyKey,
            ipAddress: requestMetadata.ipAddress,
            userAgent: requestMetadata.userAgent,
          },
        },
      );

      return {
        ...sale,
        receiptCertificateJobId: receiptCertificateJob.job.id,
        tradeInCashPayoutAmount,
      };
    });

    try {
      await markPosCheckoutAttemptCompleted({
        attemptId: claimResult.attempt.id,
        attemptCount: claimResult.attempt.attemptCount,
        saleId: createdSale.id,
      });
    } catch (attemptUpdateError) {
      console.error("Failed to finalize POS checkout attempt", {
        attemptId: claimResult.attempt.id,
        saleId: createdSale.id,
        error: attemptUpdateError,
      });
    }

    revalidatePath("/pos");
    revalidatePath("/pos/pelanggan");
    revalidatePath("/pos/transaksi");
    revalidatePath("/admin/pelanggan");
    revalidatePath("/admin/penjualan");
    revalidatePath(`/admin/penjualan/${createdSale.id}`);
    revalidatePath("/admin/inventaris");
    revalidatePath("/admin/operasional/shift");
    revalidatePath("/admin/operasional/kas");
    revalidatePath("/admin/operasional/hardware");
    revalidatePath("/admin");

    return checkoutSuccess({
      message: claimResult.replay
        ? `Transaksi ${createdSale.invoiceNumber} berhasil diproses ulang secara aman.`
        : `Transaksi ${createdSale.invoiceNumber} berhasil diselesaikan.`,
      sale: {
        id: createdSale.id,
        invoiceNumber: createdSale.invoiceNumber,
        totalAmount: createdSale.totalAmount,
        receiptCertificateJobId: createdSale.receiptCertificateJobId,
        ...(createdSale.tradeInCashPayoutAmount > 0 ? { tradeInCashPayoutAmount: createdSale.tradeInCashPayoutAmount } : {}),
      },
      recovery: claimResult.replay ? "replayed" : "created",
    });
  } catch (error) {
    if (claimedAttemptId) {
      const recoveryStatus = await getPosCheckoutRecoveryStatus({
        auth,
        idempotencyKey,
        recordRepairAudit: true,
      }).catch(() => null);

      if (recoveryStatus?.status === "completed") {
        return checkoutSuccess({
          message: `Transaksi ${recoveryStatus.sale.invoiceNumber} sebenarnya sudah berhasil dan berhasil dipulihkan.`,
          sale: recoveryStatus.sale,
          recovery: "replayed",
        });
      }
    }

    if (error instanceof CheckoutValidationError || error instanceof PosTransactionPricingError) {
      if (claimedAttemptId && claimedAttemptCount !== null) {
        await markPosCheckoutAttemptFailed({
          attemptId: claimedAttemptId,
          attemptCount: claimedAttemptCount,
          errorCode: "validation_error",
          errorMessage: error.message,
        }).catch(() => undefined);
      }

      return checkoutFailure(error.message, undefined, "validation_error");
    }

    const systemErrorMessage = getSystemErrorMessage(error);

    if (claimedAttemptId && claimedAttemptCount !== null) {
      await markPosCheckoutAttemptFailed({
        attemptId: claimedAttemptId,
        attemptCount: claimedAttemptCount,
        errorCode: "system_error",
        errorMessage: systemErrorMessage,
      }).catch(() => undefined);
    }

    console.error("Failed to complete POS checkout", {
      message: systemErrorMessage,
      error,
    });

    if (process.env.NODE_ENV !== "production") {
      return checkoutFailure(
        `Transaksi belum bisa diselesaikan karena terjadi kendala sistem: ${systemErrorMessage}`,
        undefined,
        "system_error",
      );
    }

    return checkoutFailure(
      "Transaksi belum bisa diselesaikan karena terjadi kendala sistem. Periksa status transaksi sebelum mencoba kembali.",
      undefined,
      "system_error",
    );
  }
}



export async function reprintPosReceiptCertificateAction(formData: FormData) {
  const auth = await requirePermission("pos.access");
  const saleId = readText(formData, "saleId");
  const requestId = readText(formData, "requestId");
  const returnTo = readText(formData, "returnTo");

  if (!UUID_PATTERN.test(saleId)) {
    redirectPosTransactionsWithFeedback({
      returnTo,
      type: "error",
      message: "Transaksi tidak valid untuk cetak ulang invoice.",
    });
  }

  if (!UUID_PATTERN.test(requestId)) {
    redirectPosTransactionsWithFeedback({
      returnTo,
      type: "error",
      message: "Request cetak ulang invoice tidak valid.",
    });
  }

  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

  if (!primaryOutlet) {
    redirectPosTransactionsWithFeedback({
      returnTo,
      type: "error",
      message:
        "Outlet aktif tidak ditemukan. Hubungi manager/admin untuk mengatur akses outlet staff ini.",
    });
  }

  const [sale] = await db
    .select({
      id: sales.id,
      outletId: sales.outletId,
      registerId: sales.registerId,
      invoiceNumber: sales.invoiceNumber,
      totalAmount: sales.totalAmount,
      status: sales.status,
    })
    .from(sales)
    .where(
      and(
        eq(sales.id, saleId),
        eq(sales.organizationId, auth.organization.id),
        eq(sales.outletId, primaryOutlet.id),
        eq(sales.status, "completed"),
      ),
    )
    .limit(1);

  if (!sale) {
    redirectPosTransactionsWithFeedback({
      returnTo,
      type: "error",
      message:
        "Transaksi tidak ditemukan untuk outlet aktif ini, atau statusnya belum completed.",
    });
  }

  const now = new Date();
  const agentRows = await db
    .select({
      id: hardwareAgents.id,
      status: hardwareAgents.status,
      isActive: hardwareAgents.isActive,
      lastSeenAt: hardwareAgents.lastSeenAt,
    })
    .from(hardwareAgents)
    .where(
      and(
        eq(hardwareAgents.organizationId, auth.organization.id),
        eq(hardwareAgents.outletId, sale.outletId),
        eq(hardwareAgents.registerId, sale.registerId),
        eq(hardwareAgents.isActive, true),
      ),
    );

  const queueState = getHardwareAgentQueueState(agentRows, now);

  if (queueState === "not_configured") {
    redirectPosTransactionsWithFeedback({
      returnTo,
      type: "error",
      message:
        "Belum ada Hardware Hub aktif untuk register transaksi ini. Hubungkan Mini PC Hardware Hub sebelum cetak ulang invoice.",
    });
  }

  let feedbackType: "success" | "info";
  let feedbackMessage: string;

  try {
    const result = await createHardwareJobV2({
      organizationId: auth.organization.id,
      outletId: sale.outletId,
      registerId: sale.registerId,
      createdByUserId: auth.user.id,
      jobType: "print_receipt_certificate",
      mode: "manual",
      payload: buildReceiptDocumentPayloadV2({
        saleId: sale.id,
        invoiceNumber: sale.invoiceNumber,
        requestSource: "pos.transaction_detail",
        documentProfileId: RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
        renderMode: await getOutletReceiptPrintMode(auth.organization.id, sale.outletId),
        reprint: true,
        requestedAt: now,
      }),
      idempotencyKey: `receipt:${sale.id}:reprint:${requestId}`,
      sourceType: "sale",
      sourceId: sale.id,
      now,
      audit: {
        source: "pos.transaction_detail",
        requestId,
        reason: `Cetak ulang invoice ${sale.invoiceNumber}.`,
      },
    });

    revalidatePath(POS_TRANSACTIONS_PATH);
    revalidatePath("/admin/operasional/hardware");
    revalidatePath("/admin");

    feedbackType = queueState === "online" ? "success" : "info";
    feedbackMessage = getReprintQueuedMessage({
      invoiceNumber: sale.invoiceNumber,
      duplicate: result.duplicate,
      queueState,
    });
  } catch (error) {
    console.error("Failed to queue POS receipt/certificate reprint", error);

    redirectPosTransactionsWithFeedback({
      returnTo,
      type: "error",
      message:
        "Cetak ulang invoice belum bisa dibuat karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    });
  }

  redirectPosTransactionsWithFeedback({
    returnTo,
    type: feedbackType,
    message: feedbackMessage,
  });
}

export async function closePosShiftAction(
  _previousState: PosShiftActionState,
  formData: FormData,
): Promise<PosShiftActionState> {
  const auth = await requirePermission("shifts.manage");

  const shiftId = readText(formData, "shiftId");
  const registerId = readText(formData, "registerId");
  const actualCashInput = readText(formData, "actualCash");
  const varianceReason = readText(formData, "varianceReason");
  const actualCash = parseShiftClosingActualCash(actualCashInput);

  const fieldErrors: Record<string, string> = {};

  if (!UUID_PATTERN.test(shiftId)) {
    fieldErrors.shiftId = "Shift POS tidak valid.";
  }

  if (!UUID_PATTERN.test(registerId)) {
    fieldErrors.registerId = "Register POS tidak valid.";
  }

  if (!Number.isFinite(actualCash) || actualCash < 0) {
    fieldErrors.actualCash = "Kas fisik aktual harus berupa nominal positif atau nol.";
  }

  if (actualCash > 10_000_000_000) {
    fieldErrors.actualCash = "Kas fisik aktual terlalu besar.";
  }

  if (varianceReason.length > 500) {
    fieldErrors.varianceReason = "Catatan selisih maksimal 500 karakter.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return failure("Periksa kembali data tutup shift.", fieldErrors);
  }

  const requestMetadata = await getRequestMetadata();

  try {
    await closeShiftWithReconciliation({
      auth,
      shiftId,
      actualCash,
      varianceReason,
      requestMetadata,
      source: "pos.close_shift",
    });
  } catch (error) {
    if (error instanceof ShiftClosingError) {
      return failure(error.message);
    }

    console.error("Failed to close POS shift", error);

    return failure(
      "Shift belum bisa ditutup karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    );
  }

  revalidatePath("/pos");
  revalidatePath("/admin/operasional/shift");
  revalidatePath("/admin/operasional/kas");

  revalidatePath("/admin/laporan/closing");
  redirect(closingReportHref(shiftId));
}

export async function resolvePosShiftClosingAction(
  _previousState: PosShiftActionState,
  formData: FormData,
): Promise<PosShiftActionState> {
  const auth = await requirePermission("shifts.manage");
  const intent = readText(formData, "intent");
  if (intent === "continue") return reopenShiftFromForm(auth, formData, "pos");

  const shiftId = readText(formData, "shiftId");
  if (intent !== "finish" || !UUID_PATTERN.test(shiftId)) {
    return failure("Pilihan closing shift tidak valid.");
  }

  try {
    await finishPosShift({
      auth,
      shiftId,
      closedAt: readText(formData, "closedAt"),
      requestMetadata: await getRequestMetadata(),
    });
    revalidatePath("/pos");
    return success("Shift selesai.");
  } catch (error) {
    if (error instanceof PosShiftFinishError) return failure(error.message);
    console.error("Failed to acknowledge POS shift closing", error);
    return failure("Shift belum bisa ditandai selesai. Coba lagi.");
  }
}

export async function reopenClosingReportAction(
  _previousState: PosShiftActionState,
  formData: FormData,
): Promise<PosShiftActionState> {
  const auth = await requirePermission("shifts.manage");
  const result = await reopenShiftFromForm(auth, formData, "report");
  if (result.status === "success") {
    redirect(hasPermission(auth, "pos.access") ? "/pos/shift" : "/admin/operasional/shift");
  }
  return result;
}

async function reopenShiftFromForm(
  auth: AuthContext,
  formData: FormData,
  entryPoint: "pos" | "report",
): Promise<PosShiftActionState> {
  try {
    const shiftId = readText(formData, "shiftId");

    if (!UUID_PATTERN.test(shiftId)) {
      return failure("Shift yang akan dibuka kembali tidak valid.");
    }
    const result = await reopenClosedShift({
      auth,
      shiftId,
      ...(entryPoint === "pos"
        ? { posClosedAt: readText(formData, "closedAt") }
        : { reason: readText(formData, "reason") }),
      source: "pos.reopen_shift",
      requestMetadata: await getRequestMetadata(),
    });

    revalidatePath("/pos");
    revalidatePath("/pos/shift");
    revalidatePath("/admin/operasional/shift");
    revalidatePath("/admin/operasional/kas");
    revalidatePath("/admin/pengaturan/integrasi/telegram");
    revalidatePath("/admin/laporan/closing");

    return success(
      `Shift ${result.businessDate} berhasil dilanjutkan pada shift yang sama.`,
    );
  } catch (error) {
    if (error instanceof ShiftReopenError) {
      return failure(error.message);
    }
    console.error("Failed to reopen POS shift", error);
    return failure(
      "Shift belum bisa dibuka kembali karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    );
  }
}

export async function openPosShiftAction(
  _previousState: PosShiftActionState,
  formData: FormData,
): Promise<PosShiftActionState> {
  const auth = await requirePermission("shifts.manage");

  const primaryOutlet =
    auth.outlets.find((outlet) => outlet.isPrimary) ?? auth.outlets[0];

  if (!primaryOutlet) {
    return failure(
      "Outlet aktif tidak ditemukan. Hubungi manager/admin untuk mengatur akses outlet staff ini.",
    );
  }

  const registerId = readText(formData, "registerId");
  const openingCashInput = readText(formData, "openingCash");
  const note = readText(formData, "note");
  const openingCash = parseCashAmount(openingCashInput);

  const fieldErrors: Record<string, string> = {};

  if (!UUID_PATTERN.test(registerId)) {
    fieldErrors.registerId = "Register POS tidak valid.";
  }

  if (!Number.isFinite(openingCash) || openingCash < 0) {
    fieldErrors.openingCash = "Modal kas awal harus berupa nominal positif.";
  }

  if (openingCash > 1_000_000_000) {
    fieldErrors.openingCash = "Modal kas awal terlalu besar untuk dibuka dari POS.";
  }

  if (note.length > 240) {
    fieldErrors.note = "Catatan maksimal 240 karakter.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return failure("Periksa kembali data buka shift.", fieldErrors);
  }

  const registerRows = await db
    .select({
      id: registers.id,
      code: registers.code,
      name: registers.name,
      outletId: registers.outletId,
    })
    .from(registers)
    .where(
      and(
        eq(registers.id, registerId),
        eq(registers.outletId, primaryOutlet.id),
        eq(registers.isActive, true),
        eq(registers.isHardwareHub, true),
      ),
    )
    .limit(1);

  const register = registerRows[0];

  if (!register) {
    return failure(DEFAULT_POS_REGISTER_SHIFT_MESSAGE);
  }

  const activeShiftRows = await db
    .select({
      id: shifts.id,
      status: shifts.status,
    })
    .from(shifts)
    .where(
      and(
        eq(shifts.outletId, primaryOutlet.id),
        eq(shifts.registerId, register.id),
        inArray(shifts.status, ["open", "closing"]),
      ),
    )
    .limit(1);

  if (activeShiftRows[0]) {
    revalidatePath("/pos");

    return success("Shift untuk register ini sudah aktif. POS akan diperbarui.");
  }

  const requestMetadata = await getRequestMetadata();
  const telegramRuntime = getTelegramRuntimeOutboxConfig();

  try {
    await db.transaction(async (transaction) => {
      const now = new Date();
      const businessDate = getBusinessDateKey(now, auth.organization.timezone);
      const openingCashAmount = String(openingCash);

      const shiftRows = await transaction
        .insert(shifts)
        .values({
          outletId: primaryOutlet.id,
          registerId: register.id,
          openedBy: auth.user.id,
          status: "open",
          businessDate,
          openingCash: openingCashAmount,
          expectedCash: openingCashAmount,
          openedAt: now,
          updatedAt: now,
        })
        .returning({ id: shifts.id });

      const shift = shiftRows[0];

      if (!shift) {
        throw new Error("SHIFT_INSERT_FAILED");
      }

      await transaction.insert(cashMovements).values({
        shiftId: shift.id,
        type: "opening_balance",
        amount: openingCashAmount,
        referenceType: "shift",
        referenceId: shift.id,
        reason: note || "Modal kas awal shift POS.",
        createdBy: auth.user.id,
        createdAt: now,
      });

      await transaction.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        actorUserId: auth.user.id,
        action: "shift.open",
        entityType: "shift",
        entityId: shift.id,
        beforeData: null,
        afterData: {
          shiftId: shift.id,
          outletId: primaryOutlet.id,
          outletCode: primaryOutlet.code,
          registerId: register.id,
          registerCode: register.code,
          registerName: register.name,
          businessDate,
          openingCash: openingCashAmount,
          note: note || null,
        },
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source: "pos.open_shift",
        },
      });

      await enqueueTelegramOpeningNotification(transaction, {
        integrationEnabled: telegramRuntime.enabled,
        maxAttempts: telegramRuntime.maxAttempts,
        organizationId: auth.organization.id,
        outletId: primaryOutlet.id,
        outletCode: primaryOutlet.code,
        outletName: primaryOutlet.name,
        shiftId: shift.id,
        businessDate,
        cashierId: auth.user.id,
        cashierName: auth.user.fullName,
        openedAt: now,
        openingCash: openingCashAmount,
      });
    });
  } catch (error) {
    if (isPostgresUniqueViolation(error, "shifts_outlet_business_date_uq")) {
      return failure(
        "Shift untuk tanggal operasional hari ini sudah pernah dibuka. Muat ulang POS untuk melihat statusnya.",
      );
    }
    console.error("Failed to open POS shift", error);

    return failure(
      "Shift belum bisa dibuka karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    );
  }

  revalidatePath("/pos");
  revalidatePath("/admin/operasional/shift");
  revalidatePath("/admin/operasional/kas");

  return success(`Shift ${register.name} berhasil dibuka.`);
}
