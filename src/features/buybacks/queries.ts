import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  buybackItemProcessings,
  buybackItems,
  buybackPayouts,
  buybacks,
  customerDepositLedger,
  customers,
  hardwareJobs,
  itemBarcodes,
  outlets,
  productCategories,
  productItems,
  productMasters,
  registers,
  saleItems,
  sales,
  shifts,
  users,
} from "@/db/schema";
import type {
  BuybackExistingItemOption,
  BuybackHistoryData,
  BuybackHistoryDateRange,
  BuybackHistoryImagePreview,
  BuybackHistoryPayoutFilter,
  BuybackHistoryProcessingFilter,
  BuybackHistoryPayoutSummary,
  BuybackHistoryRow,
  BuybackInitialData,
} from "@/features/buybacks/contracts";
import { createBuybackHistoryPeriod } from "@/features/buybacks/history-filters";
import { getDefaultPosRegisterCondition } from "@/features/pos/context";
import { getImageUrl } from "@/lib/storage/image-storage";

function parseMoney(value: string | null | undefined) {
  const amount = Number(value ?? 0);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : 0;
}

function readSnapshotText(
  snapshot: Record<string, unknown> | null | undefined,
  key: string,
) {
  const value = snapshot?.[key];
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized || null;
}

function getBuybackSnapshotImageUrl(
  snapshot: Record<string, unknown> | null | undefined,
  resultSnapshot: Record<string, unknown> | null | undefined,
) {
  return getImageUrl(
    readSnapshotText(resultSnapshot, "imageKey") ??
      readSnapshotText(snapshot, "imageKey"),
  );
}

function getBuybackSnapshotDisplayName(
  snapshot: Record<string, unknown> | null | undefined,
) {
  return (
    readSnapshotText(snapshot, "displayName") ??
    readSnapshotText(snapshot, "productMasterName") ??
    readSnapshotText(snapshot, "originalDisplayName") ??
    readSnapshotText(snapshot, "originalProductMasterName") ??
    "Produk Buyback"
  );
}

function getBuybackHistoryImagePreview(item: {
  id: string;
  snapshot: Record<string, unknown>;
  resultSnapshot: Record<string, unknown> | null;
}): BuybackHistoryImagePreview | null {
  const imageUrl = getBuybackSnapshotImageUrl(
    item.snapshot,
    item.resultSnapshot,
  );

  return imageUrl
    ? {
        buybackItemId: item.id,
        displayName: getBuybackSnapshotDisplayName(item.snapshot),
        imageUrl,
      }
    : null;
}

