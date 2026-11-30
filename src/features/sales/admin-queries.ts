import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gte,
  inArray,
  ilike,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { db } from "@/db";
import {
  auditLogs,
  customers,
  customerDepositLedger,
  hardwareJobs,
  outlets,
  paymentRefunds,
  payments,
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
  ADMIN_SALES_PAGE_SIZE,
  type AdminSaleDetailData,
  type AdminSaleListRow,
  type AdminSalePrintStatus,
  type AdminSalesExportRow,
  type AdminSalesFilters,
  type AdminSalesListData,
  type AdminSalesPeriod,
} from "@/features/sales/admin-contracts";
import { createPublicHistoryVerificationUrl } from "@/features/sales/verification/receipt-token";
import { getTradeInCashPayoutAmount } from "@/features/pos/trade-in";
import type { AuthContext } from "@/lib/auth/session";
import {
  getStartOfBusinessDay,
  getStartOfBusinessMonth,
} from "@/lib/time/business-time";


function createSalesPeriod(
  range: AdminSalesFilters["dateRange"],
  timeZone: string,
  now = new Date(),
): AdminSalesPeriod {
  const todayStart = getStartOfBusinessDay(now, timeZone);
  const tomorrowStart = getStartOfBusinessDay(now, timeZone, 1);

  if (range === "yesterday") {
    return {
      range,
      label: "Kemarin",
      start: getStartOfBusinessDay(now, timeZone, -1),
      end: todayStart,
    };
  }

  if (range === "last7") {
    return {
      range,
      label: "7 hari terakhir",
      start: getStartOfBusinessDay(now, timeZone, -6),
      end: tomorrowStart,
    };
  }

  if (range === "last30") {
    return {
      range,
      label: "30 hari terakhir",
      start: getStartOfBusinessDay(now, timeZone, -29),
      end: tomorrowStart,
    };
  }

  if (range === "thisMonth") {
    return {
      range,
      label: "Bulan ini",
      start: getStartOfBusinessMonth(now, timeZone),
      end: tomorrowStart,
    };
  }

  if (range === "all") {
    return {
      range,
      label: "Semua waktu",
      start: null,
      end: null,
    };
  }

  return {
    range: "today",
    label: "Hari ini",
    start: todayStart,
    end: tomorrowStart,
  };
}

function parseAmount(value: string | null | undefined) {
  if (!value) {
    return 0;
  }

  const parsedValue = Number(value);

  return Number.isFinite(parsedValue) ? parsedValue : 0;
}

function getPaymentStatusFromAmounts(totalAmount: number, paidAmount: number) {
  if (paidAmount >= totalAmount && totalAmount > 0) {
    return "paid" as const;
  }

  if (paidAmount > 0) {
    return "partial" as const;
  }

  return "pending" as const;
}

type PaymentMetadata = Record<string, unknown> | null;

function getPaymentMetadataNumber(metadata: PaymentMetadata, key: string) {
  if (!metadata) {
    return null;
  }

  const value = metadata[key];

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsedValue = Number(value);

    return Number.isFinite(parsedValue) ? parsedValue : null;
  }

  return null;
}


function getPaymentMetadataStringRecord(
  metadata: PaymentMetadata,
  key: string,
): Record<string, string | null> {
  if (!metadata) return {};

  const value = metadata[key];

  if (!value || typeof value !== "object" || Array.isArray(value)) return {};

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).flatMap(([entryKey, entryValue]) =>
      entryValue === null || typeof entryValue === "string"
        ? [[entryKey, entryValue]]
        : [],
    ),
  );
}

