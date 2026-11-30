import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  buybacks, buybackItems, cashMovements, financeClosingSnapshots,
  outlets, payments, saleItems, sales, shifts,
} from "@/db/schema";
import type { AuthContext } from "@/lib/auth/session";
import { TRADE_IN_PAYOUT_REFERENCE, TRADE_IN_PAYOUT_REVERSAL_REFERENCE } from "@/features/pos/trade-in";
import { buildClosingReportFigures } from "./figures";

type ClosingQueryClient = Pick<typeof db, "select">;

export async function loadClosingReportFigures(
  client: ClosingQueryClient,
  scope: { shiftId: string; organizationId: string; outletId: string },
) {
  const saleFilter = and(
    eq(sales.shiftId, scope.shiftId),
    eq(sales.organizationId, scope.organizationId),
    eq(sales.outletId, scope.outletId),
    inArray(sales.status, ["completed", "partially_refunded", "refunded"]),
  );
  const buybackFilter = and(
    eq(buybacks.shiftId, scope.shiftId),
    eq(buybacks.organizationId, scope.organizationId),
    eq(buybacks.outletId, scope.outletId),
    eq(buybacks.status, "completed"),
  );
  const [saleTotals, soldItems, buybackTotals, incomingItems, paymentRows, cashOut, [tradeInCash]] = await Promise.all([
    client.select({ amount: sql<string>`coalesce(sum(${sales.totalAmount}), 0)::text` })
      .from(sales).where(saleFilter),
    client.select({ invoice: sales.invoiceNumber, snapshot: saleItems.snapshot })
      .from(saleItems).innerJoin(sales, eq(sales.id, saleItems.saleId))
      .where(saleFilter).orderBy(sales.invoiceNumber, saleItems.id),
    client.select({ amount: sql<string>`coalesce(sum(${buybacks.totalAmount}), 0)::text` })
      .from(buybacks).where(buybackFilter),
    client.select({ weightGram: buybackItems.weightGram })
      .from(buybackItems).innerJoin(buybacks, eq(buybacks.id, buybackItems.buybackId))
      .where(buybackFilter),
    client.select({
      method: payments.method, amount: payments.amount,
      provider: payments.provider, metadata: payments.metadata,
    }).from(payments).innerJoin(sales, eq(sales.id, payments.saleId))
      .where(and(
        saleFilter,
        inArray(payments.method, ["bank_transfer", "debit_card", "credit_card", "trade_in"]),
        inArray(payments.status, ["paid", "partially_refunded", "refunded"]),
      )),
    client.select({
      category: cashMovements.category,
      categoryLabel: cashMovements.categoryLabel,
      amount: cashMovements.amount,
    })
      .from(cashMovements).where(and(
        eq(cashMovements.shiftId, scope.shiftId),
        eq(cashMovements.type, "cash_out"),
        eq(cashMovements.referenceType, "manual"),
      )).orderBy(cashMovements.createdAt, cashMovements.id),
    client.select({
      payoutAmount: sql<string>`coalesce(sum(${cashMovements.amount}) filter (where ${cashMovements.type} = 'cash_out' and ${cashMovements.referenceType} = ${TRADE_IN_PAYOUT_REFERENCE}), 0)::text`,
      returnedAmount: sql<string>`coalesce(sum(${cashMovements.amount}) filter (where ${cashMovements.type} = 'cash_in' and ${cashMovements.referenceType} = ${TRADE_IN_PAYOUT_REVERSAL_REFERENCE}), 0)::text`,
    }).from(cashMovements).where(eq(cashMovements.shiftId, scope.shiftId)),
  ]);

  return buildClosingReportFigures({
    salesAmount: saleTotals[0]?.amount ?? "0",
    saleItems: soldItems,
    buybackAmount: buybackTotals[0]?.amount ?? "0",
    buybackItems: incomingItems,
    payments: paymentRows.map((row) => ({ ...row, metadata: row.metadata ?? {} })),
    cashOut,
    tradeInCash,
  });
}

export async function getClosingReportRevisions(auth: AuthContext, shiftId: string) {
  const outletIds = auth.outlets.map(({ id }) => id);
  if (outletIds.length === 0) return [];
  return db.select({
    revision: financeClosingSnapshots.revision,
    businessDate: financeClosingSnapshots.businessDate,
    closedAt: financeClosingSnapshots.closedAt,
    supersededAt: financeClosingSnapshots.supersededAt,
    shiftStatus: shifts.status,
    expectedCash: financeClosingSnapshots.expectedCash,
    actualCash: financeClosingSnapshots.actualCash,
    cashVariance: financeClosingSnapshots.cashVariance,
    report: financeClosingSnapshots.closingReport,
  }).from(financeClosingSnapshots)
    .innerJoin(shifts, eq(shifts.id, financeClosingSnapshots.shiftId))
    .where(and(
      eq(financeClosingSnapshots.shiftId, shiftId),
      eq(financeClosingSnapshots.organizationId, auth.organization.id),
      inArray(financeClosingSnapshots.outletId, outletIds),
    )).orderBy(desc(financeClosingSnapshots.revision));
}

export async function getClosingReportHistory(
  auth: AuthContext,
  filter: { outletId?: string; date?: string },
) {
  const outletIds = auth.outlets.map(({ id }) => id);
  if (outletIds.length === 0 || (filter.outletId && !outletIds.includes(filter.outletId))) return [];
  const rows = await db.selectDistinctOn([financeClosingSnapshots.shiftId], {
    shiftId: financeClosingSnapshots.shiftId,
    revision: financeClosingSnapshots.revision,
    businessDate: financeClosingSnapshots.businessDate,
    outletName: outlets.name,
    actualCash: financeClosingSnapshots.actualCash,
    supersededAt: financeClosingSnapshots.supersededAt,
  }).from(financeClosingSnapshots)
    .innerJoin(outlets, eq(outlets.id, financeClosingSnapshots.outletId))
    .where(and(
      eq(financeClosingSnapshots.organizationId, auth.organization.id),
      filter.outletId ? eq(financeClosingSnapshots.outletId, filter.outletId) : inArray(financeClosingSnapshots.outletId, outletIds),
      filter.date ? eq(financeClosingSnapshots.businessDate, filter.date) : undefined,
      isNotNull(financeClosingSnapshots.closingReport),
    )).orderBy(financeClosingSnapshots.shiftId, desc(financeClosingSnapshots.revision)).as("latest_closing_reports");
  return db.select().from(rows).orderBy(desc(rows.businessDate), rows.outletName, rows.shiftId).limit(60);
}