export async function getBuybackInitialData({
  organizationId,
  outletId,
}: {
  organizationId: string;
  outletId?: string | null;
}): Promise<BuybackInitialData> {
  const outlet = outletId
    ? (
        await db
          .select({ id: outlets.id, code: outlets.code, name: outlets.name })
          .from(outlets)
          .where(
            and(
              eq(outlets.id, outletId),
              eq(outlets.organizationId, organizationId),
              eq(outlets.isActive, true),
            ),
          )
          .limit(1)
      )[0] ?? null
    : null;

  const register = outlet
    ? (
        await db
          .select({ id: registers.id, code: registers.code, name: registers.name })
          .from(registers)
          .where(getDefaultPosRegisterCondition(outlet.id))
          .orderBy(asc(registers.name))
          .limit(1)
      )[0] ?? null
    : null;

  const activeShift = register
    ? (
        await db
          .select({
            id: shifts.id,
            openedAt: shifts.openedAt,
            expectedCash: shifts.expectedCash,
          })
          .from(shifts)
          .where(
            and(
              eq(shifts.outletId, outlet!.id),
              eq(shifts.registerId, register.id),
              eq(shifts.status, "open"),
            ),
          )
          .orderBy(desc(shifts.openedAt))
          .limit(1)
      )[0] ?? null
    : null;

  const customerRows = await db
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
        eq(customers.organizationId, organizationId),
        eq(customers.isActive, true),
      ),
    )
    .orderBy(asc(customers.fullName), desc(customers.createdAt))
    .limit(80);

  const customerIds = customerRows.map((row) => row.id);
  const ledgerRows =
    outlet && customerIds.length > 0
      ? await db
          .select({
            customerId: customerDepositLedger.customerId,
            balanceAfter: customerDepositLedger.balanceAfter,
            occurredAt: customerDepositLedger.occurredAt,
            createdAt: customerDepositLedger.createdAt,
          })
          .from(customerDepositLedger)
          .where(
            and(
              eq(customerDepositLedger.organizationId, organizationId),
              eq(customerDepositLedger.outletId, outlet.id),
              inArray(customerDepositLedger.customerId, customerIds),
            ),
          )
          .orderBy(
            desc(customerDepositLedger.occurredAt),
            desc(customerDepositLedger.createdAt),
          )
      : [];

  const latestLedgerByCustomer = new Map<string, (typeof ledgerRows)[number]>();
  for (const row of ledgerRows) {
    if (!latestLedgerByCustomer.has(row.customerId)) {
      latestLedgerByCustomer.set(row.customerId, row);
    }
  }

  return {
    context: { outlet, register, activeShift },
    customers: customerRows.map((customer) => {
      const latest = latestLedgerByCustomer.get(customer.id) ?? null;
      const balance = latest?.balanceAfter ?? "0";
      return {
        ...customer,
        customerDepositBalanceAmount: balance,
        customerDepositBalance: parseMoney(balance),
        customerDepositLastLedgerEntryAt: latest?.occurredAt ?? null,
      };
    }),
  };
}

export async function searchBuybackExistingItems({
  organizationId,
  query,
  limit = 20,
}: {
  organizationId: string;
  query: string;
  limit?: number;
}): Promise<BuybackExistingItemOption[]> {
  const normalizedQuery = query.trim().slice(0, 160);
  if (normalizedQuery.length < 2) return [];

  const pattern = `%${normalizedQuery}%`;
  const barcodeRows = await db
    .select({ itemId: itemBarcodes.itemId })
    .from(itemBarcodes)
    .where(
      and(
        eq(itemBarcodes.organizationId, organizationId),
        eq(itemBarcodes.isActive, true),
        ilike(itemBarcodes.barcodeValue, pattern),
      ),
    )
    .limit(60);
  const barcodeItemIds = Array.from(new Set(barcodeRows.map((row) => row.itemId)));

  const identifierConditions = [
    ilike(productItems.sku, pattern),
    ilike(productItems.barcode, pattern),
    ilike(productItems.qrValue, pattern),
    ilike(productItems.serialNumber, pattern),
    ilike(productItems.displayName, pattern),
    ilike(productMasters.code, pattern),
    ilike(productMasters.name, pattern),
  ];
  if (barcodeItemIds.length > 0) {
    identifierConditions.push(inArray(productItems.id, barcodeItemIds));
  }

  const rows = await db
    .select({
      id: productItems.id,
      sku: productItems.sku,
      barcode: productItems.barcode,
      qrValue: productItems.qrValue,
      serialNumber: productItems.serialNumber,
      productMasterId: productMasters.id,
      productCode: productMasters.code,
      productName: sql<string>`coalesce(${productItems.displayName}, ${productMasters.name})`,
      categoryId: productCategories.id,
      categoryName: productCategories.name,
      weightGram: productItems.weightGram,
      purityPercent: productItems.purityPercent,
      color: productItems.color,
      imageKey: productItems.imageKey,
    })
    .from(productItems)
    .innerJoin(productMasters, eq(productItems.productMasterId, productMasters.id))
    .innerJoin(productCategories, eq(productMasters.categoryId, productCategories.id))
    .where(
      and(
        eq(productItems.organizationId, organizationId),
        eq(productItems.isActive, true),
        eq(productItems.availability, "sold"),
        eq(productItems.locationState, "customer"),
        eq(productMasters.status, "active"),
        eq(productCategories.isActive, true),
        or(...identifierConditions),
      ),
    )
    .orderBy(
      sql`case
        when lower(${productItems.barcode}) = lower(${normalizedQuery}) then 0
        when lower(${productItems.sku}) = lower(${normalizedQuery}) then 1
        when lower(coalesce(${productItems.qrValue}, '')) = lower(${normalizedQuery}) then 2
        else 3
      end`,
      desc(productItems.updatedAt),
      asc(productItems.sku),
    )
    .limit(Math.max(1, Math.min(30, limit)));

  const itemIds = rows.map((row) => row.id);
  const saleRows =
    itemIds.length > 0
      ? await db
          .select({
            productItemId: saleItems.productItemId,
            invoiceNumber: sales.invoiceNumber,
            finalPriceAmount: saleItems.finalPriceAmount,
            completedAt: sales.completedAt,
            createdAt: sales.createdAt,
          })
          .from(saleItems)
          .innerJoin(sales, eq(saleItems.saleId, sales.id))
          .where(
            and(
              inArray(saleItems.productItemId, itemIds),
              eq(sales.organizationId, organizationId),
              inArray(sales.status, ["completed", "partially_refunded"]),
            ),
          )
          .orderBy(desc(sales.completedAt), desc(sales.createdAt))
      : [];

  const latestSaleByItem = new Map<string, (typeof saleRows)[number]>();
  for (const sale of saleRows) {
    if (!latestSaleByItem.has(sale.productItemId)) {
      latestSaleByItem.set(sale.productItemId, sale);
    }
  }

  return rows.map((row) => {
    const latestSale = latestSaleByItem.get(row.id) ?? null;
    return {
      ...row,
      soldAt: latestSale?.completedAt ?? latestSale?.createdAt ?? null,
      lastInvoiceNumber: latestSale?.invoiceNumber ?? null,
      lastSaleFinalPriceAmount: latestSale?.finalPriceAmount ?? null,
    };
  });
}

