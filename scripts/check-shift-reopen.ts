import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildClosingReportFigures } from "../src/features/closing-reports/figures";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const schemaSource = read("src/db/schema/index.ts");
const reopenSource = read("src/lib/shifts/shift-reopen.ts");
const closingSource = read("src/lib/shifts/shift-closing.ts");
const controlsSource = read(
  "src/components/pos/workspace/pos-shift-controls.tsx",
);
const pageSource = read("src/app/(pos)/pos/page.tsx");
const dailySource = read(
  "src/server/integrations/telegram/telegram-daily-service.ts",
);
const weeklySource = read(
  "src/server/integrations/telegram/telegram-weekly-service.ts",
);
const monthlySource = read(
  "src/server/integrations/telegram/telegram-monthly-service.ts",
);

const closingFigures = buildClosingReportFigures({
  salesAmount: "5000000",
  saleItems: [
    { invoice: "INV-1", snapshot: { sku: "A", weightGram: "4.980", storedWeightGram: "5.000", purityPercent: "40", color: "Putih" } },
    { invoice: "INV-1", snapshot: { sku: "B", weightGram: "10.125", categoryCode: "PRECIOUS_METAL" } },
    { invoice: "INV-2", snapshot: { sku: "C", weightGram: "0.001", purityPercent: "30" } },
    { invoice: "INV-2", snapshot: { sku: "D", purityPercent: "70" } },
  ],
  buybackAmount: "800000",
  buybackItems: [{ weightGram: "2.140" }],
  payments: [
    { method: "cash", provider: null, amount: "2000000", metadata: {} },
    { method: "trade_in", provider: null, amount: "1500000", metadata: { tradeInWeightGram: "4.000" } },
    { method: "trade_in", provider: null, amount: "500000", metadata: {} },
    { method: "bank_transfer", provider: "Bank BCA", amount: "750000", metadata: {} },
    { method: "debit_card", provider: "manual", amount: "250000", metadata: { manualPaymentProfile: { name: "EDC BCA" } } },
  ],
  cashOut: [
    { category: "meal", amount: "75000" },
    { category: null, categoryLabel: "  UANG   MAKAN ", amount: "5000" },
    { category: null, categoryLabel: "Biaya transport operasional", amount: "20000" },
    { category: null, categoryLabel: "biaya transport operasional", amount: "5000" },
  ],
});
assert.deepEqual(closingFigures.sales, { amount: "5000000", grams: "15.106", missingWeight: 1 });
assert.deepEqual(closingFigures.incoming, { amount: "2800000", grams: "6.140" });
assert.deepEqual(closingFigures.tradeIn, { amount: "2000000", grams: "4.000", missingWeight: 1 });
assert.equal(closingFigures.atm.amount, "1000000");
assert.equal(closingFigures.atm.banks.find((row) => row.label === "BCA")?.amount, "1000000");
assert.equal(closingFigures.soldByWeight.find((row) => row.label === "40% SA")?.grams, "4.980");
assert.equal(closingFigures.soldByWeight.find((row) => row.label === "LM")?.grams, "10.125");
assert.deepEqual(closingFigures.reweigh, {
  grams: "-0.020",
  items: [{ invoice: "INV-1", sku: "A", before: "5.000", after: "4.980", difference: "-0.020" }],
});
assert.deepEqual(closingFigures.expenses, [
  { label: "Biaya transport operasional", amount: "25000" },
  { label: "Uang makan", amount: "80000" },
]);

function contains(source: string, value: string, label: string) {
  assert.ok(source.includes(value), `${label} belum ditemukan.`);
}