function getPaymentMetadataString(metadata: PaymentMetadata, key: string) {
  if (!metadata) {
    return null;
  }

  const value = metadata[key];

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function getAccessibleOutletIds(auth: AuthContext, requestedOutletId: string | null) {
  const outletIds = auth.outlets.map((outlet) => outlet.id);

  if (!requestedOutletId) {
    return outletIds;
  }

  return outletIds.includes(requestedOutletId) ? [requestedOutletId] : [];
}

function createSearchCondition(search: string) {
  if (!search) {
    return null;
  }

  const pattern = `%${search}%`;

  return or(
    ilike(sales.invoiceNumber, pattern),
    ilike(customers.customerCode, pattern),
    ilike(customers.fullName, pattern),
    ilike(customers.phone, pattern),
    ilike(customers.email, pattern),
    ilike(users.fullName, pattern),
    ilike(registers.name, pattern),
    ilike(outlets.name, pattern),
    sql`exists (
      select 1
      from ${saleItems}
      inner join ${productItems} on ${saleItems.productItemId} = ${productItems.id}
      inner join ${productMasters} on ${productItems.productMasterId} = ${productMasters.id}
      where ${saleItems.saleId} = ${sales.id}
        and (
          ${saleItems.snapshot}->>'sku' ilike ${pattern}
          or ${saleItems.snapshot}->>'barcode' ilike ${pattern}
          or ${saleItems.snapshot}->>'serialNumber' ilike ${pattern}
          or ${saleItems.snapshot}->>'itemDisplayName' ilike ${pattern}
          or ${saleItems.snapshot}->>'productName' ilike ${pattern}
          or ${saleItems.snapshot}->>'productCode' ilike ${pattern}
          or ${saleItems.snapshot}->>'categoryName' ilike ${pattern}
          or ${productItems.sku} ilike ${pattern}
          or ${productItems.barcode} ilike ${pattern}
          or ${productItems.serialNumber} ilike ${pattern}
          or ${productItems.displayName} ilike ${pattern}
          or ${productMasters.code} ilike ${pattern}
          or ${productMasters.name} ilike ${pattern}
        )
    )`,
    sql`exists (
      select 1
      from ${payments}
      where ${payments.saleId} = ${sales.id}
        and ${payments.providerReference} ilike ${pattern}
    )`,
  );
}

function createSalesConditions({
  auth,
  filters,
  period,
}: {
  auth: AuthContext;
  filters: AdminSalesFilters;
  period: AdminSalesPeriod;
}) {
  const outletIds = getAccessibleOutletIds(auth, filters.outletId);

  if (outletIds.length === 0) {
    return {
      outletIds,
      conditions: [sql`false`] satisfies SQL[],
    };
  }

  const conditions: SQL[] = [
    eq(sales.organizationId, auth.organization.id),
    inArray(sales.outletId, outletIds),
  ];

  if (filters.status) {
    conditions.push(eq(sales.status, filters.status));
  }

  if (filters.paymentMethod) {
    conditions.push(
      sql`exists (
        select 1
        from ${payments}
        where ${payments.saleId} = ${sales.id}
          and ${payments.method} = ${filters.paymentMethod}::payment_method
      )`,
    );
  }

  if (period.start) {
    conditions.push(gte(sales.createdAt, period.start));
  }

  if (period.end) {
    conditions.push(lt(sales.createdAt, period.end));
  }

  const searchCondition = createSearchCondition(filters.search);

  if (searchCondition) {
    conditions.push(searchCondition);
  }

  return { outletIds, conditions };
}

function createEmptySalesListData({
  filters,
  period,
  auth,
}: {
  filters: AdminSalesFilters;
  period: AdminSalesPeriod;
  auth: AuthContext;
}): AdminSalesListData {
  return {
    filters,
    period,
    outlets: auth.outlets,
    rows: [],
    summary: {
      totalTransactions: 0,
      totalAmount: 0,
      paidAmount: 0,
      averageTransactionAmount: 0,
      totalItems: 0,
      cashAmount: 0,
      nonCashAmount: 0,
    },
    paymentSummary: [],
    total: 0,
    page: 1,
    pageCount: 1,
    pageSize: ADMIN_SALES_PAGE_SIZE,
  };
}

function normalizePrintStatus(status: string | null | undefined): AdminSalePrintStatus {
  if (
    status === "pending" ||
    status === "claimed" ||
    status === "processing" ||
    status === "printing" ||
    status === "submitted" ||
    status === "completed" ||
    status === "failed" ||
    status === "unknown_outcome" ||
    status === "expired" ||
    status === "cancelled"
  ) {
    return status;
  }

  return "not_queued";
}

export async function getAdminSalesListData(
  auth: AuthContext,
  filters: AdminSalesFilters,
): Promise<AdminSalesListData> {
  const period = createSalesPeriod(filters.dateRange, auth.organization.timezone);
  const { outletIds, conditions } = createSalesConditions({
    auth,
    filters,
    period,
  });

  if (outletIds.length === 0) {
    return createEmptySalesListData({ filters, period, auth });
  }

  const whereClause = and(...conditions);

  if (!whereClause) {
    return createEmptySalesListData({ filters, period, auth });
  }

  const [summaryRows, itemSummaryRows, paymentSummaryRows] = await Promise.all([
    db
      .select({
        total: count(),
        totalAmount: sql<number>`coalesce(sum(${sales.totalAmount}), 0)`.mapWith(Number),
        paidAmount: sql<number>`coalesce(sum(
          (
            select coalesce(sum(${payments.amount}), 0)
            from ${payments}
            where ${payments.saleId} = ${sales.id}
              and ${payments.status} = 'paid'::payment_status
          ) + (
            select coalesce(sum(${customerDepositLedger.amount}), 0)
            from ${customerDepositLedger}
            where ${customerDepositLedger.saleId} = ${sales.id}
              and ${customerDepositLedger.entryType} = 'deposit_used'::customer_deposit_ledger_entry_type
              and ${customerDepositLedger.direction} = 'debit'::customer_deposit_ledger_direction
          ) - (
            select coalesce(sum(${customerDepositLedger.amount}), 0)
            from ${customerDepositLedger}
            where ${customerDepositLedger.saleId} = ${sales.id}
              and ${customerDepositLedger.entryType} = 'deposit_in'::customer_deposit_ledger_entry_type
              and ${customerDepositLedger.direction} = 'credit'::customer_deposit_ledger_direction
          )
        ), 0)`.mapWith(Number),
        averageTransactionAmount: sql<number>`coalesce(avg(${sales.totalAmount}), 0)`.mapWith(Number),
      })
      .from(sales)
      .innerJoin(outlets, eq(sales.outletId, outlets.id))
      .innerJoin(registers, eq(sales.registerId, registers.id))
      .innerJoin(users, eq(sales.cashierId, users.id))
      .leftJoin(customers, eq(sales.customerId, customers.id))
      .where(whereClause),

    db
      .select({
        totalItems: count(saleItems.id),
      })
      .from(saleItems)
      .innerJoin(sales, eq(saleItems.saleId, sales.id))
      .innerJoin(outlets, eq(sales.outletId, outlets.id))
      .innerJoin(registers, eq(sales.registerId, registers.id))
      .innerJoin(users, eq(sales.cashierId, users.id))
      .leftJoin(customers, eq(sales.customerId, customers.id))
      .where(whereClause),

    db
      .select({
        method: payments.method,
        amount: sql<number>`coalesce(sum(${payments.amount}), 0)`.mapWith(Number),
        paymentCount: count(payments.id),
        transactionCount: countDistinct(payments.saleId),
      })
      .from(payments)
      .innerJoin(sales, eq(payments.saleId, sales.id))
      .innerJoin(outlets, eq(sales.outletId, outlets.id))
      .innerJoin(registers, eq(sales.registerId, registers.id))
      .innerJoin(users, eq(sales.cashierId, users.id))
      .leftJoin(customers, eq(sales.customerId, customers.id))
      .where(and(whereClause, eq(payments.status, "paid")))
      .groupBy(payments.method),
  ]);

  const summary = summaryRows[0] ?? {
    total: 0,
    totalAmount: 0,
    paidAmount: 0,
    averageTransactionAmount: 0,
  };
  const total = Number(summary.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / ADMIN_SALES_PAGE_SIZE));
  const page = Math.min(filters.page, pageCount);
  const itemSummary = itemSummaryRows[0] ?? { totalItems: 0 };
  const cashAmount = paymentSummaryRows
    .filter((payment) => payment.method === "cash")
    .reduce((totalAmount, payment) => totalAmount + payment.amount, 0);
  const nonCashAmount = paymentSummaryRows
    .filter((payment) => payment.method !== "cash")
    .reduce((totalAmount, payment) => totalAmount + payment.amount, 0);

  const saleRows = await db
    .select({
      id: sales.id,
      invoiceNumber: sales.invoiceNumber,
      status: sales.status,
      subtotalAmount: sales.subtotalAmount,
      discountAmount: sales.discountAmount,
      additionalFeeAmount: sales.additionalFeeAmount,
      totalAmount: sales.totalAmount,
      completedAt: sales.completedAt,
      createdAt: sales.createdAt,
      outletId: outlets.id,
      outletCode: outlets.code,
      outletName: outlets.name,
      registerName: registers.name,
      cashierName: users.fullName,
      customerCode: customers.customerCode,
      customerName: customers.fullName,
      customerPhone: customers.phone,
    })
    .from(sales)
    .innerJoin(outlets, eq(sales.outletId, outlets.id))
    .innerJoin(registers, eq(sales.registerId, registers.id))
    .innerJoin(users, eq(sales.cashierId, users.id))
    .leftJoin(customers, eq(sales.customerId, customers.id))
    .where(whereClause)
    .orderBy(desc(sales.completedAt), desc(sales.createdAt))
    .limit(ADMIN_SALES_PAGE_SIZE)
    .offset((page - 1) * ADMIN_SALES_PAGE_SIZE);

  const saleIds = saleRows.map((sale) => sale.id);

  const [paymentRows, itemRows, hardwareJobRows, customerDepositRows] =
    saleIds.length > 0
      ? await Promise.all([
          db
            .select({
              saleId: payments.saleId,
              method: payments.method,
              provider: payments.provider,
              amount: payments.amount,
              status: payments.status,
              providerReference: payments.providerReference,
            })
            .from(payments)
            .where(inArray(payments.saleId, saleIds))
            .orderBy(asc(payments.createdAt)),

          db
            .select({
              saleId: saleItems.saleId,
              productItemId: saleItems.productItemId,
              sku: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'sku', ''), ${productItems.sku})`,
              barcode: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'barcode', ''), ${productItems.barcode})`,
              productName: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'itemDisplayName', ''), nullif(${saleItems.snapshot}->>'productName', ''), ${productItems.displayName}, ${productMasters.name})`,
              categoryName: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'categoryName', ''), ${productCategories.name})`,
              finalPriceAmount: saleItems.finalPriceAmount,
            })
            .from(saleItems)
            .innerJoin(productItems, eq(saleItems.productItemId, productItems.id))
            .innerJoin(productMasters, eq(productItems.productMasterId, productMasters.id))
            .innerJoin(productCategories, eq(productMasters.categoryId, productCategories.id))
            .where(inArray(saleItems.saleId, saleIds))
            .orderBy(asc(saleItems.lineNumber)),

          db
            .select({
              sourceId: hardwareJobs.sourceId,
              status: hardwareJobs.status,
              createdAt: hardwareJobs.createdAt,
            })
            .from(hardwareJobs)
            .where(
              and(
                eq(hardwareJobs.organizationId, auth.organization.id),
                eq(hardwareJobs.sourceType, "sale"),
                eq(hardwareJobs.jobType, "print_receipt_certificate"),
                inArray(hardwareJobs.sourceId, saleIds),
              ),
            )
            .orderBy(desc(hardwareJobs.createdAt)),

          db
            .select({
              saleId: customerDepositLedger.saleId,
              entryType: customerDepositLedger.entryType,
              direction: customerDepositLedger.direction,
              amount: customerDepositLedger.amount,
            })
            .from(customerDepositLedger)
            .where(
              and(
                eq(customerDepositLedger.organizationId, auth.organization.id),
                inArray(customerDepositLedger.saleId, saleIds),
              ),
            )
            .orderBy(asc(customerDepositLedger.occurredAt)),
        ])
      : [[], [], [], []];

  const paymentsBySaleId = new Map<string, typeof paymentRows>();
  const itemsBySaleId = new Map<string, typeof itemRows>();
  const customerDepositsBySaleId = new Map<string, typeof customerDepositRows>();
  const printStatusBySaleId = new Map<string, AdminSalePrintStatus>();

  for (const payment of paymentRows) {
    const currentPayments = paymentsBySaleId.get(payment.saleId) ?? [];
    currentPayments.push(payment);
    paymentsBySaleId.set(payment.saleId, currentPayments);
  }

  for (const item of itemRows) {
    const currentItems = itemsBySaleId.get(item.saleId) ?? [];
    currentItems.push(item);
    itemsBySaleId.set(item.saleId, currentItems);
  }

  for (const deposit of customerDepositRows) {
    if (!deposit.saleId) continue;

    const currentDeposits = customerDepositsBySaleId.get(deposit.saleId) ?? [];
    currentDeposits.push(deposit);
    customerDepositsBySaleId.set(deposit.saleId, currentDeposits);
  }

  for (const job of hardwareJobRows) {
    if (job.sourceId && !printStatusBySaleId.has(job.sourceId)) {
      printStatusBySaleId.set(job.sourceId, normalizePrintStatus(job.status));
    }
  }

  const rows = saleRows.map((sale): AdminSaleListRow => {
    const salePayments = paymentsBySaleId.get(sale.id) ?? [];
    const saleItemsRows = itemsBySaleId.get(sale.id) ?? [];
    const saleDepositEntries = customerDepositsBySaleId.get(sale.id) ?? [];
    const totalAmount = parseAmount(sale.totalAmount);
    const externalPaidAmount = salePayments.reduce(
      (paymentTotal, payment) =>
        payment.status === "paid"
          ? paymentTotal + parseAmount(payment.amount)
          : paymentTotal,
      0,
    );
    const customerDepositUsedAmount = saleDepositEntries.reduce(
      (depositTotal, deposit) =>
        deposit.entryType === "deposit_used" && deposit.direction === "debit"
          ? depositTotal + parseAmount(deposit.amount)
          : depositTotal,
      0,
    );
    const customerDepositInAmount = saleDepositEntries.reduce(
      (depositTotal, deposit) =>
        deposit.entryType === "deposit_in" && deposit.direction === "credit"
          ? depositTotal + parseAmount(deposit.amount)
          : depositTotal,
      0,
    );
    const paidAmount = Math.max(
      0,
      externalPaidAmount + customerDepositUsedAmount - customerDepositInAmount,
    );
    const refundedAmount = salePayments.reduce(
      (paymentTotal, payment) =>
        payment.status === "refunded"
          ? paymentTotal + parseAmount(payment.amount)
          : paymentTotal,
      0,
    );
    const paymentMethods = Array.from(
      new Set(
        salePayments
          .filter((payment) =>
            payment.status === "paid" || payment.status === "refunded",
          )
          .map((payment) => payment.method),
      ),
    );

    return {
      id: sale.id,
      invoiceNumber: sale.invoiceNumber,
      status: sale.status,
      subtotalAmount: sale.subtotalAmount,
      discountAmount: sale.discountAmount,
      additionalFeeAmount: sale.additionalFeeAmount,
      totalAmount: sale.totalAmount,
      paidAmount,
      refundedAmount,
      customerDepositUsedAmount,
      customerDepositInAmount,
      paymentStatus: getPaymentStatusFromAmounts(totalAmount, paidAmount),
      completedAt: sale.completedAt,
      createdAt: sale.createdAt,
      outletId: sale.outletId,
      outletCode: sale.outletCode,
      outletName: sale.outletName,
      registerName: sale.registerName,
      cashierName: sale.cashierName,
      customerCode: sale.customerCode,
      customerName: sale.customerName,
      customerPhone: sale.customerPhone,
      totalItems: saleItemsRows.length,
      items: saleItemsRows.slice(0, 3).map((item) => ({
        productItemId: item.productItemId,
        sku: item.sku,
        barcode: item.barcode,
        productName: item.productName,
        categoryName: item.categoryName,
        finalPriceAmount: item.finalPriceAmount,
      })),
      payments: salePayments.map((payment) => ({
        method: payment.method,
        provider: payment.provider,
        amount: payment.amount,
        status: payment.status,
        providerReference: payment.providerReference,
      })),
      paymentMethods,
      printStatus: printStatusBySaleId.get(sale.id) ?? "not_queued",
    };
  });

  return {
    filters,
    period,
    outlets: auth.outlets,
    rows,
    summary: {
      totalTransactions: total,
      totalAmount: summary.totalAmount,
      paidAmount: summary.paidAmount,
      averageTransactionAmount: summary.averageTransactionAmount,
      totalItems: Number(itemSummary.totalItems ?? 0),
      cashAmount,
      nonCashAmount,
    },
    paymentSummary: paymentSummaryRows.map((payment) => ({
      method: payment.method,
      amount: payment.amount,
      paymentCount: Number(payment.paymentCount),
      transactionCount: Number(payment.transactionCount),
    })),
    total,
    page,
    pageCount,
    pageSize: ADMIN_SALES_PAGE_SIZE,
  };
}