export async function getBuybackHistoryData({
  organizationId,
  outletId,
  detailId,
  limit = 80,
  offset = 0,
  search = "",
  processingFilter = "all",
  payoutFilter = "all",
  dateRange = "all",
  timeZone = "Asia/Jakarta",
}: {
  organizationId: string;
  outletId: string;
  detailId?: string | null;
  limit?: number;
  offset?: number;
  search?: string;
  processingFilter?: BuybackHistoryProcessingFilter;
  payoutFilter?: BuybackHistoryPayoutFilter;
  dateRange?: BuybackHistoryDateRange;
  timeZone?: string;
}): Promise<BuybackHistoryData> {
  const normalizedSearch = search.trim().slice(0, 160);
  const period = createBuybackHistoryPeriod(dateRange, timeZone);
  const historyConditions = [
    eq(buybacks.organizationId, organizationId),
    eq(buybacks.outletId, outletId),
  ];

  if (period.start) {
    historyConditions.push(
      sql`coalesce(${buybacks.completedAt}, ${buybacks.createdAt}) >= ${period.start}`,
    );
  }
  if (period.end) {
    historyConditions.push(
      sql`coalesce(${buybacks.completedAt}, ${buybacks.createdAt}) < ${period.end}`,
    );
  }

  if (normalizedSearch) {
    const pattern = `%${normalizedSearch}%`;
    const searchCondition = or(
      ilike(buybacks.buybackNumber, pattern),
      ilike(customers.fullName, pattern),
      ilike(customers.customerCode, pattern),
      ilike(customers.phone, pattern),
    );
    if (searchCondition) historyConditions.push(searchCondition);
  }

  if (processingFilter === "pending") {
    historyConditions.push(sql`exists (
      select 1
      from ${buybackItems} history_item
      inner join ${buybackItemProcessings} history_processing
        on history_processing.buyback_item_id = history_item.id
      where history_item.buyback_id = ${buybacks.id}
        and history_processing.status = 'pending'
    )`);
  } else if (processingFilter === "clear") {
    historyConditions.push(sql`not exists (
      select 1
      from ${buybackItems} history_item
      inner join ${buybackItemProcessings} history_processing
        on history_processing.buyback_item_id = history_item.id
      where history_item.buyback_id = ${buybacks.id}
        and history_processing.status = 'pending'
    )`);
  }

  if (payoutFilter !== "all") {
    historyConditions.push(sql`exists (
      select 1
      from ${buybackPayouts} history_payout
      where history_payout.buyback_id = ${buybacks.id}
        and history_payout.method = ${payoutFilter}
    )`);
  }

  const safeLimit = Math.max(1, Math.min(200, limit));
  const safeOffset = Math.max(0, offset);

  const [totalRow] = await db
    .select({
      total: sql<number>`count(${buybacks.id})::int`,
    })
    .from(buybacks)
    .innerJoin(customers, eq(buybacks.customerId, customers.id))
    .where(and(...historyConditions));

  const totalCount = Number(totalRow?.total ?? 0);

  const rows = await db
    .select({
      id: buybacks.id,
      buybackNumber: buybacks.buybackNumber,
      status: buybacks.status,
      totalAmount: buybacks.totalAmount,
      completedAt: buybacks.completedAt,
      createdAt: buybacks.createdAt,
      customerId: customers.id,
      customerCode: customers.customerCode,
      customerName: customers.fullName,
      customerPhone: customers.phone,
      processedByName: users.fullName,
      outletId: outlets.id,
      outletCode: outlets.code,
      outletName: outlets.name,
    })
    .from(buybacks)
    .innerJoin(customers, eq(buybacks.customerId, customers.id))
    .innerJoin(users, eq(buybacks.processedBy, users.id))
    .innerJoin(outlets, eq(buybacks.outletId, outlets.id))
    .where(and(...historyConditions))
    .orderBy(desc(buybacks.completedAt), desc(buybacks.createdAt))
    .limit(safeLimit)
    .offset(safeOffset);

  const ids = rows.map((row) => row.id);
  const [itemCounts, payoutRows, itemPreviewRows] =
    ids.length > 0
      ? await Promise.all([
          db
            .select({
              buybackId: buybackItems.buybackId,
              itemCount: sql<number>`count(${buybackItems.id})::int`,
              processingCount: sql<number>`count(${buybackItemProcessings.id})::int`,
              pendingProcessingCount: sql<number>`coalesce(sum(case when ${buybackItemProcessings.status} = 'pending' then 1 else 0 end), 0)::int`,
            })
            .from(buybackItems)
            .leftJoin(
              buybackItemProcessings,
              eq(buybackItemProcessings.buybackItemId, buybackItems.id),
            )
            .where(inArray(buybackItems.buybackId, ids))
            .groupBy(buybackItems.buybackId),
          db
            .select({
              buybackId: buybackPayouts.buybackId,
              method: buybackPayouts.method,
              amount: buybackPayouts.amount,
              reference: buybackPayouts.reference,
            })
            .from(buybackPayouts)
            .where(inArray(buybackPayouts.buybackId, ids))
            .orderBy(asc(buybackPayouts.createdAt)),
          db
            .select({
              id: buybackItems.id,
              buybackId: buybackItems.buybackId,
              lineNumber: buybackItems.lineNumber,
              snapshot: buybackItems.snapshot,
              resultSnapshot: buybackItemProcessings.resultSnapshot,
            })
            .from(buybackItems)
            .leftJoin(
              buybackItemProcessings,
              eq(buybackItemProcessings.buybackItemId, buybackItems.id),
            )
            .where(inArray(buybackItems.buybackId, ids))
            .orderBy(asc(buybackItems.lineNumber)),
        ])
      : [[], [], []];

  const countByBuyback = new Map(
    itemCounts.map((row) => [
      row.buybackId,
      {
        itemCount: Number(row.itemCount ?? 0),
        processingCount: Number(row.processingCount ?? 0),
        pendingProcessingCount: Number(row.pendingProcessingCount ?? 0),
      },
    ]),
  );
  const payoutsByBuyback = new Map<string, BuybackHistoryPayoutSummary[]>();
  for (const payout of payoutRows) {
    const current = payoutsByBuyback.get(payout.buybackId) ?? [];
    current.push({
      method: payout.method,
      amount: payout.amount,
      reference: payout.reference,
    });
    payoutsByBuyback.set(payout.buybackId, current);
  }

  const imagePreviewsByBuyback = new Map<
    string,
    BuybackHistoryImagePreview[]
  >();
  const firstItemNameByBuyback = new Map<string, string>();
  for (const item of itemPreviewRows) {
    if (!firstItemNameByBuyback.has(item.buybackId)) {
      firstItemNameByBuyback.set(
        item.buybackId,
        getBuybackSnapshotDisplayName(item.snapshot),
      );
    }
    const current = imagePreviewsByBuyback.get(item.buybackId) ?? [];
    if (current.length >= 3) continue;
    const preview = getBuybackHistoryImagePreview(item);
    if (!preview) continue;
    current.push(preview);
    imagePreviewsByBuyback.set(item.buybackId, current);
  }

  const historyRows: BuybackHistoryRow[] = rows.map((row) => ({
    ...row,
    itemCount: countByBuyback.get(row.id)?.itemCount ?? 0,
    processingCount: countByBuyback.get(row.id)?.processingCount ?? 0,
    pendingProcessingCount:
      countByBuyback.get(row.id)?.pendingProcessingCount ?? 0,
    firstItemDisplayName: firstItemNameByBuyback.get(row.id) ?? null,
    imagePreviews: imagePreviewsByBuyback.get(row.id) ?? [],
    payouts: payoutsByBuyback.get(row.id) ?? [],
  }));

  if (!detailId) {
    return { rows: historyRows, detail: null, totalCount };
  }

  let detailBase = historyRows.find((row) => row.id === detailId) ?? null;
  if (!detailBase) {
    const [olderDetail] = await db
      .select({
        id: buybacks.id,
        buybackNumber: buybacks.buybackNumber,
        status: buybacks.status,
        totalAmount: buybacks.totalAmount,
        completedAt: buybacks.completedAt,
        createdAt: buybacks.createdAt,
        customerId: customers.id,
        customerCode: customers.customerCode,
        customerName: customers.fullName,
        customerPhone: customers.phone,
        processedByName: users.fullName,
        outletId: outlets.id,
        outletCode: outlets.code,
        outletName: outlets.name,
      })
      .from(buybacks)
      .innerJoin(customers, eq(buybacks.customerId, customers.id))
      .innerJoin(users, eq(buybacks.processedBy, users.id))
      .innerJoin(outlets, eq(buybacks.outletId, outlets.id))
      .where(
        and(
          eq(buybacks.id, detailId),
          eq(buybacks.organizationId, organizationId),
          eq(buybacks.outletId, outletId),
        ),
      )
      .limit(1);

    if (!olderDetail) {
      return { rows: historyRows, detail: null, totalCount };
    }

    const [olderCount, olderPayouts, olderItemRows] = await Promise.all([
      db
        .select({
          itemCount: sql<number>`count(${buybackItems.id})::int`,
          processingCount: sql<number>`count(${buybackItemProcessings.id})::int`,
          pendingProcessingCount: sql<number>`coalesce(sum(case when ${buybackItemProcessings.status} = 'pending' then 1 else 0 end), 0)::int`,
        })
        .from(buybackItems)
        .leftJoin(
          buybackItemProcessings,
          eq(buybackItemProcessings.buybackItemId, buybackItems.id),
        )
        .where(eq(buybackItems.buybackId, detailId)),
      db
        .select({
          method: buybackPayouts.method,
          amount: buybackPayouts.amount,
          reference: buybackPayouts.reference,
        })
        .from(buybackPayouts)
        .where(eq(buybackPayouts.buybackId, detailId))
        .orderBy(asc(buybackPayouts.createdAt)),
      db
        .select({
          id: buybackItems.id,
          snapshot: buybackItems.snapshot,
          resultSnapshot: buybackItemProcessings.resultSnapshot,
        })
        .from(buybackItems)
        .leftJoin(
          buybackItemProcessings,
          eq(buybackItemProcessings.buybackItemId, buybackItems.id),
        )
        .where(eq(buybackItems.buybackId, detailId))
        .orderBy(asc(buybackItems.lineNumber)),
    ]);

    detailBase = {
      ...olderDetail,
      itemCount: Number(olderCount[0]?.itemCount ?? 0),
      processingCount: Number(olderCount[0]?.processingCount ?? 0),
      pendingProcessingCount: Number(
        olderCount[0]?.pendingProcessingCount ?? 0,
      ),
      firstItemDisplayName: olderItemRows[0]
        ? getBuybackSnapshotDisplayName(olderItemRows[0].snapshot)
        : null,
      imagePreviews: olderItemRows
        .map(getBuybackHistoryImagePreview)
        .filter((preview) => preview !== null)
        .slice(0, 3),
      payouts: olderPayouts,
    };
  }

  const [registerRow, detailItems, receiptJobs] = await Promise.all([
    db
      .select({
        code: registers.code,
        name: registers.name,
        notes: buybacks.notes,
      })
      .from(buybacks)
      .innerJoin(registers, eq(buybacks.registerId, registers.id))
      .where(
        and(
          eq(buybacks.id, detailId),
          eq(buybacks.organizationId, organizationId),
          eq(buybacks.outletId, outletId),
        ),
      )
      .limit(1),
    db
      .select({
        id: buybackItems.id,
        productItemId: buybackItems.productItemId,
        source: buybackItems.source,
        lineNumber: buybackItems.lineNumber,
        weightGram: buybackItems.weightGram,
        purityPercent: buybackItems.purityPercent,
        exchangePurityPercent: buybackItems.exchangePurityPercent,
        buybackPricePerGram: buybackItems.buybackPricePerGram,
        deductionPerGram: buybackItems.deductionPerGram,
        baseAmount: buybackItems.baseAmount,
        deductionAmount: buybackItems.deductionAmount,
        finalAmount: buybackItems.finalAmount,
        snapshot: buybackItems.snapshot,
        resultSnapshot: buybackItemProcessings.resultSnapshot,
        processingType: buybackItemProcessings.processingType,
        processingStatus: buybackItemProcessings.status,
        currentSku: productItems.sku,
        currentBarcode: productItems.barcode,
        currentDisplayName: sql<string | null>`coalesce(${productItems.displayName}, ${productMasters.name})`,
      })
      .from(buybackItems)
      .leftJoin(
        buybackItemProcessings,
        eq(buybackItemProcessings.buybackItemId, buybackItems.id),
      )
      .leftJoin(productItems, eq(buybackItems.productItemId, productItems.id))
      .leftJoin(
        productMasters,
        eq(productItems.productMasterId, productMasters.id),
      )
      .where(eq(buybackItems.buybackId, detailId))
      .orderBy(asc(buybackItems.lineNumber)),
    db
      .select({
        id: hardwareJobs.id,
        status: hardwareJobs.status,
        attempts: hardwareJobs.attempts,
        lastErrorMessage: hardwareJobs.lastErrorMessage,
        createdAt: hardwareJobs.createdAt,
        updatedAt: hardwareJobs.updatedAt,
      })
      .from(hardwareJobs)
      .where(
        and(
          eq(hardwareJobs.organizationId, organizationId),
          eq(hardwareJobs.sourceType, "buyback"),
          eq(hardwareJobs.sourceId, detailId),
          eq(hardwareJobs.jobType, "print_receipt_certificate"),
        ),
      )
      .orderBy(desc(hardwareJobs.createdAt))
      .limit(1),
  ]);

  const register = registerRow[0];
  if (!register) {
    return { rows: historyRows, detail: null, totalCount };
  }

  return {
    rows: historyRows,
    totalCount,
    detail: {
      ...detailBase,
      registerCode: register.code,
      registerName: register.name,
      notes: register.notes,
      items: detailItems.map(({ resultSnapshot, ...item }) => ({
        ...item,
        imageUrl: getBuybackSnapshotImageUrl(item.snapshot, resultSnapshot),
      })),
      receiptJob: receiptJobs[0] ?? null,
    },
  };
}
