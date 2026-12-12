import { and, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { auditLogs, outlets, shifts } from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { getBusinessDateKey } from "@/lib/time/business-time";

const FINISH_ACTION = "shift.finish_pos";

export class PosShiftFinishError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PosShiftFinishError";
  }
}

export async function hasPosShiftBeenFinished(
  client: Pick<typeof db, "select">,
  organizationId: string,
  shiftId: string,
  closedAt: string,
) {
  const [event] = await client
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(and(
      eq(auditLogs.organizationId, organizationId),
      eq(auditLogs.entityType, "shift"),
      eq(auditLogs.entityId, shiftId),
      eq(auditLogs.action, FINISH_ACTION),
      eq(sql<string>`${auditLogs.metadata}->>'closedAt'`, closedAt),
    ))
    .limit(1);

  return Boolean(event);
}

export async function finishPosShift({
  auth,
  shiftId,
  closedAt,
  requestMetadata,
  now,
}: {
  auth: AuthContext;
  shiftId: string;
  closedAt: string;
  requestMetadata: { ipAddress: string | null; userAgent: string | null };
  now?: Date;
}) {
  if (!auth.permissionCodes.includes("shifts.manage")) {
    throw new PosShiftFinishError("Menyelesaikan shift membutuhkan akses pengelolaan shift.");
  }

  await db.transaction(async (transaction) => {
    const [shift] = await transaction
      .select({ outletId: shifts.outletId, closedAt: shifts.closedAt, businessDate: shifts.businessDate })
      .from(shifts)
      .innerJoin(outlets, eq(outlets.id, shifts.outletId))
      .where(and(
        eq(shifts.id, shiftId),
        eq(shifts.status, "closed"),
        eq(outlets.organizationId, auth.organization.id),
      ))
      .limit(1)
      .for("update", { of: shifts });

    const finishedAt = now ?? new Date();
    if (
      !shift?.closedAt ||
      shift.closedAt.toISOString() !== closedAt ||
      shift.businessDate !== getBusinessDateKey(finishedAt, auth.organization.timezone) ||
      !auth.outlets.some((outlet) => outlet.id === shift.outletId)
    ) {
      throw new PosShiftFinishError("Status closing sudah berubah. Muat ulang POS untuk melihat shift terbaru.");
    }

    if (await hasPosShiftBeenFinished(transaction, auth.organization.id, shiftId, closedAt)) return;

    await transaction.insert(auditLogs).values({
      organizationId: auth.organization.id,
      outletId: shift.outletId,
      actorUserId: auth.user.id,
      action: FINISH_ACTION,
      entityType: "shift",
      entityId: shiftId,
      ipAddress: requestMetadata.ipAddress,
      userAgent: requestMetadata.userAgent,
      metadata: { closedAt },
      createdAt: finishedAt,
    });
  });
}