export async function getAdminSalesExportRows(
  auth: AuthContext,
  filters: AdminSalesFilters,
): Promise<AdminSalesExportRow[]> {
  const period = createSalesPeriod(filters.dateRange, auth.organization.timezone);
  const { outletIds, conditions } = createSalesConditions({
    auth,
    filters,
    period,
  });

  if (outletIds.length === 0) {
    return [];
  }

  const whereClause = and(...conditions);

  if (!whereClause) {
    return [];
  }

  const saleRows = await db
    .select({
      id: sales.id,
      invoiceNumber: sales.invoiceNumber,
      status: sales.status,
      subtotalAmount: sales.subtotalAmount,
      discountAmount: sales.discountAmount,
      additionalFeeAmount: sales.additionalFeeAmount,
      totalAmount: sales.totalAmount,
      completedAt: sales.completedAt,
      createdAt: sales.createdAt,
      outletCode: outlets.code,
      outletName: outlets.name,
      registerCode: registers.code,
      registerName: registers.name,
      cashierName: users.fullName,
      customerCode: customers.customerCode,
      customerName: customers.fullName,
      customerPhone: customers.phone,
    })
    .from(sales)
    .innerJoin(outlets, eq(sales.outletId, outlets.id))
    .innerJoin(registers, eq(sales.registerId, registers.id))
    .innerJoin(users, eq(sales.cashierId, users.id))
    .leftJoin(customers, eq(sales.customerId, customers.id))
    .where(whereClause)
    .orderBy(desc(sales.completedAt), desc(sales.createdAt));

  const saleIds = saleRows.map((sale) => sale.id);

  if (saleIds.length === 0) {
    return [];
  }

  const [
    paymentRows,
    itemRows,
    hardwareJobRows,
    customerDepositRows,
    refundRows,
  ] = await Promise.all([
      db
        .select({
          saleId: payments.saleId,
          method: payments.method,
          provider: payments.provider,
          amount: payments.amount,
          status: payments.status,
          providerReference: payments.providerReference,
          metadata: payments.metadata,
          createdAt: payments.createdAt,
        })
        .from(payments)
        .where(inArray(payments.saleId, saleIds))
        .orderBy(asc(payments.createdAt)),

      db
        .select({
          saleId: saleItems.saleId,
          lineNumber: saleItems.lineNumber,
          sku: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'sku', ''), ${productItems.sku})`,
          barcode: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'barcode', ''), ${productItems.barcode})`,
          productName: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'itemDisplayName', ''), nullif(${saleItems.snapshot}->>'productName', ''), ${productItems.displayName}, ${productMasters.name})`,
          categoryName: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'categoryName', ''), ${productCategories.name})`,
          finalPriceAmount: saleItems.finalPriceAmount,
        })
        .from(saleItems)
        .innerJoin(productItems, eq(saleItems.productItemId, productItems.id))
        .innerJoin(productMasters, eq(productItems.productMasterId, productMasters.id))
        .innerJoin(productCategories, eq(productMasters.categoryId, productCategories.id))
        .where(inArray(saleItems.saleId, saleIds))
        .orderBy(asc(saleItems.lineNumber)),

      db
        .select({
          sourceId: hardwareJobs.sourceId,
          status: hardwareJobs.status,
          createdAt: hardwareJobs.createdAt,
        })
        .from(hardwareJobs)
        .where(
          and(
            eq(hardwareJobs.organizationId, auth.organization.id),
            eq(hardwareJobs.sourceType, "sale"),
            eq(hardwareJobs.jobType, "print_receipt_certificate"),
            inArray(hardwareJobs.sourceId, saleIds),
          ),
        )
        .orderBy(desc(hardwareJobs.createdAt)),

      db
        .select({
          saleId: customerDepositLedger.saleId,
          entryType: customerDepositLedger.entryType,
          direction: customerDepositLedger.direction,
          amount: customerDepositLedger.amount,
          occurredAt: customerDepositLedger.occurredAt,
        })
        .from(customerDepositLedger)
        .where(
          and(
            eq(customerDepositLedger.organizationId, auth.organization.id),
            inArray(customerDepositLedger.saleId, saleIds),
          ),
        )
        .orderBy(asc(customerDepositLedger.occurredAt)),

      db
        .select({
          saleId: paymentRefunds.saleId,
          method: paymentRefunds.method,
          provider: paymentRefunds.provider,
          amount: paymentRefunds.amount,
          status: paymentRefunds.status,
          confirmedAt: paymentRefunds.confirmedAt,
        })
        .from(paymentRefunds)
        .where(
          and(
            eq(paymentRefunds.organizationId, auth.organization.id),
            eq(paymentRefunds.status, "confirmed"),
            inArray(paymentRefunds.saleId, saleIds),
          ),
        )
        .orderBy(asc(paymentRefunds.confirmedAt)),
    ]);

  const paymentsBySaleId = new Map<string, typeof paymentRows>();
  const itemsBySaleId = new Map<string, typeof itemRows>();
  const customerDepositsBySaleId = new Map<string, typeof customerDepositRows>();
  const refundsBySaleId = new Map<string, typeof refundRows>();
  const printStatusBySaleId = new Map<string, AdminSalePrintStatus>();

  for (const payment of paymentRows) {
    const currentPayments = paymentsBySaleId.get(payment.saleId) ?? [];
    currentPayments.push(payment);
    paymentsBySaleId.set(payment.saleId, currentPayments);
  }

  for (const item of itemRows) {
    const currentItems = itemsBySaleId.get(item.saleId) ?? [];
    currentItems.push(item);
    itemsBySaleId.set(item.saleId, currentItems);
  }

  for (const deposit of customerDepositRows) {
    if (!deposit.saleId) continue;

    const currentDeposits = customerDepositsBySaleId.get(deposit.saleId) ?? [];
    currentDeposits.push(deposit);
    customerDepositsBySaleId.set(deposit.saleId, currentDeposits);
  }

  for (const refund of refundRows) {
    const currentRefunds = refundsBySaleId.get(refund.saleId) ?? [];
    currentRefunds.push(refund);
    refundsBySaleId.set(refund.saleId, currentRefunds);
  }

  for (const job of hardwareJobRows) {
    if (job.sourceId && !printStatusBySaleId.has(job.sourceId)) {
      printStatusBySaleId.set(job.sourceId, normalizePrintStatus(job.status));
    }
  }

  return saleRows.map((sale): AdminSalesExportRow => {
    const salePayments = paymentsBySaleId.get(sale.id) ?? [];
    const saleItemsRows = itemsBySaleId.get(sale.id) ?? [];
    const saleDepositEntries = customerDepositsBySaleId.get(sale.id) ?? [];
    const saleRefundRows = refundsBySaleId.get(sale.id) ?? [];
    const totalAmount = parseAmount(sale.totalAmount);
    const paidPayments = salePayments.filter((payment) => payment.status === "paid");
    const refundedPayments = salePayments.filter(
      (payment) => payment.status === "refunded",
    );
    const displayPayments = salePayments.filter(
      (payment) => payment.status === "paid" || payment.status === "refunded",
    );
    const externalPaidAmount = paidPayments.reduce(
      (paymentTotal, payment) => paymentTotal + parseAmount(payment.amount),
      0,
    );
    const customerDepositUsedAmount = saleDepositEntries.reduce(
      (depositTotal, deposit) =>
        deposit.entryType === "deposit_used" && deposit.direction === "debit"
          ? depositTotal + parseAmount(deposit.amount)
          : depositTotal,
      0,
    );
    const customerDepositInAmount = saleDepositEntries.reduce(
      (depositTotal, deposit) =>
        deposit.entryType === "deposit_in" && deposit.direction === "credit"
          ? depositTotal + parseAmount(deposit.amount)
          : depositTotal,
      0,
    );
    const paidAmount = Math.max(
      0,
      externalPaidAmount + customerDepositUsedAmount - customerDepositInAmount,
    );
    const refundLedgerAmount = saleRefundRows.reduce(
      (refundTotal, refund) => refundTotal + parseAmount(refund.amount),
      0,
    );
    const refundedPaymentAmount = refundedPayments.reduce(
      (paymentTotal, payment) => paymentTotal + parseAmount(payment.amount),
      0,
    );
    const refundedAmount =
      refundLedgerAmount > 0 ? refundLedgerAmount : refundedPaymentAmount;
    const receivedAmount = displayPayments.reduce(
      (paymentTotal, payment) =>
        paymentTotal + (getPaymentMetadataNumber(payment.metadata, "receivedAmount") ?? 0),
      0,
    );
    const changeAmount = displayPayments.reduce(
      (paymentTotal, payment) =>
        paymentTotal + (getPaymentMetadataNumber(payment.metadata, "changeAmount") ?? 0),
      0,
    );
    const paymentMethods = Array.from(
      new Set(displayPayments.map((payment) => payment.method)),
    );

    return {
      id: sale.id,
      invoiceNumber: sale.invoiceNumber,
      status: sale.status,
      subtotalAmount: sale.subtotalAmount,
      discountAmount: sale.discountAmount,
      additionalFeeAmount: sale.additionalFeeAmount,
      totalAmount: sale.totalAmount,
      paidAmount,
      externalPaidAmount,
      refundedAmount,
      customerDepositUsedAmount,
      customerDepositInAmount,
      paymentStatus: getPaymentStatusFromAmounts(totalAmount, paidAmount),
      receivedAmount,
      changeAmount,
      completedAt: sale.completedAt,
      createdAt: sale.createdAt,
      outletCode: sale.outletCode,
      outletName: sale.outletName,
      registerCode: sale.registerCode,
      registerName: sale.registerName,
      cashierName: sale.cashierName,
      customerCode: sale.customerCode,
      customerName: sale.customerName,
      customerPhone: sale.customerPhone,
      totalItems: saleItemsRows.length,
      items: saleItemsRows.map((item) => ({
        lineNumber: item.lineNumber,
        productName: item.productName,
        sku: item.sku,
        barcode: item.barcode,
        categoryName: item.categoryName,
        finalPriceAmount: item.finalPriceAmount,
      })),
      payments: displayPayments.map((payment) => {
        const profile = getPaymentMetadataStringRecord(
          payment.metadata,
          "manualPaymentProfile",
        );

        return {
          method: payment.method,
          provider: payment.provider,
          profileName: profile.name ?? null,
          amount: payment.amount,
          status: payment.status,
          providerReference: payment.providerReference,
        };
      }),
      refunds: saleRefundRows.map((refund) => ({
        method: refund.method,
        provider: refund.provider,
        amount: refund.amount,
        status: refund.status,
      })),
      paymentMethods,
      printStatus: printStatusBySaleId.get(sale.id) ?? "not_queued",
    };
  });
}

