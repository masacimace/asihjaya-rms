import { and, eq, gte, isNull, lte, or } from "drizzle-orm";

import { db } from "@/db";
import {
  auditLogs,
  financeClosingSnapshots,
  outlets,
  registers,
  shifts,
  telegramDeliveryOutbox,
} from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { hasPosShiftBeenFinished } from "@/lib/shifts/pos-shift-finish";
import { canContinuePosShift } from "@/lib/shifts/pos-shift-rules";
import { getBusinessDateKey } from "@/lib/time/business-time";
import { transitionTelegramDelivery } from "@/server/integrations/telegram/telegram-outbox-repository";
import type { SupersededTelegramReportType } from "@/server/integrations/telegram/telegram-shift-reopen-report";

export class ShiftReopenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShiftReopenError";
  }
}

type RequestMetadata = {
  ipAddress: string | null;
  userAgent: string | null;
};

export type ReopenShiftInput = {
  auth: AuthContext;
  shiftId: string;
  requestMetadata: RequestMetadata;
  source: "pos.reopen_shift";
  now?: Date;
} & (
  | { reason: string; posClosedAt?: never }
  | { reason?: never; posClosedAt: string }
);

export type ReopenShiftResult = {
  id: string;
  outletId: string;
  registerId: string;
  businessDate: string;
  closingRevision: number;
  cancelledDeliveryCount: number;
  previouslySentReportTypes: SupersededTelegramReportType[];
  reopenNoticeStatus:
    | "not_required"
    | "integration_disabled"
    | "destination_unavailable"
    | "enqueued"
    | "duplicate";
};

function normalizeReason(value: string): string {
  const reason = value.trim();
  if (reason.length < 5) {
    throw new ShiftReopenError("Alasan melanjutkan shift wajib diisi minimal 5 karakter.");
  }
  if (reason.length > 500) {
    throw new ShiftReopenError("Alasan melanjutkan shift maksimal 500 karakter.");
  }
  return reason;
}

