"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { db } from "@/db";
import { auditLogs, cashMovements, outlets, registers, shifts } from "@/db/schema";
import {
  CASH_MOVEMENT_CATEGORY_MAX_LENGTH,
  isUuid,
  normalizeCashMovementCategory,
  type AdminCashMovementActionState,
  type ManualCashMovementType,
} from "@/features/cash-movements/contracts";
import { notifyManualCashMovementCreated } from "@/features/notifications/cash";
import {
  hasAnyPermission,
  hasPermission,
  requireAnyPermission,
  requirePermission,
  type AuthContext,
} from "@/lib/auth/session";
import { getClientIp } from "@/lib/http/client-ip";
import { parseCashAmountInput } from "@/lib/shifts/cash-reconciliation";

const CASH_DASHBOARD_PATH = "/admin/operasional/kas";
const MAX_CASH_MOVEMENT_AMOUNT = 99_999_999_999;

function failure(
  message: string,
  fieldErrors?: Record<string, string>,
): AdminCashMovementActionState {
  return {
    status: "error",
    message,
    fieldErrors,
  };
}

function redirectWithMessage(type: "success" | "error", message: string): never {
  const params = new URLSearchParams({ type, message });

  redirect(`${CASH_DASHBOARD_PATH}?${params.toString()}`);
}

function readText(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}

function parseManualMovementType(value: string): ManualCashMovementType | null {
  if (value === "cash_in" || value === "cash_out") {
    return value;
  }

  return null;
}

function formatMoney(value: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(value);
}

async function getRequestMetadata() {
  const headerStore = await headers();

  return {
    ipAddress: getClientIp(headerStore),
    userAgent: headerStore.get("user-agent"),
  };
}

function ensureCashManagementAccess(auth: AuthContext) {
  if (!hasAnyPermission(auth, ["shifts.manage", "payments.manage"])) {
    return false;
  }

  return true;
}

function revalidateCashPages() {
  revalidatePath("/admin");
  revalidatePath(CASH_DASHBOARD_PATH);
  revalidatePath("/admin/operasional/shift");
  revalidatePath("/pos");
  revalidatePath("/pos/shift");
}

export async function createAdminCashMovementAction(
  _previousState: AdminCashMovementActionState,
  formData: FormData,
): Promise<AdminCashMovementActionState> {
  const auth = await requirePermission("admin.access");

  if (!ensureCashManagementAccess(auth)) {
    return failure("Akun ini belum memiliki akses untuk mencatat pergerakan kas.");
  }
  const result = await recordCashMovement(auth, formData, "admin.cash_movements.create");
  if (result.status === "success") redirectWithMessage("success", result.message ?? "");
  return result;
}

export async function createQuickCashMovementAction(
  _previousState: AdminCashMovementActionState,
  formData: FormData,
): Promise<AdminCashMovementActionState> {
  const auth = await requireAnyPermission(["admin.access", "pos.access"]);
  if (hasPermission(auth, "admin.access") && ensureCashManagementAccess(auth)) {
    return recordCashMovement(auth, formData, "admin.cash_movements.create");
  }
  if (hasPermission(auth, "pos.access") && hasPermission(auth, "shifts.manage")) {
    return recordCashMovement(auth, formData, "pos.cash_movements.create");
  }
  return failure("Akun ini belum memiliki akses untuk mencatat pergerakan kas.");
}