contains(
  schemaSource,
  '"shifts_outlet_business_date_uq"',
  "unique business-date shift tetap dipertahankan",
);
contains(
  schemaSource,
  'revision: integer("revision").default(1).notNull()',
  "finance revision",
);
contains(
  schemaSource,
  'supersededAt: timestamp("superseded_at"',
  "finance superseded marker",
);
contains(
  schemaSource,
  '"finance_closing_snapshots_current_shift_uq"',
  "single current finance snapshot",
);
contains(
  schemaSource,
  '"shift_reopened"',
  "Telegram shift_reopened report type",
);
contains(
  reopenSource,
  'auth.permissionCodes.includes("shifts.manage")',
  "same-day continuation permission guard",
);
contains(
  reopenSource,
  "shift.businessDate !== currentBusinessDate",
  "same business-date guard",
);
contains(
  reopenSource,
  'delivery.status === "processing"',
  "Telegram in-flight ambiguity guard",
);
contains(reopenSource, 'to: "cancelled"', "unsent closing cancellation");
contains(reopenSource, "supersededAt: now", "finance snapshot supersede");
contains(reopenSource, 'status: "open"', "same shift reopen");
contains(reopenSource, 'action: "shift.reopen"', "reopen audit");
assert.equal(
  reopenSource.includes('reportType: "shift_reopened"'),
  false,
  "Reopen tidak boleh mengirim correction message ke owner.",
);
contains(
  reopenSource,
  '"not_required"',
  "reopen notice tetap kompatibel tetapi selalu silent",
);
contains(controlsSource, "Lanjutkan Shift Hari Ini", "POS same-day continuation UI");
contains(
  pageSource,
  'canContinueShift={auth.permissionCodes.includes("shifts.manage")}',
  "POS continuation permission exposure",
);
contains(
  dailySource,
  "financeClosingSnapshots.revision",
  "daily revisioned finance persistence",
);
contains(
  weeklySource,
  "isNull(financeClosingSnapshots.supersededAt)",
  "weekly current snapshot only",
);
contains(
  monthlySource,
  "isNull(financeClosingSnapshots.supersededAt)",
  "monthly current snapshot only",
);
assert.equal(
  reopenSource.includes("sendMessage("),
  false,
  "Reopen tidak boleh mengirim HTTP Telegram secara langsung.",
);
assert.equal(
  reopenSource.includes("fetch("),
  false,
  "Reopen tidak boleh melakukan HTTP request.",
);
assert.equal(
  closingSource.includes("DELETE FROM finance_closing_snapshots"),
  false,
  "Closing history tidak boleh dihapus.",
);