export async function getAdminSaleDetailData({
  auth,
  saleId,
}: {
  auth: AuthContext;
  saleId: string;
}): Promise<AdminSaleDetailData | null> {
  const outletIds = getAccessibleOutletIds(auth, null);

  if (outletIds.length === 0) {
    return null;
  }

  const saleRows = await db
    .select({
      id: sales.id,
      invoiceNumber: sales.invoiceNumber,
      status: sales.status,
      subtotalAmount: sales.subtotalAmount,
      discountAmount: sales.discountAmount,
      discountReason: sales.discountReason,
      additionalFeeAmount: sales.additionalFeeAmount,
      totalAmount: sales.totalAmount,
      completedAt: sales.completedAt,
      cancelledAt: sales.cancelledAt,
      createdAt: sales.createdAt,
      notes: sales.notes,
      outletId: outlets.id,
      outletCode: outlets.code,
      outletName: outlets.name,
      registerId: registers.id,
      registerCode: registers.code,
      registerName: registers.name,
      shiftId: shifts.id,
      shiftOpenedAt: shifts.openedAt,
      shiftClosedAt: shifts.closedAt,
      shiftStatus: shifts.status,
      cashierId: users.id,
      cashierName: users.fullName,
      customerId: customers.id,
      customerCode: customers.customerCode,
      customerName: customers.fullName,
      customerPhone: customers.phone,
      customerEmail: customers.email,
      customerAddress: customers.address,
    })
    .from(sales)
    .innerJoin(outlets, eq(sales.outletId, outlets.id))
    .innerJoin(registers, eq(sales.registerId, registers.id))
    .innerJoin(users, eq(sales.cashierId, users.id))
    .leftJoin(shifts, eq(sales.shiftId, shifts.id))
    .leftJoin(customers, eq(sales.customerId, customers.id))
    .where(
      and(
        eq(sales.id, saleId),
        eq(sales.organizationId, auth.organization.id),
        inArray(sales.outletId, outletIds),
      ),
    )
    .limit(1);

  const sale = saleRows[0] ?? null;

  if (!sale) {
    return null;
  }

  const [
    paymentRows,
    customerDepositRows,
    itemRows,
    hardwareJobRows,
    auditLogRows,
  ] = await Promise.all([
    db
      .select({
        id: payments.id,
        method: payments.method,
        provider: payments.provider,
        amount: payments.amount,
        status: payments.status,
        providerReference: payments.providerReference,
        paidAt: payments.paidAt,
        verifiedAt: payments.verifiedAt,
        metadata: payments.metadata,
      })
      .from(payments)
      .where(eq(payments.saleId, sale.id))
      .orderBy(asc(payments.createdAt)),

    db
      .select({
        entryType: customerDepositLedger.entryType,
        direction: customerDepositLedger.direction,
        amount: customerDepositLedger.amount,
        occurredAt: customerDepositLedger.occurredAt,
        createdAt: customerDepositLedger.createdAt,
      })
      .from(customerDepositLedger)
      .where(
        and(
          eq(customerDepositLedger.organizationId, auth.organization.id),
          eq(customerDepositLedger.saleId, sale.id),
        ),
      )
      .orderBy(
        asc(customerDepositLedger.occurredAt),
        asc(customerDepositLedger.createdAt),
      ),

    db
      .select({
        id: saleItems.id,
        productItemId: saleItems.productItemId,
        lineNumber: saleItems.lineNumber,
        sku: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'sku', ''), ${productItems.sku})`,
        barcode: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'barcode', ''), ${productItems.barcode})`,
        serialNumber: sql<string | null>`coalesce(nullif(${saleItems.snapshot}->>'serialNumber', ''), ${productItems.serialNumber})`,
        productName: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'itemDisplayName', ''), nullif(${saleItems.snapshot}->>'productName', ''), ${productItems.displayName}, ${productMasters.name})`,
        categoryName: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'categoryName', ''), ${productCategories.name})`,
        imageKey: sql<string | null>`coalesce(nullif(${saleItems.snapshot}->>'imageKey', ''), nullif(${saleItems.snapshot}->>'productImageKey', ''), ${productItems.imageKey}, ${productMasters.imageKey})`,
        weightGram: sql<string | null>`coalesce(nullif(${saleItems.snapshot}->>'weightGram', ''), nullif(${saleItems.snapshot}->>'storedWeightGram', ''))`,
        purityPercent: sql<string | null>`nullif(${saleItems.snapshot}->>'purityPercent', '')`,
        exchangePurityPercent: sql<string | null>`nullif(${saleItems.snapshot}->>'exchangePurityPercent', '')`,
        size: sql<string | null>`nullif(${saleItems.snapshot}->>'size', '')`,
        color: sql<string | null>`nullif(${saleItems.snapshot}->>'color', '')`,
        gemstone: sql<string | null>`nullif(${saleItems.snapshot}->>'gemstone', '')`,
        listPriceAmount: saleItems.listPriceAmount,
        discountAmount: saleItems.discountAmount,
        finalPriceAmount: saleItems.finalPriceAmount,
      })
      .from(saleItems)
      .innerJoin(productItems, eq(saleItems.productItemId, productItems.id))
      .innerJoin(productMasters, eq(productItems.productMasterId, productMasters.id))
      .innerJoin(productCategories, eq(productMasters.categoryId, productCategories.id))
      .where(eq(saleItems.saleId, sale.id))
      .orderBy(asc(saleItems.lineNumber)),

    db
      .select({
        id: hardwareJobs.id,
        jobType: hardwareJobs.jobType,
        deviceType: hardwareJobs.deviceType,
        status: hardwareJobs.status,
        attempts: hardwareJobs.attempts,
        maxAttempts: hardwareJobs.maxAttempts,
        error: hardwareJobs.error,
        createdAt: hardwareJobs.createdAt,
        updatedAt: hardwareJobs.updatedAt,
        completedAt: hardwareJobs.completedAt,
        failedAt: hardwareJobs.failedAt,
        cancelledAt: hardwareJobs.cancelledAt,
      })
      .from(hardwareJobs)
      .where(
        and(
          eq(hardwareJobs.organizationId, auth.organization.id),
          eq(hardwareJobs.sourceType, "sale"),
          eq(hardwareJobs.sourceId, sale.id),
          eq(hardwareJobs.jobType, "print_receipt_certificate"),
        ),
      )
      .orderBy(desc(hardwareJobs.createdAt))
      .limit(12),

    db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        reason: auditLogs.reason,
        actorName: users.fullName,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.actorUserId, users.id))
      .where(
        and(
          eq(auditLogs.organizationId, auth.organization.id),
          eq(auditLogs.entityId, sale.id),
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(12),
  ]);

  const totalAmount = parseAmount(sale.totalAmount);
  const externalPaidAmount = paymentRows.reduce(
    (paymentTotal, payment) =>
      payment.status === "paid"
        ? paymentTotal + parseAmount(payment.amount)
        : paymentTotal,
    0,
  );
  const customerDepositUsedAmount = customerDepositRows.reduce(
    (depositTotal, deposit) =>
      deposit.entryType === "deposit_used" && deposit.direction === "debit"
        ? depositTotal + parseAmount(deposit.amount)
        : depositTotal,
    0,
  );
  const customerDepositInAmount = customerDepositRows.reduce(
    (depositTotal, deposit) =>
      deposit.entryType === "deposit_in" && deposit.direction === "credit"
        ? depositTotal + parseAmount(deposit.amount)
        : depositTotal,
    0,
  );
  const paidAmount = Math.max(
    0,
    externalPaidAmount + customerDepositUsedAmount - customerDepositInAmount,
  );
  const receiptUrl =
    sale.status === "completed"
      ? createPublicHistoryVerificationUrl({
          transactionKind: "sale",
          transactionId: sale.id,
        }).url
      : null;
  const paymentStatus = getPaymentStatusFromAmounts(totalAmount, paidAmount);
  const timeline = [
    {
      id: "created",
      label: "Transaksi dibuat",
      description: `${sale.invoiceNumber} dibuat oleh ${sale.cashierName}.`,
      createdAt: sale.createdAt,
      tone: "neutral" as const,
    },
    ...(paymentRows.length > 0
      ? paymentRows.map((payment) => ({
          id: `payment-${payment.id}`,
          label: payment.status === "paid" ? "Pembayaran diterima" : "Pembayaran tercatat",
          description: `${payment.method.replaceAll("_", " ")} sebesar ${payment.amount}.`,
          createdAt: payment.paidAt ?? payment.verifiedAt ?? sale.createdAt,
          tone: payment.status === "paid" ? ("success" as const) : ("warning" as const),
        }))
      : []),
    ...(sale.completedAt
      ? [
          {
            id: "completed",
            label: "Transaksi selesai",
            description: "Stok item sudah keluar dan transaksi masuk ke riwayat penjualan.",
            createdAt: sale.completedAt,
            tone: "success" as const,
          },
        ]
      : []),
    ...(sale.status === "voided" && sale.cancelledAt
      ? [
          {
            id: "voided",
            label: "Transaksi void",
            description: "Transaksi sudah dibatalkan penuh melalui koreksi langsung.",
            createdAt: sale.cancelledAt,
            tone: "danger" as const,
          },
        ]
      : []),
    ...(sale.status === "refunded" && sale.cancelledAt
      ? [
          {
            id: "refunded",
            label: "Refund penuh dieksekusi",
            description: "Pengembalian dana selesai; item diproses melalui workflow penerimaan dan pemeriksaan retur.",
            createdAt: sale.cancelledAt,
            tone: "warning" as const,
          },
        ]
      : []),
    ...(hardwareJobRows.length > 0
      ? hardwareJobRows.slice(0, 3).map((job) => ({
          id: `hardware-${job.id}`,
          label: "Print job dokumen",
          description: `${job.jobType.replaceAll("_", " ")} berstatus ${job.status}.`,
          createdAt: job.createdAt,
          tone:
            job.status === "completed"
              ? ("success" as const)
              : job.status === "failed" || job.status === "unknown_outcome"
                ? ("danger" as const)
                : ("warning" as const),
        }))
      : []),
  ].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

  return {
    id: sale.id,
    invoiceNumber: sale.invoiceNumber,
    status: sale.status,
    subtotalAmount: sale.subtotalAmount,
    discountAmount: sale.discountAmount,
    discountReason: sale.discountReason,
    additionalFeeAmount: sale.additionalFeeAmount,
    totalAmount: sale.totalAmount,
    paidAmount,
    externalPaidAmount,
    customerDepositUsedAmount,
    customerDepositInAmount,
    paymentStatus,
    completedAt: sale.completedAt,
    cancelledAt: sale.cancelledAt,
    createdAt: sale.createdAt,
    notes: sale.notes,
    outlet: {
      id: sale.outletId,
      code: sale.outletCode,
      name: sale.outletName,
    },
    register: {
      id: sale.registerId,
      code: sale.registerCode,
      name: sale.registerName,
    },
    shift: {
      id: sale.shiftId ?? "",
      status: sale.shiftStatus,
      openedAt: sale.shiftOpenedAt,
      closedAt: sale.shiftClosedAt,
    },
    cashier: {
      id: sale.cashierId,
      name: sale.cashierName,
    },
    customer: sale.customerId
      ? {
          id: sale.customerId,
          code: sale.customerCode,
          name: sale.customerName ?? "Customer tanpa nama",
          phone: sale.customerPhone,
          email: sale.customerEmail,
          address: sale.customerAddress,
        }
      : null,
    items: itemRows.map((item) => ({
      id: item.id,
      productItemId: item.productItemId,
      lineNumber: item.lineNumber,
      imageKey: item.imageKey,
      sku: item.sku,
      barcode: item.barcode,
      serialNumber: item.serialNumber,
      productName: item.productName,
      categoryName: item.categoryName,
      weightGram: item.weightGram,
      purityPercent: item.purityPercent,
      exchangePurityPercent: item.exchangePurityPercent,
      size: item.size,
      color: item.color,
      gemstone: item.gemstone,
      listPriceAmount: item.listPriceAmount,
      discountAmount: item.discountAmount,
      finalPriceAmount: item.finalPriceAmount,
    })),
    payments: paymentRows.map((payment) => ({
      id: payment.id,
      method: payment.method,
      provider: payment.provider,
      amount: payment.amount,
      status: payment.status,
      providerReference: payment.providerReference,
      paidAt: payment.paidAt,
      verifiedAt: payment.verifiedAt,
      receivedAmount: getPaymentMetadataNumber(payment.metadata, "receivedAmount"),
      changeAmount: getPaymentMetadataNumber(payment.metadata, "changeAmount"),
      ...(payment.method === "trade_in" ? {
        tradeInCashPayoutAmount: getTradeInCashPayoutAmount(payment.amount, payment.metadata?.tradeInValueAmount),
      } : {}),
      note: getPaymentMetadataString(payment.metadata, "note"),
      verificationDetails: getPaymentMetadataStringRecord(
        payment.metadata,
        "verificationDetails",
      ),
    })),
    hardwareJobs: hardwareJobRows.map((job) => ({
      id: job.id,
      jobType: job.jobType,
      deviceType: job.deviceType,
      status: normalizePrintStatus(job.status),
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      completedAt: job.completedAt,
      failedAt: job.failedAt,
      cancelledAt: job.cancelledAt,
    })),
    auditLogs: auditLogRows,
    timeline,
    receiptCertificate: {
      isReady: sale.status === "completed",
      downloadHref: `/api/sales/${sale.id}/receipt-certificate`,
      htmlHref: `/documents/sales/${sale.id}/receipt-certificate-html`,
      verificationUrl: receiptUrl,
    },
  } satisfies AdminSaleDetailData;
}