async function recordCashMovement(
  auth: AuthContext,
  formData: FormData,
  source: "admin.cash_movements.create" | "pos.cash_movements.create",
): Promise<AdminCashMovementActionState> {
  const shiftId = readText(formData, "shiftId");
  const type = parseManualMovementType(readText(formData, "type"));
  const rawAmount = readText(formData, "amount");
  const amount = /^\d+(?:\.\d{3})*$/.test(rawAmount) ? parseCashAmountInput(rawAmount) : Number.NaN;
  const category = type === "cash_out"
    ? normalizeCashMovementCategory(readText(formData, "category"))
    : null;
  const note = readText(formData, "reason").slice(0, 500);
  const reason = note || category || "";

  const fieldErrors: Record<string, string> = {};

  if (!isUuid(shiftId)) {
    fieldErrors.shiftId = "Pilih shift kasir yang valid.";
  }

  if (!type) {
    fieldErrors.type = "Pilih tipe kas masuk atau kas keluar.";
  }
  if (type === "cash_out") {
    if (!category || !/[^\s\p{C}]/u.test(category)) {
      fieldErrors.category = "Isi kategori kas keluar.";
    } else if (category.length > CASH_MOVEMENT_CATEGORY_MAX_LENGTH) {
      fieldErrors.category = `Kategori maksimal ${CASH_MOVEMENT_CATEGORY_MAX_LENGTH} karakter.`;
    } else if (/\p{Cc}/u.test(category)) {
      fieldErrors.category = "Kategori mengandung karakter yang tidak valid.";
    }
  }

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    fieldErrors.amount = "Nominal kas harus lebih dari 0.";
  } else if (amount > MAX_CASH_MOVEMENT_AMOUNT) {
    fieldErrors.amount = "Nominal kas terlalu besar.";
  }

  if ((type === "cash_in" || note) && note.length < 5) {
    fieldErrors.reason = "Catatan/alasan minimal 5 karakter.";
  }

  if (Object.keys(fieldErrors).length > 0 || !type) {
    return failure("Periksa kembali data pergerakan kas.", fieldErrors);
  }

  const outletIds = auth.outlets.map((outlet) => outlet.id);

  if (outletIds.length === 0) {
    return failure("Akun ini belum terhubung ke outlet aktif.");
  }

  const shiftRows = await db
    .select({
      id: shifts.id,
      outletId: outlets.id,
      outletCode: outlets.code,
      outletName: outlets.name,
      registerId: registers.id,
      registerCode: registers.code,
      registerName: registers.name,
    })
    .from(shifts)
    .innerJoin(outlets, eq(shifts.outletId, outlets.id))
    .innerJoin(registers, eq(shifts.registerId, registers.id))
    .where(
      and(
        eq(shifts.id, shiftId),
        eq(shifts.status, "open"),
        eq(outlets.organizationId, auth.organization.id),
        inArray(shifts.outletId, outletIds),
      ),
    )
    .limit(1);

  const shift = shiftRows[0];

  if (!shift) {
    return failure(
      "Shift tidak ditemukan, sudah ditutup, atau bukan bagian dari outlet yang bisa kamu akses.",
      { shiftId: "Pilih shift aktif lain." },
    );
  }

  const requestMetadata = await getRequestMetadata();
  let createdMovementId: string | null = null;

  try {
    createdMovementId = await db.transaction(async (transaction) => {
      const [activeShift] = await transaction.select({ id: shifts.id })
        .from(shifts)
        .where(and(eq(shifts.id, shift.id), eq(shifts.status, "open")))
        .for("update");
      if (!activeShift) return null;

      const now = new Date();
      const movementRows = await transaction
        .insert(cashMovements)
        .values({
          shiftId: shift.id,
          type,
          amount: String(amount),
          referenceType: "manual",
          referenceId: null,
          reason,
          categoryLabel: category,
          createdBy: auth.user.id,
          createdAt: now,
        })
        .returning({ id: cashMovements.id });

      const movement = movementRows[0];

      if (!movement) {
        throw new Error("CASH_MOVEMENT_INSERT_FAILED");
      }

      const expectedCashDelta = type === "cash_in" ? amount : -amount;

      await transaction
        .update(shifts)
        .set({
          expectedCash: sql`coalesce(${shifts.expectedCash}, ${shifts.openingCash}) + ${expectedCashDelta}`,
          updatedAt: now,
        })
        .where(eq(shifts.id, shift.id));

      await transaction.insert(auditLogs).values({
        organizationId: auth.organization.id,
        outletId: shift.outletId,
        actorUserId: auth.user.id,
        action: "cash_movement.create",
        entityType: "cash_movement",
        entityId: movement.id,
        beforeData: null,
        afterData: {
          cashMovementId: movement.id,
          shiftId: shift.id,
          outletId: shift.outletId,
          outletCode: shift.outletCode,
          registerId: shift.registerId,
          registerCode: shift.registerCode,
          type,
          amount,
          reason,
          category,
          expectedCashDelta,
        },
        ipAddress: requestMetadata.ipAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          source,
        },
      });

      return movement.id;
    });
  } catch (error) {
    console.error("Failed to create admin cash movement", error);

    return failure(
      "Pergerakan kas belum bisa dicatat karena terjadi kendala sistem. Coba ulang atau hubungi admin.",
    );
  }

  if (!createdMovementId) {
    return failure("Shift sudah ditutup. Pilih shift yang aktif.");
  }

  await notifyManualCashMovementCreated({
    organizationId: auth.organization.id,
    outletId: shift.outletId,
    shiftId: shift.id,
    movementId: createdMovementId,
    type,
    amount,
    reason,
    outletName: shift.outletName,
    registerName: shift.registerName,
    createdByName: auth.user.fullName,
  });

  revalidateCashPages();

  const directionLabel = type === "cash_in" ? "Kas masuk" : "Kas keluar";

  return {
    status: "success",
    message: `${directionLabel} ${formatMoney(amount)} berhasil dicatat untuk ${shift.outletName} / ${shift.registerName}.`,
  };
}