async function checkDatabase() {
  assert.ok(
    process.env.DATABASE_URL?.trim(),
    "DATABASE_URL wajib untuk --database.",
  );

  const { and, eq, isNull } = await import("drizzle-orm");
  const { db } = await import("@/db");
  const {
    auditLogs,
    cashMovements,
    financeClosingSnapshots,
    organizations,
    outlets,
    registers,
    shifts,
    telegramDeliveryOutbox,
    telegramDestinations,
    telegramReportSettings,
    users,
  } = await import("@/db/schema");
  const { getBusinessDateKey, getStartOfBusinessDay } = await import("@/lib/time/business-time");
  const { getPosInitialData } = await import("@/features/pos/queries");
  const { finishPosShift, PosShiftFinishError } = await import("@/lib/shifts/pos-shift-finish");
  const { transitionTelegramDelivery } =
    await import("@/server/integrations/telegram/telegram-outbox-repository");
  const { reopenClosedShift, ShiftReopenError } =
    await import("@/lib/shifts/shift-reopen");
  const { closeShiftWithReconciliation } =
    await import("@/lib/shifts/shift-closing");

  const organizationId = randomUUID();
  const outletId = randomUUID();
  const registerId = randomUUID();
  const managerId = randomUUID();
  const cashierId = randomUUID();
  const shiftId = randomUUID();
  const destinationId = randomUUID();
  const timezone = "Asia/Jakarta";
  const businessDate = getBusinessDateKey(new Date(), timezone);
  const openedAt = new Date(`${businessDate}T09:00:00+07:00`);
  const closedAt = new Date(`${businessDate}T17:29:59+07:00`);
  const closingCutoff = new Date(`${businessDate}T17:30:00+07:00`);
  const afterClosing = new Date(`${businessDate}T17:45:00+07:00`);
  const nextDay = getStartOfBusinessDay(openedAt, timezone, 1);

  await db.transaction(async (tx) => {
    await tx.insert(organizations).values({
      id: organizationId,
      name: "Controlled Reopen Test",
      slug: `controlled-reopen-${organizationId.slice(0, 8)}`,
      timezone: "Asia/Jakarta",
    });
    await tx
      .insert(outlets)
      .values({
        id: outletId,
        organizationId,
        code: "CRT",
        name: "Controlled Reopen Outlet",
      });
    await tx
      .insert(registers)
      .values({
        id: registerId,
        outletId,
        code: "POS-1",
        name: "POS 1",
        isHardwareHub: true,
      });
    await tx.insert(users).values([
      {
        id: managerId,
        organizationId,
        email: `manager-${managerId.slice(0, 8)}@example.test`,
        username: `manager_${managerId.slice(0, 8)}`,
        fullName: "Manager Reopen",
      },
      {
        id: cashierId,
        organizationId,
        email: `cashier-${cashierId.slice(0, 8)}@example.test`,
        username: `cashier_${cashierId.slice(0, 8)}`,
        fullName: "Cashier Reopen",
      },
    ]);
    await tx.insert(shifts).values({
      id: shiftId,
      outletId,
      registerId,
      openedBy: cashierId,
      closedBy: managerId,
      status: "closed",
      businessDate,
      openingCash: "500000",
      expectedCash: "500000",
      actualCash: "500000",
      cashVariance: "0",
      openedAt,
      closedAt,
    });
    await tx.insert(cashMovements).values({
      shiftId,
      type: "opening_balance",
      amount: "500000",
      referenceType: "shift",
      referenceId: shiftId,
      reason: "Opening balance test",
      createdBy: cashierId,
      createdAt: openedAt,
    });
    await tx.insert(financeClosingSnapshots).values({
      shiftId,
      organizationId,
      outletId,
      businessDate,
      revision: 1,
      grossSales: "0",
      discountTotal: "0",
      netSales: "0",
      costSnapshotComplete: true,
      costOfGoods: "0",
      grossMargin: "0",
      grossMarginRate: "0.0000",
      cashTotal: "0",
      bankTransferTotal: "0",
      debitCardTotal: "0",
      creditCardTotal: "0",
      customerDepositOpeningBalance: "0",
      customerDepositIn: "0",
      customerDepositUsed: "0",
      customerDepositWithdrawal: "0",
      customerDepositAdjustmentIn: "0",
      customerDepositAdjustmentOut: "0",
      customerDepositClosingBalance: "0",
      expectedCash: "500000",
      actualCash: "500000",
      cashVariance: "0",
      transactionCount: 0,
      itemsSoldCount: 0,
      heldTransactionCount: 0,
      openedAt,
      closedAt,
      cashierId,
    });
    await tx.insert(telegramDestinations).values({
      id: destinationId,
      organizationId,
      outletId,
      name: "Controlled Reopen Group",
      chatId: `-100${String(Date.now()).slice(-10)}`,
      isActive: true,
      createdBy: managerId,
      updatedBy: managerId,
    });
    await tx.insert(telegramReportSettings).values({
      destinationId,
      openingEnabled: true,
      closingDailyEnabled: true,
      weeklyEnabled: false,
      monthlyEnabled: false,
      timezone: "Asia/Jakarta",
      isActive: true,
    });
    await tx.insert(telegramDeliveryOutbox).values({
      organizationId,
      eventKey: `daily-finance:${outletId}:${businessDate}`,
      destinationId,
      outletId,
      reportType: "closing_daily",
      businessDate,
      payloadSnapshotJson: { revision: 1 },
      messageText: "closing revision 1",
      status: "pending",
      attemptCount: 0,
      maxAttempts: 5,
    });
  });

  const makeAuth = (permissionCodes: string[]) => ({
    session: { id: randomUUID(), expiresAt: new Date(Date.now() + 60_000) },
    organization: {
      id: organizationId,
      name: "Controlled Reopen Test",
      slug: "controlled-reopen-test",
      timezone: "Asia/Jakarta",
    },
    user: {
      id: managerId,
      email: "manager@example.test",
      username: "manager",
      fullName: "Manager Reopen",
    },
    roles: [],
    permissionCodes,
    outlets: [
      {
        id: outletId,
        code: "CRT",
        name: "Controlled Reopen Outlet",
        isPrimary: true,
      },
    ],
  });

  await assert.rejects(
    () =>
      reopenClosedShift({
        auth: makeAuth(["pos.access"]),
        shiftId,
        reason: "Tidak memiliki akses pengelolaan shift",
        source: "pos.reopen_shift",
        requestMetadata: { ipAddress: null, userAgent: null },
      }),
    (error: unknown) =>
      error instanceof ShiftReopenError &&
      error.message.includes("shifts.manage"),
  );

  const auth = makeAuth(["shifts.manage"]);
  const posScope = { organizationId, outletId, timezone, now: closingCutoff };
  const { context: earlyPos } = await getPosInitialData(posScope);
  assert.equal(earlyPos.closedShift?.needsReview, true);
  assert.equal(earlyPos.closedShift?.canContinue, true);
  const firstReopen = await reopenClosedShift({
    auth,
    shiftId,
    posClosedAt: closedAt.toISOString(),
    source: "pos.reopen_shift",
    requestMetadata: { ipAddress: "127.0.0.1", userAgent: "reopen-test" },
    now: closingCutoff,
  });
  assert.equal(firstReopen.cancelledDeliveryCount, 1);
  assert.equal(firstReopen.previouslySentReportTypes.length, 0);

  const [reopenedShift] = await db
    .select()
    .from(shifts)
    .where(eq(shifts.id, shiftId))
    .limit(1);
  assert.equal(reopenedShift?.status, "open");
  assert.equal(reopenedShift?.closedAt, null);
  assert.equal(reopenedShift?.actualCash, null);
  const [posReopenAudit] = await db.select({ reason: auditLogs.reason }).from(auditLogs).where(and(
    eq(auditLogs.entityId, shiftId), eq(auditLogs.action, "shift.reopen"),
  ));
  assert.equal(posReopenAudit?.reason, "Shift dilanjutkan dari halaman utama POS.");
  const [rev1] = await db
    .select()
    .from(financeClosingSnapshots)
    .where(
      and(
        eq(financeClosingSnapshots.shiftId, shiftId),
        eq(financeClosingSnapshots.revision, 1),
      ),
    )
    .limit(1);
  assert.ok(rev1?.supersededAt, "Revision 1 harus superseded setelah reopen.");
  assert.equal(rev1.closingReport, null, "Closing lama tetap bisa dibaca tanpa data laporan baru.");
  await db.insert(cashMovements).values({
    shiftId, type: "cash_out", amount: "75000", referenceType: "manual",
    category: "meal", reason: "Uang makan", createdBy: managerId,
  });

  await closeShiftWithReconciliation({
    auth,
    shiftId,
    actualCash: 425000,
    varianceReason: null,
    source: "pos.close_shift",
    requestMetadata: { ipAddress: null, userAgent: "reopen-test" },
    now: closingCutoff,
  });

  const { context: latePos } = await getPosInitialData({ ...posScope, now: afterClosing });
  assert.equal(latePos.closedShift?.needsReview, true);
  assert.equal(latePos.closedShift?.canContinue, false);
  await assert.rejects(
    () => reopenClosedShift({
      auth,
      shiftId,
      posClosedAt: closingCutoff.toISOString(),
      source: "pos.reopen_shift",
      requestMetadata: { ipAddress: null, userAgent: "reopen-test" },
      now: afterClosing,
    }),
    (error: unknown) => error instanceof ShiftReopenError && error.message.includes("Koreksi closing"),
  );

  const finishInput = {
    auth,
    shiftId,
    closedAt: closingCutoff.toISOString(),
    requestMetadata: { ipAddress: null, userAgent: "finish-test" },
    now: afterClosing,
  };
  await assert.rejects(
    () => finishPosShift({ ...finishInput, auth: makeAuth(["pos.access"]) }),
    PosShiftFinishError,
  );
  await Promise.all([finishPosShift(finishInput), finishPosShift(finishInput)]);
  const finishedEvents = await db.select({ id: auditLogs.id }).from(auditLogs).where(and(
    eq(auditLogs.entityId, shiftId), eq(auditLogs.action, "shift.finish_pos"),
  ));
  assert.equal(finishedEvents.length, 1);
  const { context: finishedPos } = await getPosInitialData({ ...posScope, now: afterClosing });
  assert.equal(finishedPos.activeShift, null);
  assert.equal(finishedPos.closedShift?.needsReview, false);
  assert.equal(finishedPos.closedShift?.nextOpenAt, nextDay.getTime());
  assert.equal((await getPosInitialData({ ...posScope, now: nextDay })).context.closedShift, null);

  const currentSnapshots = await db
    .select({
      revision: financeClosingSnapshots.revision,
      closingReport: financeClosingSnapshots.closingReport,
      actualCash: financeClosingSnapshots.actualCash,
    })
    .from(financeClosingSnapshots)
    .where(
      and(
        eq(financeClosingSnapshots.shiftId, shiftId),
        isNull(financeClosingSnapshots.supersededAt),
      ),
    );
  assert.deepEqual(
    currentSnapshots.map((row) => row.revision),
    [2],
  );
  assert.equal(currentSnapshots[0]?.actualCash, "425000");
  assert.equal(currentSnapshots[0]?.closingReport?.cashOpening, "500000");
  assert.deepEqual(currentSnapshots[0]?.closingReport?.expenses, [{ label: "Uang makan", amount: "75000" }]);

  const [revisionTwoDelivery] = await db
    .select()
    .from(telegramDeliveryOutbox)
    .where(
      eq(
        telegramDeliveryOutbox.eventKey,
        `daily-finance:${outletId}:${businessDate}:r2`,
      ),
    )
    .limit(1);
  assert.equal(revisionTwoDelivery?.reportType, "closing_daily");
  assert.equal(revisionTwoDelivery?.status, "pending");

  await db.transaction(async (tx) => {
    const processingAt = new Date();
    await transitionTelegramDelivery(tx, {
      deliveryId: revisionTwoDelivery!.id,
      from: "pending",
      to: "processing",
      attemptCount: 0,
      maxAttempts: revisionTwoDelivery!.maxAttempts,
      lockedAt: processingAt,
      lockedBy: "controlled-reopen-test",
    });
    await transitionTelegramDelivery(tx, {
      deliveryId: revisionTwoDelivery!.id,
      from: "processing",
      to: "sent",
      attemptCount: 1,
      maxAttempts: revisionTwoDelivery!.maxAttempts,
      sentAt: new Date(),
      telegramMessageId: "controlled-reopen-message-2",
    });
  });

  const secondReopen = await reopenClosedShift({
    auth,
    shiftId,
    reason: "Toko kembali menerima customer setelah closing kedua.",
    source: "pos.reopen_shift",
    requestMetadata: { ipAddress: null, userAgent: "reopen-test" },
    now: afterClosing,
  });
  assert.deepEqual(secondReopen.previouslySentReportTypes, ["closing_daily"]);
  assert.equal(secondReopen.reopenNoticeStatus, "not_required");
  const [notice] = await db
    .select()
    .from(telegramDeliveryOutbox)
    .where(
      eq(telegramDeliveryOutbox.eventKey, `shift-reopened:${shiftId}:r2`),
    )
    .limit(1);
  assert.equal(
    notice,
    undefined,
    "Reopen setelah report terkirim tetap tidak boleh membuat pesan SHIFT DIBUKA KEMBALI.",
  );

  const movementRows = await db
    .select({ type: cashMovements.type })
    .from(cashMovements)
    .where(eq(cashMovements.shiftId, shiftId));
  assert.equal(
    movementRows.filter((row) => row.type === "opening_balance").length,
    1,
    "Reopen tidak boleh membuat modal/opening_balance baru.",
  );

  await db.insert(cashMovements).values({
    shiftId, type: "cash_out", amount: "5000", referenceType: "manual",
    categoryLabel: "Biaya transport operasional", reason: "Servis kendaraan outlet", createdBy: managerId,
  });
  await closeShiftWithReconciliation({
    auth, shiftId, actualCash: 420000, varianceReason: null, source: "pos.close_shift",
    requestMetadata: { ipAddress: null, userAgent: "reopen-test" },
    now: new Date(`${businessDate}T18:30:00+07:00`),
  });
  const { context: reclosedPos } = await getPosInitialData({
    ...posScope,
    now: new Date(`${businessDate}T18:45:00+07:00`),
  });
  assert.equal(reclosedPos.closedShift?.needsReview, true);
  assert.equal(reclosedPos.closedShift?.canContinue, false);
  await assert.rejects(() => finishPosShift(finishInput), PosShiftFinishError);
  const reportRevisions = await db.select().from(financeClosingSnapshots)
    .where(eq(financeClosingSnapshots.shiftId, shiftId));
  const previousReport = reportRevisions.find((row) => row.revision === 2);
  const finalReport = reportRevisions.find((row) => row.revision === 3);
  assert.ok(previousReport?.supersededAt);
  assert.deepEqual(previousReport.closingReport?.expenses, [{ label: "Uang makan", amount: "75000" }]);
  assert.equal(finalReport?.supersededAt, null);
  assert.equal(finalReport?.actualCash, "420000");
  assert.deepEqual(finalReport?.closingReport?.expenses, [
    { label: "Biaya transport operasional", amount: "5000" },
    { label: "Uang makan", amount: "75000" },
  ]);

  console.log(
    "Controlled shift reopen database contract passed: cutoff 17.30, Shift Selesai, pergantian tanggal, koreksi laporan, finance revisions, dan cash continuity.",
  );
}

if (process.argv.includes("--database")) {
  await checkDatabase();
}

console.log("Controlled shift reopen static contract passed.");