export async function reopenClosedShift({
  auth,
  shiftId,
  reason,
  posClosedAt,
  requestMetadata,
  source,
  now: requestTime,
}: ReopenShiftInput): Promise<ReopenShiftResult> {
  if (!auth.permissionCodes.includes("shifts.manage")) {
    throw new ShiftReopenError(
      "Melanjutkan shift hari ini membutuhkan permission shifts.manage.",
    );
  }

  const normalizedReason = normalizeReason(reason ?? "Shift dilanjutkan dari halaman utama POS.");
  const accessibleOutletIds = new Set(auth.outlets.map((outlet) => outlet.id));
  return db.transaction(async (transaction) => {
    const [shift] = await transaction
      .select({
        id: shifts.id,
        outletId: shifts.outletId,
        registerId: shifts.registerId,
        status: shifts.status,
        businessDate: shifts.businessDate,
        openedAt: shifts.openedAt,
        openingCash: shifts.openingCash,
        expectedCash: shifts.expectedCash,
        actualCash: shifts.actualCash,
        cashVariance: shifts.cashVariance,
        varianceReason: shifts.varianceReason,
        closedBy: shifts.closedBy,
        closedAt: shifts.closedAt,
        outletCode: outlets.code,
        outletName: outlets.name,
        registerCode: registers.code,
        registerName: registers.name,
      })
      .from(shifts)
      .innerJoin(outlets, eq(shifts.outletId, outlets.id))
      .innerJoin(registers, eq(shifts.registerId, registers.id))
      .where(
        and(
          eq(shifts.id, shiftId),
          eq(outlets.organizationId, auth.organization.id),
        ),
      )
      .limit(1)
      .for("update");

    if (!shift || !accessibleOutletIds.has(shift.outletId)) {
      throw new ShiftReopenError("Shift tidak ditemukan atau bukan akses outlet kamu.");
    }
    if (shift.status !== "closed") {
      throw new ShiftReopenError("Hanya shift yang sudah ditutup yang dapat dilanjutkan kembali.");
    }
    if (!shift.businessDate || !shift.closedAt || !shift.closedBy) {
      throw new ShiftReopenError("Data penutupan shift belum lengkap dan tidak aman untuk dibuka kembali.");
    }
    const now = requestTime ?? new Date();
    const currentBusinessDate = getBusinessDateKey(now, auth.organization.timezone);
    if (shift.businessDate !== currentBusinessDate) {
      throw new ShiftReopenError(
        `Shift hanya dapat dilanjutkan pada tanggal operasional yang sama (${shift.businessDate}).`,
      );
    }
    if (posClosedAt !== undefined) {
      if (shift.closedAt.toISOString() !== posClosedAt) {
        throw new ShiftReopenError("Status closing sudah berubah. Muat ulang POS untuk melihat shift terbaru.");
      }
      if (
        !canContinuePosShift(shift.closedAt, auth.organization.timezone) ||
        await hasPosShiftBeenFinished(transaction, auth.organization.id, shiftId, posClosedAt)
      ) {
        throw new ShiftReopenError("Untuk membuka kembali shift ini, gunakan Koreksi closing di laporan.");
      }
    }

    const [financeSnapshot] = await transaction
      .select({
        id: financeClosingSnapshots.id,
        revision: financeClosingSnapshots.revision,
      })
      .from(financeClosingSnapshots)
      .where(
        and(
          eq(financeClosingSnapshots.shiftId, shift.id),
          isNull(financeClosingSnapshots.supersededAt),
        ),
      )
      .limit(1)
      .for("update");

    if (!financeSnapshot) {
      throw new ShiftReopenError(
        "Snapshot finance penutupan aktif tidak ditemukan. Reopen diblokir agar audit keuangan tetap konsisten.",
      );
    }

    const affectedDeliveries = await transaction
      .select({
        id: telegramDeliveryOutbox.id,
        reportType: telegramDeliveryOutbox.reportType,
        status: telegramDeliveryOutbox.status,
        attemptCount: telegramDeliveryOutbox.attemptCount,
        maxAttempts: telegramDeliveryOutbox.maxAttempts,
      })
      .from(telegramDeliveryOutbox)
      .where(
        and(
          eq(telegramDeliveryOutbox.organizationId, auth.organization.id),
          eq(telegramDeliveryOutbox.outletId, shift.outletId),
          or(
            and(
              eq(telegramDeliveryOutbox.reportType, "closing_daily"),
              eq(telegramDeliveryOutbox.businessDate, shift.businessDate),
            ),
            and(
              eq(telegramDeliveryOutbox.reportType, "weekly"),
              lte(telegramDeliveryOutbox.periodStart, shift.businessDate),
              gte(telegramDeliveryOutbox.periodEnd, shift.businessDate),
            ),
            and(
              eq(telegramDeliveryOutbox.reportType, "monthly"),
              lte(telegramDeliveryOutbox.periodStart, shift.businessDate),
              gte(telegramDeliveryOutbox.periodEnd, shift.businessDate),
            ),
          ),
        ),
      )
      .for("update");

    if (affectedDeliveries.some((delivery) => delivery.status === "processing")) {
      throw new ShiftReopenError(
        "Laporan Telegram penutupan sedang diproses. Tunggu sebentar lalu coba buka kembali shift agar status laporan tidak ambigu.",
      );
    }

    let cancelledDeliveryCount = 0;
    for (const delivery of affectedDeliveries) {
      if (
        delivery.status !== "pending" &&
        delivery.status !== "retry" &&
        delivery.status !== "failed"
      ) {
        continue;
      }

      await transitionTelegramDelivery(transaction, {
        deliveryId: delivery.id,
        from: delivery.status,
        to: "cancelled",
        attemptCount: delivery.attemptCount,
        maxAttempts: delivery.maxAttempts,
        lastErrorCode: "SHIFT_REOPENED",
        lastErrorMessage: "Delivery dibatalkan karena shift dibuka kembali sebelum final closing.",
      });
      cancelledDeliveryCount += 1;
    }

    const previouslySentReportTypes = [
      ...new Set(
        affectedDeliveries
          .filter((delivery) => delivery.status === "sent")
          .map((delivery) => delivery.reportType)
          .filter(
            (reportType): reportType is SupersededTelegramReportType =>
              reportType === "closing_daily" ||
              reportType === "weekly" ||
              reportType === "monthly",
          ),
      ),
    ];

    await transaction
      .update(financeClosingSnapshots)
      .set({
        supersededAt: now,
        supersededByUserId: auth.user.id,
        supersededReason: normalizedReason,
      })
      .where(
        and(
          eq(financeClosingSnapshots.id, financeSnapshot.id),
          isNull(financeClosingSnapshots.supersededAt),
        ),
      );

    const [reopenedShift] = await transaction
      .update(shifts)
      .set({
        status: "open",
        closedBy: null,
        actualCash: null,
        cashVariance: null,
        varianceReason: null,
        closedAt: null,
        updatedAt: now,
      })
      .where(and(eq(shifts.id, shift.id), eq(shifts.status, "closed")))
      .returning({ id: shifts.id });

    if (!reopenedShift) {
      throw new ShiftReopenError(
        "Shift sudah berubah status. Refresh halaman lalu cek ulang sebelum reopen.",
      );
    }

    const reopenNoticeStatus: ReopenShiftResult["reopenNoticeStatus"] =
      "not_required";

    await transaction.insert(auditLogs).values({
      organizationId: auth.organization.id,
      outletId: shift.outletId,
      actorUserId: auth.user.id,
      action: "shift.reopen",
      entityType: "shift",
      entityId: shift.id,
      beforeData: {
        status: "closed",
        businessDate: shift.businessDate,
        closedBy: shift.closedBy,
        closedAt: shift.closedAt.toISOString(),
        actualCash: shift.actualCash,
        cashVariance: shift.cashVariance,
        varianceReason: shift.varianceReason,
        financeSnapshotId: financeSnapshot.id,
        closingRevision: financeSnapshot.revision,
      },
      afterData: {
        status: "open",
        businessDate: shift.businessDate,
        shiftId: shift.id,
        outletCode: shift.outletCode,
        registerCode: shift.registerCode,
        expectedCash: shift.expectedCash,
        cancelledDeliveryCount,
        previouslySentReportTypes,
        reopenNoticeStatus,
      },
      reason: normalizedReason,
      ipAddress: requestMetadata.ipAddress,
      userAgent: requestMetadata.userAgent,
      metadata: {
        source,
        reopenedAt: now.toISOString(),
      },
      createdAt: now,
    });

    return {
      id: shift.id,
      outletId: shift.outletId,
      registerId: shift.registerId,
      businessDate: shift.businessDate,
      closingRevision: financeSnapshot.revision,
      cancelledDeliveryCount,
      previouslySentReportTypes,
      reopenNoticeStatus,
    };
  });
}
