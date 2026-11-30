import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  like,
  lt,
  inArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { db } from "@/db";
import {
  cashMovements,
  customerDepositLedger,
  customers,
  hardwareAgents,
  hardwareJobs,
  itemBarcodes,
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
  addBusinessDays,
  addBusinessHours,
  getBusinessDateKey,
  getBusinessDateTimeParts,
  getStartOfBusinessDay,
  getStartOfBusinessHour,
  getStartOfBusinessMonth,
} from "@/lib/time/business-time";
import {
  DEFAULT_POS_REGISTER_MISSING_MESSAGE,
  getDefaultPosRegisterCondition,
} from "@/features/pos/context";
import { buildReceiptPrintNotifications, getReceiptPrintSummary } from "@/features/pos/receipt-print-notifications";
import { getTradeInCashPayoutAmount } from "@/features/pos/trade-in";
import {
  getPosCustomerPhoneVariants,
  normalizePosCustomerPhone,
} from "@/features/pos/customer-state";
import {
  getActiveGoldPriceRateMap,
  normalizePurityKey,
} from "@/features/pricing/metal-price-rates";
import {
  POS_CATALOG_PAGE_SIZE,
  POS_CUSTOMER_SEARCH_LIMIT,
  type PosAvailableItem,
  type PosBasePriceSource,
  type PosCatalogCursor,
  type PosCatalogPage,
  type PosCustomerOption,
  type PosCustomerListData,
  type PosHeldCartItem,
  type PosHeldCartListData,
  type PosInitialData,
  type PosManualPaymentProfile,
  type PosManualPaymentVerificationSource,
  type PosPriceSource,
  type PosScanLookupResult,
  type PosShiftOverviewData,
  type PosTransactionAnalytics,
  type PosTransactionDetailData,
  type PosTransactionListData,
  type PosTransactionRange,
  type PosTransactionTrendGranularity,
  type PosTransactionTrendPoint,
} from "@/features/pos/contracts";

type ScannedPosItemRow = Omit<PosAvailableItem, "activePricePerGram"> & {
  activePricePerGram?: string | null;
  isActive: boolean;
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
  productStatus: "draft" | "active" | "inactive";
  categoryIsActive: boolean;
};

const itemAvailabilityLabels: Record<
  ScannedPosItemRow["availability"],
  string
> = {
  draft: "masih draft",
  migration_hold: "ditahan untuk proses migrasi",
  processing: "sedang dalam pemrosesan Buyback",
  available: "tersedia",
  reserved: "sedang di-reserve",
  inspection: "sedang diperiksa sebagai retur",
  sold: "sudah terjual",
};

const itemConditionLabels: Record<ScannedPosItemRow["condition"], string> = {
  good: "baru",
  used: "bekas",
  damaged: "rusak",
  lost: "hilang",
  returned: "retur",
};

const itemLocationLabels: Record<ScannedPosItemRow["locationState"], string> = {
  outlet: "outlet",
  warehouse: "gudang",
  in_transit: "dalam pengiriman",
  customer: "customer",
  repair: "perbaikan",
};

function mapScannedRowToAvailableItem(
  row: ScannedPosItemRow,
): PosAvailableItem {
  return {
    id: row.id,
    sku: row.sku,
    barcode: row.barcode,
    searchBarcodes: row.searchBarcodes,
    qrValue: row.qrValue,
    serialNumber: row.serialNumber,
    productId: row.productId,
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
    imageKey: row.imageKey,
    productImageKey: row.productImageKey,
    outletId: row.outletId,
    outletCode: row.outletCode,
    outletName: row.outletName,
  };
}

function activeHeldItemNotExistsCondition() {
  return sql`not exists (
    select 1
    from ${posHeldCartItems}
    where ${posHeldCartItems.productItemId} = ${productItems.id}
      and ${posHeldCartItems.isActive} = true
  )`;
}

function activeCatalogBarcodes() {
  return sql<string[]>`array(
    select search_barcode.barcode_value from item_barcodes search_barcode
    where search_barcode.organization_id = ${productItems.organizationId}
      and search_barcode.item_id = ${productItems.id}
      and search_barcode.is_active = true
    order by search_barcode.barcode_value
  )`;
}

type HeldCartItemRow = PosHeldCartItem & {
  heldCartId: string;
};

function mapHeldCartItemRow(row: HeldCartItemRow): PosHeldCartItem {
  return {
    id: row.id,
    sku: row.sku,
    barcode: row.barcode,
    qrValue: row.qrValue,
    serialNumber: row.serialNumber,
    productId: row.productId,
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
    activePricePerGram: row.activePricePerGram,
    transactionWeightGram: row.transactionWeightGram || row.weightGram || undefined,
    priceSource: row.priceSource,
    basePriceSource: row.basePriceSource,
    calculatedBasePriceAmount: row.calculatedBasePriceAmount,
    imageKey: row.imageKey,
    productImageKey: row.productImageKey,
    outletId: row.outletId,
    outletCode: row.outletCode,
    outletName: row.outletName,
    lineNumber: row.lineNumber,
    listPriceAmount: row.listPriceAmount,
    pricePerGram: row.pricePerGram,
    basePriceAmount: row.basePriceAmount,
    discountAmount: row.discountAmount,
    laborAmount: row.laborAmount,
    adjustmentAmount: row.adjustmentAmount,
    finalPriceAmount: row.finalPriceAmount,
  };
}

function parseAmount(amount: string | null) {
  if (!amount) {
    return 0;
  }

  const parsedAmount = Number(amount);

  return Number.isFinite(parsedAmount) ? parsedAmount : 0;
}

function getScannedItemUnavailableMessage({
  row,
  outletId,
}: {
  row: ScannedPosItemRow;
  outletId: string;
}) {
  if (!row.isActive) {
    return `${row.sku} tidak aktif atau sudah diarsipkan.`;
  }

  if (row.productStatus !== "active") {
    return `${row.sku} belum bisa dijual karena produk master belum aktif.`;
  }

  if (!row.categoryIsActive) {
    return `${row.sku} belum bisa dijual karena kategori produk tidak aktif.`;
  }

  if (row.outletId !== outletId) {
    return `${row.sku} berada di ${row.outletName ?? "outlet lain"}, bukan outlet aktif POS ini.`;
  }

  if (row.availability !== "available") {
    return `${row.sku} tidak tersedia untuk dijual karena status item ${itemAvailabilityLabels[row.availability]}.`;
  }

  if (!["good", "used"].includes(row.condition)) {
    return `${row.sku} tidak bisa dijual karena kondisi item ${itemConditionLabels[row.condition]}.`;
  }

  if (row.locationState !== "outlet") {
    return `${row.sku} tidak berada di area jual outlet karena lokasi item ${itemLocationLabels[row.locationState]}.`;
  }

  return `${row.sku} belum memenuhi syarat untuk masuk transaksi POS.`;
}

export async function getPosCustomerOptions({
  organizationId,
  outletId,
  searchQuery = "",
}: {
  organizationId: string;
  outletId: string;
  searchQuery?: string;
}): Promise<PosCustomerOption[]> {
  const query = searchQuery.trim().slice(0, 500);
  const filters = [
    eq(customers.organizationId, organizationId),
    eq(customers.isActive, true),
  ];
  const searchOrder: SQL[] = [];

  if (query) {
    const searchPattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    const searchText = sql`concat_ws(' ', nullif(${customers.customerCode}, ''), ${customers.fullName}, nullif(${customers.phone}, ''), nullif(${customers.email}, ''))`;
    const matches = [ilike(searchText, searchPattern)];
    const exactMatches = [
      sql`lower(${customers.customerCode}) = lower(${query})`,
      sql`lower(${customers.fullName}) = lower(${query})`,
      sql`lower(${customers.email}) = lower(${query})`,
    ];

    const phoneQuery = query.match(
      /^([+()0-9][0-9+().\s-]*)$|^(.+?)\s+([+()0-9][0-9+().\s-]*)$/,
    );
    const name = phoneQuery?.[2];
    const phone = phoneQuery?.[1] ?? phoneQuery?.[3] ?? "";
    const digits = phone.replace(/[^0-9]/g, "");
    const normalizedPhone = normalizePosCustomerPhone(phone);

    if (normalizedPhone && digits.length >= (name ? 8 : 3)) {
      const storedDigits = sql<string>`regexp_replace(${customers.phone}, '[^0-9]', '', 'g')`;
      const variants = getPosCustomerPhoneVariants(normalizedPhone).filter(
        (variant) => variant.length >= 3,
      );
      const nameMatch = name
        ? ilike(customers.fullName, `%${name.replace(/[\\%_]/g, "\\$&")}%`)
        : sql`true`;

      const phoneMatch = or(
        like(storedDigits, `%${digits}%`),
        ...variants.map((variant) => like(storedDigits, `${variant}%`)),
      );
      matches.push(sql`${nameMatch} and ${phoneMatch}`);
      exactMatches.push(sql`${nameMatch} and ${inArray(storedDigits, variants)}`);
    }

    filters.push(sql`(${or(...matches)})`);
    searchOrder.push(sql`case when ${or(...exactMatches)} then 0 else 1 end`);
  }

  const rows = await db
    .select({
      id: customers.id,
      customerCode: customers.customerCode,
      fullName: customers.fullName,
      phone: customers.phone,
      email: customers.email,
    })
    .from(customers)
    .where(and(...filters))
    .orderBy(
      ...searchOrder,
      asc(customers.fullName),
      desc(customers.createdAt),
      asc(customers.id),
    )
    .limit(POS_CUSTOMER_SEARCH_LIMIT);

  if (rows.length === 0) {
    return [];
  }

  const latestDeposits = await db
    .selectDistinctOn([customerDepositLedger.customerId], {
      customerId: customerDepositLedger.customerId,
      balanceAfter: customerDepositLedger.balanceAfter,
      occurredAt: customerDepositLedger.occurredAt,
    })
    .from(customerDepositLedger)
    .where(
      and(
        eq(customerDepositLedger.organizationId, organizationId),
        eq(customerDepositLedger.outletId, outletId),
        inArray(customerDepositLedger.customerId, rows.map((customer) => customer.id)),
      ),
    )
    .orderBy(
      asc(customerDepositLedger.customerId),
      desc(customerDepositLedger.occurredAt),
      desc(customerDepositLedger.createdAt),
    );

  const depositByCustomerId = new Map(
    latestDeposits.map((entry) => [entry.customerId, entry]),
  );

  return rows.map((customer) => {
    const latestDeposit = depositByCustomerId.get(customer.id);
    const balanceAmount = latestDeposit?.balanceAfter ?? "0";

    return {
      ...customer,
      customerDepositBalanceAmount: balanceAmount,
      customerDepositBalance: parseAmount(balanceAmount),
      customerDepositLastLedgerEntryAt: latestDeposit?.occurredAt ?? null,
    };
  });
}

export async function getPosInitialData({
  organizationId,
  outletId,
  timezone,
}: {
  organizationId: string;
  outletId?: string | null;
  timezone: string;
}): Promise<PosInitialData> {
  if (!outletId) {
    return {
      context: {
        outlet: null,
        register: null,
        activeShift: null,
        reopenCandidate: null,
      },
      categories: [],
      items: [],
      catalogPage: { nextCursor: null, hasMore: false },
      customers: [],
      paymentProfiles: [],
    };
  }

  const outletRows = await db
    .select({
      id: outlets.id,
      code: outlets.code,
      name: outlets.name,
    })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, outletId),
        eq(outlets.organizationId, organizationId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1);

  const outlet = outletRows[0] ?? null;

  if (!outlet) {
    return {
      context: {
        outlet: null,
        register: null,
        activeShift: null,
        reopenCandidate: null,
      },
      categories: [],
      items: [],
      catalogPage: { nextCursor: null, hasMore: false },
      customers: [],
      paymentProfiles: [],
    };
  }

  const [registerRows, categoryRows, itemRows, customerOptions, activeRateMap] =
    await Promise.all([
      db
        .select({
          id: registers.id,
          code: registers.code,
          name: registers.name,
          isHardwareHub: registers.isHardwareHub,
        })
        .from(registers)
        .where(getDefaultPosRegisterCondition(outlet.id))
        .orderBy(asc(registers.name))
        .limit(1),

      db
        .select({
          id: productCategories.id,
          code: productCategories.code,
          name: productCategories.name,
          totalAvailableItems: count(productItems.id),
        })
        .from(productCategories)
        .leftJoin(
          productMasters,
          and(
            eq(productMasters.categoryId, productCategories.id),
            eq(productMasters.organizationId, organizationId),
            eq(productMasters.status, "active"),
          ),
        )
        .leftJoin(
          productItems,
          and(
            eq(productItems.productMasterId, productMasters.id),
            eq(productItems.organizationId, organizationId),
            eq(productItems.currentOutletId, outlet.id),
            eq(productItems.isActive, true),
            eq(productItems.availability, "available"),
            inArray(productItems.condition, ["good", "used"]),
            eq(productItems.locationState, "outlet"),
            activeHeldItemNotExistsCondition(),
          ),
        )
        .where(
          and(
            eq(productCategories.organizationId, organizationId),
            eq(productCategories.isActive, true),
          ),
        )
        .groupBy(
          productCategories.id,
          productCategories.code,
          productCategories.name,
        )
        .orderBy(
          asc(productCategories.name),
          asc(productCategories.code),
        ),

      db
        .select({
          id: productItems.id,
          sku: productItems.sku,
          barcode: productItems.barcode,
          searchBarcodes: activeCatalogBarcodes(),
          qrValue: productItems.qrValue,
          serialNumber: productItems.serialNumber,
          weightGram: productItems.weightGram,
          purityPercent: productItems.purityPercent,
          exchangePurityPercent: productItems.exchangePurityPercent,
          size: productItems.size,
          color: productItems.color,
          gemstone: productItems.gemstone,
          deductionPerGram: productItems.deductionPerGram,
          sellingAmount: productItems.sellingAmount,
          imageKey: productItems.imageKey,
          productImageKey: productMasters.imageKey,
          productId: productMasters.id,
          productCode: productMasters.code,
          productName: sql<string>`coalesce(${productItems.displayName}, ${productMasters.name})`,
          categoryId: productCategories.id,
          categoryName: productCategories.name,
          outletId: outlets.id,
          outletCode: outlets.code,
          outletName: outlets.name,
          updatedAt: productItems.updatedAt,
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
        .leftJoin(outlets, eq(productItems.currentOutletId, outlets.id))
        .where(
          and(
            eq(productItems.organizationId, organizationId),
            eq(productItems.currentOutletId, outlet.id),
            eq(productItems.isActive, true),
            eq(productItems.availability, "available"),
            inArray(productItems.condition, ["good", "used"]),
            eq(productItems.locationState, "outlet"),
            eq(productMasters.status, "active"),
            eq(productCategories.isActive, true),
            activeHeldItemNotExistsCondition(),
          ),
        )
        .orderBy(desc(productItems.updatedAt), asc(productItems.sku))
        .limit(POS_CATALOG_PAGE_SIZE + 1),

      getPosCustomerOptions({ organizationId, outletId: outlet.id }),
      getActiveGoldPriceRateMap(organizationId),
    ]);

  const register = registerRows[0] ?? null;
  const currentBusinessDate = getBusinessDateKey(new Date(), timezone);

  const [activeShiftRows, reopenCandidateRows, paymentProfileRows] =
    await Promise.all([
      register
        ? db
            .select({
              id: shifts.id,
              status: shifts.status,
              openedAt: shifts.openedAt,
              openedByName: users.fullName,
              openingCash: shifts.openingCash,
              expectedCash: shifts.expectedCash,
            })
            .from(shifts)
            .leftJoin(users, eq(shifts.openedBy, users.id))
            .where(
              and(
                eq(shifts.outletId, outlet.id),
                eq(shifts.registerId, register.id),
                eq(shifts.status, "open"),
              ),
            )
            .orderBy(desc(shifts.openedAt))
            .limit(1)
        : Promise.resolve([]),
      register
        ? db
            .select({
              id: shifts.id,
              businessDate: shifts.businessDate,
              openedAt: shifts.openedAt,
              closedAt: shifts.closedAt,
              actualCash: shifts.actualCash,
              cashVariance: shifts.cashVariance,
              expectedCash: shifts.expectedCash,
            })
            .from(shifts)
            .where(
              and(
                eq(shifts.outletId, outlet.id),
                eq(shifts.registerId, register.id),
                eq(shifts.status, "closed"),
                eq(shifts.businessDate, currentBusinessDate),
              ),
            )
            .orderBy(desc(shifts.closedAt))
            .limit(1)
        : Promise.resolve([]),
      db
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
          registerName: registers.name,
        })
        .from(manualPaymentProfiles)
        .leftJoin(registers, eq(manualPaymentProfiles.registerId, registers.id))
        .where(
          and(
            eq(manualPaymentProfiles.organizationId, organizationId),
            eq(manualPaymentProfiles.outletId, outlet.id),
            eq(manualPaymentProfiles.isActive, true),
            register
              ? or(
                  sql`${manualPaymentProfiles.registerId} is null`,
                  eq(manualPaymentProfiles.registerId, register.id),
                )
              : sql`${manualPaymentProfiles.registerId} is null`,
          ),
        )
        .orderBy(
          asc(manualPaymentProfiles.displayOrder),
          asc(manualPaymentProfiles.name),
        ),
    ]);



  const paymentProfiles = paymentProfileRows
    .filter(
      (row) =>
        (row.profileType === "edc" &&
          row.verificationSource === "edc_terminal") ||
        (row.profileType === "bank_account" &&
          (row.verificationSource === "bank_app" ||
            row.verificationSource === "bank_statement")),
    )
    .map((row) => ({
      ...row,
      profileType: row.profileType as PosManualPaymentProfile["profileType"],
      verificationSource:
        row.verificationSource as PosManualPaymentVerificationSource,
    }));

  const initialItemRows = itemRows.slice(0, POS_CATALOG_PAGE_SIZE);
  const initialHasMore = itemRows.length > POS_CATALOG_PAGE_SIZE;
  const initialLastItem = initialItemRows.at(-1) ?? null;

  return {
    context: {
      outlet,
      register,
      activeShift: activeShiftRows[0] ?? null,
      reopenCandidate: (() => {
        const candidate = reopenCandidateRows[0];
        if (
          !candidate?.businessDate ||
          !candidate.closedAt ||
          candidate.actualCash === null ||
          candidate.cashVariance === null ||
          candidate.expectedCash === null
        ) {
          return null;
        }
        return {
          id: candidate.id,
          businessDate: candidate.businessDate,
          openedAt: candidate.openedAt,
          closedAt: candidate.closedAt,
          actualCash: candidate.actualCash,
          cashVariance: candidate.cashVariance,
          expectedCash: candidate.expectedCash,
        };
      })(),
    },
    categories: categoryRows.map((category) => ({
      ...category,
      totalAvailableItems: Number(category.totalAvailableItems),
    })),
    items: initialItemRows.map((item) => {
      const { updatedAt, ...availableItem } = item;
      void updatedAt;

      return {
        ...availableItem,
        activePricePerGram:
          activeRateMap.get(normalizePurityKey(item.purityPercent) ?? "")
            ?.ratePerGram ?? null,
      };
    }),
    catalogPage: {
      hasMore: initialHasMore,
      nextCursor:
        initialHasMore && initialLastItem
          ? {
              updatedAtIso: initialLastItem.updatedAt.toISOString(),
              sku: initialLastItem.sku,
            }
          : null,
    },
    customers: customerOptions,
    paymentProfiles,
  } satisfies PosInitialData;
}

export async function getPosCatalogPage({
  organizationId,
  outletId,
  cursor,
  searchQuery,
  categoryId,
}: {
  organizationId: string;
  outletId: string;
  cursor?: PosCatalogCursor | null;
  searchQuery?: string | null;
  categoryId?: string | null;
}): Promise<PosCatalogPage> {
  const normalizedSearch = searchQuery?.trim().slice(0, 160) ?? "";
  const normalizedCategoryId = categoryId?.trim() || null;
  const conditions: SQL[] = [
    eq(productItems.organizationId, organizationId),
    eq(productMasters.organizationId, organizationId),
    eq(productCategories.organizationId, organizationId),
    eq(productItems.currentOutletId, outletId),
    eq(productItems.isActive, true),
    eq(productItems.availability, "available"),
    inArray(productItems.condition, ["good", "used"]),
    eq(productItems.locationState, "outlet"),
    eq(productMasters.status, "active"),
    eq(productCategories.isActive, true),
    activeHeldItemNotExistsCondition(),
  ];

  if (normalizedCategoryId) {
    conditions.push(eq(productCategories.id, normalizedCategoryId));
  }

  if (normalizedSearch) {
    const searchPattern = `%${normalizedSearch.replace(/[\\%_]/g, "\\$&")}%`;
    const searchCondition = or(
      ilike(productItems.sku, searchPattern),
      ilike(productItems.barcode, searchPattern),
      ilike(productItems.qrValue, searchPattern),
      ilike(productItems.serialNumber, searchPattern),
      ilike(productItems.displayName, searchPattern),
      ilike(productMasters.code, searchPattern),
      ilike(productMasters.name, searchPattern),
      ilike(productCategories.name, searchPattern),
      sql`exists (
        select 1 from item_barcodes search_barcode
        where search_barcode.organization_id = ${productItems.organizationId}
          and search_barcode.item_id = ${productItems.id}
          and search_barcode.is_active = true
          and search_barcode.barcode_value ilike ${searchPattern}
      )`,
    );

    if (searchCondition) {
      conditions.push(searchCondition);
    }
  }

  if (cursor) {
    const cursorUpdatedAt = new Date(cursor.updatedAtIso);

    if (Number.isNaN(cursorUpdatedAt.getTime()) || !cursor.sku.trim()) {
      throw new Error("Cursor katalog POS tidak valid.");
    }

    const cursorCondition = or(
      lt(productItems.updatedAt, cursorUpdatedAt),
      and(
        eq(productItems.updatedAt, cursorUpdatedAt),
        gt(productItems.sku, cursor.sku),
      ),
    );

    if (cursorCondition) {
      conditions.push(cursorCondition);
    }
  }

  const rows = await db
    .select({
      id: productItems.id,
      sku: productItems.sku,
      barcode: productItems.barcode,
      searchBarcodes: activeCatalogBarcodes(),
      qrValue: productItems.qrValue,
      serialNumber: productItems.serialNumber,
      weightGram: productItems.weightGram,
      purityPercent: productItems.purityPercent,
      exchangePurityPercent: productItems.exchangePurityPercent,
      size: productItems.size,
      color: productItems.color,
      gemstone: productItems.gemstone,
      deductionPerGram: productItems.deductionPerGram,
      sellingAmount: productItems.sellingAmount,
      imageKey: productItems.imageKey,
      productImageKey: productMasters.imageKey,
      productId: productMasters.id,
      productCode: productMasters.code,
      productName: sql<string>`coalesce(${productItems.displayName}, ${productMasters.name})`,
      categoryId: productCategories.id,
      categoryName: productCategories.name,
      outletId: outlets.id,
      outletCode: outlets.code,
      outletName: outlets.name,
      updatedAt: productItems.updatedAt,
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
    .leftJoin(outlets, eq(productItems.currentOutletId, outlets.id))
    .where(and(...conditions))
    .orderBy(desc(productItems.updatedAt), asc(productItems.sku))
    .limit(POS_CATALOG_PAGE_SIZE + 1);

  const pageRows = rows.slice(0, POS_CATALOG_PAGE_SIZE);
  const hasMore = rows.length > POS_CATALOG_PAGE_SIZE;
  const lastItem = pageRows.at(-1) ?? null;
  const activeRateMap = await getActiveGoldPriceRateMap(organizationId);

  return {
    items: pageRows.map((item) => {
      const { updatedAt, ...availableItem } = item;
      void updatedAt;

      return {
        ...availableItem,
        activePricePerGram:
          activeRateMap.get(normalizePurityKey(item.purityPercent) ?? "")
            ?.ratePerGram ?? null,
      };
    }),
    hasMore,
    nextCursor:
      hasMore && lastItem
        ? {
            updatedAtIso: lastItem.updatedAt.toISOString(),
            sku: lastItem.sku,
          }
        : null,
  };
}

export async function lookupPosItemByScanValue({
  organizationId,
  outletId,
  scanValue,
}: {
  organizationId: string;
  outletId: string;
  scanValue: string;
}): Promise<PosScanLookupResult> {
  const normalizedScanValue = scanValue.trim();

  if (!normalizedScanValue) {
    return {
      status: "invalid",
      message: "Masukkan barcode, QR value, serial number, atau SKU item.",
    };
  }

  if (normalizedScanValue.length > 220) {
    return {
      status: "invalid",
      message: "Kode hasil scan terlalu panjang dan tidak valid.",
    };
  }

  const [barcodeMatches, identifierMatches] = await Promise.all([
    db
      .select({ itemId: itemBarcodes.itemId })
      .from(itemBarcodes)
      .where(
        and(
          eq(itemBarcodes.organizationId, organizationId),
          eq(itemBarcodes.barcodeValue, normalizedScanValue),
          eq(itemBarcodes.isActive, true),
        ),
      ),
    db
      .select({ itemId: productItems.id })
      .from(productItems)
      .where(
        and(
          eq(productItems.organizationId, organizationId),
          or(
            eq(productItems.sku, normalizedScanValue),
            eq(productItems.qrValue, normalizedScanValue),
            eq(productItems.serialNumber, normalizedScanValue),
          ),
        ),
      ),
  ]);

  const candidateItemIds = Array.from(
    new Set([
      ...barcodeMatches.map((row) => row.itemId),
      ...identifierMatches.map((row) => row.itemId),
    ]),
  );

  if (candidateItemIds.length === 0) {
    return {
      status: "not_found",
      message: `${normalizedScanValue} tidak ditemukan di inventory Asihjaya.`,
    };
  }

  if (candidateItemIds.length > 1) {
    return {
      status: "conflict",
      message: `Kode ${normalizedScanValue} terhubung ke lebih dari satu item. Transaksi diblokir; minta manager memperbaiki konflik barcode atau identifier.`,
    };
  }

  const rows = await db
    .select({
      id: productItems.id,
      sku: productItems.sku,
      barcode: productItems.barcode,
      searchBarcodes: activeCatalogBarcodes(),
      qrValue: productItems.qrValue,
      serialNumber: productItems.serialNumber,
      weightGram: productItems.weightGram,
      purityPercent: productItems.purityPercent,
      exchangePurityPercent: productItems.exchangePurityPercent,
      size: productItems.size,
      color: productItems.color,
      gemstone: productItems.gemstone,
      deductionPerGram: productItems.deductionPerGram,
      sellingAmount: productItems.sellingAmount,
      imageKey: productItems.imageKey,
      productImageKey: productMasters.imageKey,
      productId: productMasters.id,
      productCode: productMasters.code,
      productName: sql<string>`coalesce(${productItems.displayName}, ${productMasters.name})`,
      categoryId: productCategories.id,
      categoryName: productCategories.name,
      outletId: outlets.id,
      outletCode: outlets.code,
      outletName: outlets.name,
      isActive: productItems.isActive,
      availability: productItems.availability,
      condition: productItems.condition,
      locationState: productItems.locationState,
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
    .leftJoin(outlets, eq(productItems.currentOutletId, outlets.id))
    .where(
      and(
        eq(productItems.organizationId, organizationId),
        inArray(productItems.id, candidateItemIds),
      ),
    );

  if (rows.length !== 1) {
    return {
      status: "conflict",
      message: `Kode ${normalizedScanValue} tidak dapat dipastikan ke satu item inventory. Transaksi diblokir untuk mencegah item yang salah masuk keranjang.`,
    };
  }

  const row = rows[0]!;

  const [activeHold] = await db
    .select({
      holdNumber: posHeldCarts.holdNumber,
      title: posHeldCarts.title,
    })
    .from(posHeldCartItems)
    .innerJoin(posHeldCarts, eq(posHeldCartItems.heldCartId, posHeldCarts.id))
    .where(
      and(
        eq(posHeldCartItems.productItemId, row.id),
        eq(posHeldCartItems.isActive, true),
        eq(posHeldCarts.organizationId, organizationId),
        eq(posHeldCarts.outletId, outletId),
        eq(posHeldCarts.status, "active"),
      ),
    )
    .limit(1);

  if (activeHold) {
    return {
      status: "unavailable",
      message: `${row.sku} sedang ditahan di ${activeHold.holdNumber}${activeHold.title ? ` (${activeHold.title})` : ""}. Resume atau batalkan hold tersebut sebelum menjual item ini.`,
    };
  }

  const isAvailableForPos =
    row.isActive &&
    row.productStatus === "active" &&
    row.categoryIsActive &&
    row.outletId === outletId &&
    row.availability === "available" &&
    ["good", "used"].includes(row.condition) &&
    row.locationState === "outlet";

  if (!isAvailableForPos) {
    return {
      status: "unavailable",
      message: getScannedItemUnavailableMessage({ row, outletId }),
    };
  }

  const activeRateMap = await getActiveGoldPriceRateMap(organizationId);
  const activePricePerGram =
    activeRateMap.get(normalizePurityKey(row.purityPercent) ?? "")?.ratePerGram ??
    null;

  return {
    status: "found",
    item: mapScannedRowToAvailableItem({
      ...row,
      activePricePerGram,
    }),
    message: activePricePerGram
      ? `${row.sku} ditemukan. Harga standar sudah tersedia dan masih bisa disesuaikan khusus untuk transaksi ini.`
      : `${row.sku} ditemukan. Harga dinamis dapat diatur langsung pada Pricing Item sebelum masuk keranjang.`,
  };
}

const HARDWARE_ONLINE_WINDOW_MS = 2 * 60 * 1000;
const HARDWARE_STALE_WINDOW_MS = 10 * 60 * 1000;

export type PosShellNotification = {
  id: string;
  title: string;
  description: string;
  href: string;
  actionLabel: string;
  tone: "info" | "warning" | "danger";
  icon: "held_cart" | "print" | "shift" | "hardware";
};

export type PosShellStatus = {
  outletName: string;
  registerName: string | null;
  shift: {
    status: "open" | "closed" | "not_configured";
    openedAt: Date | null;
    openingCash: string | null;
    expectedCash: string | null;
    label: string;
  };
  hardware: {
    status: "online" | "stale" | "offline" | "disabled" | "not_configured";
    label: string;
    agentName: string | null;
    lastSeenAt: Date | null;
    hasConfigWarnings: boolean;
  };
  notifications: PosShellNotification[];
};

function readConfigWarnings(value: unknown) {
  if (!value || typeof value !== "object") {
    return [];
  }

  const record = value as Record<string, unknown>;
  const warnings = record.config_warnings;

  return Array.isArray(warnings)
    ? warnings.filter(
        (warning): warning is string => typeof warning === "string",
      )
    : [];
}

function getHardwareStatus({
  agent,
  now,
}: {
  agent: {
    name: string;
    status: "online" | "offline" | "disabled";
    isActive: boolean;
    lastSeenAt: Date | null;
    capabilities: Record<string, unknown> | null;
  } | null;
  now: Date;
}): PosShellStatus["hardware"] {
  if (!agent) {
    return {
      status: "not_configured",
      label: "Hardware Hub belum dibuat",
      agentName: null,
      lastSeenAt: null,
      hasConfigWarnings: false,
    };
  }

  const hasConfigWarnings = readConfigWarnings(agent.capabilities).length > 0;

  if (!agent.isActive || agent.status === "disabled") {
    return {
      status: "disabled",
      label: "Hardware Hub nonaktif",
      agentName: agent.name,
      lastSeenAt: agent.lastSeenAt,
      hasConfigWarnings,
    };
  }

  if (!agent.lastSeenAt) {
    return {
      status: "offline",
      label: "Hardware Hub offline",
      agentName: agent.name,
      lastSeenAt: null,
      hasConfigWarnings,
    };
  }

  const diffMs = now.getTime() - agent.lastSeenAt.getTime();

  if (agent.status === "online" && diffMs <= HARDWARE_ONLINE_WINDOW_MS) {
    return {
      status: hasConfigWarnings ? "stale" : "online",
      label: hasConfigWarnings ? "Hardware perlu cek" : "Printer siap",
      agentName: agent.name,
      lastSeenAt: agent.lastSeenAt,
      hasConfigWarnings,
    };
  }

  if (diffMs <= HARDWARE_STALE_WINDOW_MS) {
    return {
      status: "stale",
      label: "Hardware perlu cek",
      agentName: agent.name,
      lastSeenAt: agent.lastSeenAt,
      hasConfigWarnings,
    };
  }

  return {
    status: "offline",
    label: "Hardware Hub offline",
    agentName: agent.name,
    lastSeenAt: agent.lastSeenAt,
    hasConfigWarnings,
  };
}

function getOutletHardwareBadgeStatus(
  agent: {
    status: "online" | "offline" | "disabled";
    isActive: boolean;
    lastSeenAt: Date | null;
  } | null,
  now: Date,
): "online" | "offline" {
  if (!agent?.isActive || agent.status !== "online" || !agent.lastSeenAt) {
    return "offline";
  }

  const diffMs = now.getTime() - agent.lastSeenAt.getTime();

  return diffMs <= HARDWARE_ONLINE_WINDOW_MS ? "online" : "offline";
}

export async function getPosShellStatus({
  organizationId,
  outletId,
}: {
  organizationId: string;
  outletId?: string | null;
}): Promise<PosShellStatus> {
  const emptyStatus: PosShellStatus = {
    outletName: "Outlet belum dipilih",
    registerName: null,
    shift: {
      status: "not_configured",
      openedAt: null,
      openingCash: null,
      expectedCash: null,
      label: "Outlet belum dipilih",
    },
    hardware: {
      status: "not_configured",
      label: "Hardware Hub belum dicek",
      agentName: null,
      lastSeenAt: null,
      hasConfigWarnings: false,
    },
    notifications: [],
  };

  if (!outletId) {
    return emptyStatus;
  }

  const outletRows = await db
    .select({
      id: outlets.id,
      name: outlets.name,
    })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, outletId),
        eq(outlets.organizationId, organizationId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1);

  const outlet = outletRows[0] ?? null;

  if (!outlet) {
    return emptyStatus;
  }

  const registerRows = await db
    .select({
      id: registers.id,
      name: registers.name,
    })
    .from(registers)
    .where(getDefaultPosRegisterCondition(outlet.id))
    .orderBy(asc(registers.name))
    .limit(1);

  const register = registerRows[0] ?? null;

  if (!register) {
    return {
      outletName: outlet.name,
      registerName: null,
      shift: {
        status: "not_configured",
        openedAt: null,
        openingCash: null,
        expectedCash: null,
        label: "Hardware Hub belum tersedia",
      },
      hardware: {
        status: "not_configured",
        label: "Hardware Hub belum tersedia",
        agentName: null,
        lastSeenAt: null,
        hasConfigWarnings: false,
      },
      notifications: [
        {
          id: "register-not-configured",
          title: "Hardware Hub belum tersedia",
          description: DEFAULT_POS_REGISTER_MISSING_MESSAGE,
          href: "/pos/shift",
          actionLabel: "Cek shift kasir",
          tone: "danger",
          icon: "shift",
        },
      ],
    };
  }

  const [
    activeShiftRows,
    agentRows,
    heldCartSummaryRows,
    receiptPrintSummary,
  ] = await Promise.all([
      db
        .select({
          id: shifts.id,
          openedAt: shifts.openedAt,
          openingCash: shifts.openingCash,
          expectedCash: shifts.expectedCash,
        })
        .from(shifts)
        .where(
          and(
            eq(shifts.outletId, outlet.id),
            eq(shifts.registerId, register.id),
            eq(shifts.status, "open"),
          ),
        )
        .orderBy(desc(shifts.openedAt))
        .limit(1),

      db
        .select({
          name: hardwareAgents.name,
          status: hardwareAgents.status,
          isActive: hardwareAgents.isActive,
          lastSeenAt: hardwareAgents.lastSeenAt,
          capabilities: hardwareAgents.capabilities,
        })
        .from(hardwareAgents)
        .where(
          and(
            eq(hardwareAgents.organizationId, organizationId),
            eq(hardwareAgents.outletId, outlet.id),
            eq(hardwareAgents.registerId, register.id),
          ),
        )
        .orderBy(
          desc(hardwareAgents.lastSeenAt),
          desc(hardwareAgents.updatedAt),
        )
        .limit(1),

      db
        .select({
          activeCount: count(),
          totalItems: sql<number>`coalesce(sum(${posHeldCarts.itemCount}), 0)::int`,
          totalAmount: sql<string>`coalesce(sum(${posHeldCarts.totalAmount}), 0)::text`,
        })
        .from(posHeldCarts)
        .where(
          and(
            eq(posHeldCarts.organizationId, organizationId),
            eq(posHeldCarts.outletId, outlet.id),
            eq(posHeldCarts.registerId, register.id),
            eq(posHeldCarts.status, "active"),
          ),
        ),

      getReceiptPrintSummary({ organizationId, outletId: outlet.id, registerId: register.id }),
    ]);

  const activeShift = activeShiftRows[0] ?? null;
  const hardware = getHardwareStatus({
    agent: agentRows[0] ?? null,
    now: new Date(),
  });
  const heldCartSummary = heldCartSummaryRows[0] ?? {
    activeCount: 0,
    totalItems: 0,
    totalAmount: "0",
  };
  const notifications: PosShellNotification[] = [];

  if (!activeShift) {
    notifications.push({
      id: "shift-closed",
      title: "Shift kasir belum aktif",
      description:
        "Buka shift terlebih dahulu sebelum menerima pembayaran POS.",
      href: "/pos/shift",
      actionLabel: "Buka Shift Kasir",
      tone: "danger",
      icon: "shift",
    });
  }

  if (heldCartSummary.activeCount > 0) {
    notifications.push({
      id: "held-carts",
      title: `${heldCartSummary.activeCount} transaksi tertahan`,
      description: `${heldCartSummary.totalItems} item sedang terkunci di transaksi tertahan.`,
      href: "/pos/ditahan",
      actionLabel: "Buka Tertahan",
      tone: "warning",
      icon: "held_cart",
    });
  }

  notifications.push(...buildReceiptPrintNotifications(receiptPrintSummary, hardware.status));

  if (hardware.status !== "online") {
    notifications.push({
      id: "hardware-status",
      title: hardware.label,
      description: hardware.agentName
        ? `Perangkat ${hardware.agentName} perlu dicek sebelum silent print berjalan normal.`
        : "Hardware Hub belum siap untuk silent print nota dan certificate.",
      href: "/pos/shift",
      actionLabel: "Cek Perangkat",
      tone: hardware.status === "stale" ? "warning" : "danger",
      icon: "hardware",
    });
  }

  return {
    outletName: outlet.name,
    registerName: register.name,
    shift: activeShift
      ? {
          status: "open",
          openedAt: activeShift.openedAt,
          openingCash: activeShift.openingCash,
          expectedCash: activeShift.expectedCash,
          label: "Shift aktif",
        }
      : {
          status: "closed",
          openedAt: null,
          openingCash: null,
          expectedCash: null,
          label: "Shift belum aktif",
        },
    hardware,
    notifications,
  };
}

const POS_TRANSACTION_LIST_LIMIT = 50;
const POS_CUSTOMER_LIST_LIMIT = 80;

function parseTransactionAmount(value: string | number | null) {
  const parsedValue = typeof value === "number" ? value : Number(value ?? 0);

  return Number.isFinite(parsedValue) ? parsedValue : 0;
}

function getPaymentStatusFromAmounts(
  totalAmount: number,
  paidAmount: number,
): "paid" | "partial" | "pending" {
  if (paidAmount >= totalAmount) {
    return "paid";
  }

  if (paidAmount > 0) {
    return "partial";
  }

  return "pending";
}

function normalizeTransactionRange(range?: string | null): PosTransactionRange {
  if (range === "7d" || range === "30d" || range === "all") {
    return range;
  }

  return "today";
}

function getTransactionRangeStart(
  range: PosTransactionRange,
  timeZone: string,
  now = new Date(),
) {
  if (range === "all") {
    return null;
  }

  if (range === "7d") {
    return getStartOfBusinessDay(now, timeZone, -6);
  }

  if (range === "30d") {
    return getStartOfBusinessDay(now, timeZone, -29);
  }

  return getStartOfBusinessDay(now, timeZone);
}

function getTransactionRangeEnd(
  range: PosTransactionRange,
  timeZone: string,
  now = new Date(),
) {
  if (range === "all") {
    return null;
  }

  return getStartOfBusinessDay(now, timeZone, 1);
}

function getBusinessHourKey(date: Date, timeZone: string) {
  const parts = getBusinessDateTimeParts(date, timeZone);

  return [
    parts.year,
    String(parts.month).padStart(2, "0"),
    String(parts.day).padStart(2, "0"),
    String(parts.hour).padStart(2, "0"),
  ].join("-");
}

function getBusinessHourLabel(date: Date, timeZone: string) {
  const parts = getBusinessDateTimeParts(date, timeZone);
  return `${String(parts.hour).padStart(2, "0")}.00`;
}

function getBusinessMonthKey(date: Date, timeZone: string) {
  const parts = getBusinessDateTimeParts(date, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}`;
}

function createPosTransactionTrendSkeleton({
  start,
  end,
  granularity,
  timeZone,
}: {
  start: Date;
  end: Date;
  granularity: PosTransactionTrendGranularity;
  timeZone: string;
}): PosTransactionTrendPoint[] {
  const points: PosTransactionTrendPoint[] = [];
  const maxPoints = granularity === "hour" ? 48 : granularity === "day" ? 31 : 240;

  for (let cursor = start; cursor < end && points.length < maxPoints; ) {
    const dateKey =
      granularity === "hour"
        ? getBusinessHourKey(cursor, timeZone)
        : granularity === "month"
          ? getBusinessMonthKey(cursor, timeZone)
          : getBusinessDateKey(cursor, timeZone);
    const label =
      granularity === "hour"
        ? getBusinessHourLabel(cursor, timeZone)
        : granularity === "month"
          ? new Intl.DateTimeFormat("id-ID", {
              month: "short",
              year: "numeric",
              timeZone,
            }).format(cursor)
          : new Intl.DateTimeFormat("id-ID", {
              day: "numeric",
              month: "short",
              timeZone,
            }).format(cursor);

    points.push({
      dateKey,
      label,
      revenue: 0,
      transactionCount: 0,
      itemSold: 0,
    });

    cursor =
      granularity === "hour"
        ? addBusinessHours(cursor, 1, timeZone)
        : granularity === "month"
          ? getStartOfBusinessMonth(cursor, timeZone, 1)
          : addBusinessDays(cursor, 1, timeZone);
  }

  return points;
}

async function getPosTransactionAnalyticsData({
  organizationId,
  outletId,
  range,
  shiftId,
  timeZone,
}: {
  organizationId: string;
  outletId: string;
  range: PosTransactionRange;
  shiftId: string | null;
  timeZone: string;
}): Promise<PosTransactionAnalytics> {
  const now = new Date();
  const baseFilters: SQL[] = [
    eq(sales.organizationId, organizationId),
    eq(sales.outletId, outletId),
    eq(sales.status, "completed"),
  ];

  if (shiftId) {
    baseFilters.push(eq(sales.shiftId, shiftId));
  }

  const earliestCompletedAt =
    range === "all"
      ? (
          await db
            .select({ completedAt: sales.completedAt })
            .from(sales)
            .where(and(...baseFilters))
            .orderBy(asc(sales.completedAt))
            .limit(1)
        )[0]?.completedAt ?? null
      : null;

  const rangeStart = getTransactionRangeStart(range, timeZone, now);
  const rangeEnd = getTransactionRangeEnd(range, timeZone, now);
  const currentHourEnd = addBusinessHours(
    getStartOfBusinessHour(now, timeZone),
    1,
    timeZone,
  );
  const tomorrowStart = getStartOfBusinessDay(now, timeZone, 1);
  const chartGranularity: PosTransactionTrendGranularity =
    range === "today" ? "hour" : range === "all" ? "month" : "day";
  const trendStart =
    range === "all"
      ? getStartOfBusinessMonth(earliestCompletedAt ?? now, timeZone)
      : (rangeStart ?? getStartOfBusinessDay(now, timeZone));
  const trendEnd =
    range === "today"
      ? currentHourEnd > tomorrowStart
        ? tomorrowStart
        : currentHourEnd
      : range === "all"
        ? getStartOfBusinessMonth(now, timeZone, 1)
        : (rangeEnd ?? tomorrowStart);

  const summaryFilters = [...baseFilters];

  if (rangeStart) {
    summaryFilters.push(gte(sales.completedAt, rangeStart));
  }

  if (rangeEnd) {
    summaryFilters.push(lt(sales.completedAt, rangeEnd));
  }

  const trendFilters: SQL[] = [
    ...baseFilters,
    gte(sales.completedAt, trendStart),
    lt(sales.completedAt, trendEnd),
  ];
  const trendBucketSql =
    chartGranularity === "hour"
      ? sql<string>`to_char(${sales.completedAt} at time zone ${timeZone}, 'YYYY-MM-DD-HH24')`
      : chartGranularity === "month"
        ? sql<string>`to_char(${sales.completedAt} at time zone ${timeZone}, 'YYYY-MM')`
        : sql<string>`to_char(${sales.completedAt} at time zone ${timeZone}, 'YYYY-MM-DD')`;

  const [summaryRows, itemRows, trendRows, trendItemRows] = await Promise.all([
    db
      .select({
        totalAmount: sql<number>`coalesce(sum(${sales.totalAmount}), 0)`.mapWith(Number),
        totalTransactions: count(),
      })
      .from(sales)
      .where(and(...summaryFilters)),
    db
      .select({ totalItems: count() })
      .from(saleItems)
      .innerJoin(sales, eq(saleItems.saleId, sales.id))
      .where(and(...summaryFilters)),
    db
      .select({
        bucket: trendBucketSql,
        revenue: sql<number>`coalesce(sum(${sales.totalAmount}), 0)`.mapWith(Number),
        transactionCount: count(),
      })
      .from(sales)
      .where(and(...trendFilters))
      .groupBy(sql`1`)
      .orderBy(sql`1`),
    db
      .select({
        bucket: trendBucketSql,
        itemSold: count(),
      })
      .from(saleItems)
      .innerJoin(sales, eq(saleItems.saleId, sales.id))
      .where(and(...trendFilters))
      .groupBy(sql`1`)
      .orderBy(sql`1`),
  ]);

  const totalAmount = parseTransactionAmount(summaryRows[0]?.totalAmount ?? 0);
  const totalTransactions = Number(summaryRows[0]?.totalTransactions ?? 0);
  const totalItems = Number(itemRows[0]?.totalItems ?? 0);
  const trendSalesByBucket = new Map(
    trendRows.map((row) => [
      row.bucket,
      {
        revenue: parseTransactionAmount(row.revenue),
        transactionCount: Number(row.transactionCount ?? 0),
      },
    ]),
  );
  const trendItemsByBucket = new Map(
    trendItemRows.map((row) => [row.bucket, Number(row.itemSold ?? 0)]),
  );
  const trend = createPosTransactionTrendSkeleton({
    start: trendStart,
    end: trendEnd,
    granularity: chartGranularity,
    timeZone,
  }).map((point) => {
    const salesBucket = trendSalesByBucket.get(point.dateKey);

    return {
      ...point,
      revenue: salesBucket?.revenue ?? 0,
      transactionCount: salesBucket?.transactionCount ?? 0,
      itemSold: trendItemsByBucket.get(point.dateKey) ?? 0,
    };
  });

  return {
    totalTransactions,
    totalAmount,
    totalItems,
    averageTransaction:
      totalTransactions > 0 ? Math.round(totalAmount / totalTransactions) : 0,
    trend,
    chartDescription:
      range === "today"
        ? "Penjualan bersih per jam hari ini."
        : range === "7d"
          ? "Penjualan bersih per hari selama tujuh hari terakhir."
          : range === "30d"
            ? "Penjualan bersih per hari selama tiga puluh hari terakhir."
            : "Penjualan bersih per bulan untuk seluruh riwayat transaksi.",
    chartBucketLabel:
      chartGranularity === "hour"
        ? "Per jam"
        : chartGranularity === "month"
          ? "Per bulan"
          : "Per hari",
    chartGranularity,
    bestLabel:
      chartGranularity === "hour"
        ? "Jam terbaik"
        : chartGranularity === "month"
          ? "Bulan terbaik"
          : "Hari terbaik",
  };
}

function createEmptyPosTransactionAnalytics(
  range: PosTransactionRange,
): PosTransactionAnalytics {
  const chartGranularity: PosTransactionTrendGranularity =
    range === "today" ? "hour" : range === "all" ? "month" : "day";

  return {
    totalTransactions: 0,
    totalAmount: 0,
    totalItems: 0,
    averageTransaction: 0,
    trend: [],
    chartDescription:
      range === "today"
        ? "Penjualan bersih per jam hari ini."
        : range === "7d"
          ? "Penjualan bersih per hari selama tujuh hari terakhir."
          : range === "30d"
            ? "Penjualan bersih per hari selama tiga puluh hari terakhir."
            : "Penjualan bersih per bulan untuk seluruh riwayat transaksi.",
    chartBucketLabel:
      chartGranularity === "hour"
        ? "Per jam"
        : chartGranularity === "month"
          ? "Per bulan"
          : "Per hari",
    chartGranularity,
    bestLabel:
      chartGranularity === "hour"
        ? "Jam terbaik"
        : chartGranularity === "month"
          ? "Bulan terbaik"
          : "Hari terbaik",
  };
}

function createEmptyPosShiftOverview(): PosShiftOverviewData {
  return {
    outlet: null,
    register: null,
    activeShift: null,
    recentTransactions: [],
  };
}

function createEmptyShiftCashSummary(openingCash = 0) {
  return {
    openingBalance: openingCash,
    cashSales: 0,
    cashIn: 0,
    cashOut: 0,
    cashRefunds: 0,
    closingAdjustments: 0,
    expectedCash: openingCash,
    movementCount: 0,
  };
}

function summarizeShiftCashMovements(
  movements: Array<{
    type: string;
    amount: string | number | null;
  }>,
  fallbackOpeningCash: string | number | null,
): NonNullable<PosShiftOverviewData["activeShift"]>["cashSummary"] {
  const fallbackOpeningCashAmount = parseTransactionAmount(fallbackOpeningCash);
  const summary = createEmptyShiftCashSummary(0);

  for (const movement of movements) {
    const amount = parseTransactionAmount(movement.amount);

    if (movement.type === "opening_balance") {
      summary.openingBalance += amount;
      continue;
    }

    if (movement.type === "cash_sale") {
      summary.cashSales += amount;
      continue;
    }

    if (movement.type === "cash_in") {
      summary.cashIn += amount;
      continue;
    }

    if (movement.type === "cash_out") {
      summary.cashOut += amount;
      continue;
    }

    if (movement.type === "cash_refund") {
      summary.cashRefunds += amount;
      continue;
    }

    if (movement.type === "closing_adjustment") {
      summary.closingAdjustments += amount;
    }
  }

  summary.movementCount = movements.length;

  if (
    summary.openingBalance === 0 &&
    !movements.some((movement) => movement.type === "opening_balance")
  ) {
    summary.openingBalance = fallbackOpeningCashAmount;
  }

  summary.expectedCash =
    summary.openingBalance +
    summary.cashSales +
    summary.cashIn +
    summary.closingAdjustments -
    summary.cashOut -
    summary.cashRefunds;

  return summary;
}

export async function getPosHeldCartListData({
  organizationId,
  outletId,
  query,
}: {
  organizationId: string;
  outletId?: string | null;
  query?: string | null;
}): Promise<PosHeldCartListData> {
  const normalizedQuery = query?.trim() ?? "";

  if (!outletId) {
    return {
      outlet: null,
      register: null,
      query: normalizedQuery,
      heldCarts: [],
      summary: {
        totalHeldCarts: 0,
        totalItems: 0,
        totalAmount: 0,
      },
    };
  }

  const outletRows = await db
    .select({
      id: outlets.id,
      code: outlets.code,
      name: outlets.name,
    })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, outletId),
        eq(outlets.organizationId, organizationId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1);

  const outlet = outletRows[0] ?? null;

  if (!outlet) {
    return {
      outlet: null,
      register: null,
      query: normalizedQuery,
      heldCarts: [],
      summary: {
        totalHeldCarts: 0,
        totalItems: 0,
        totalAmount: 0,
      },
    };
  }

  const [registerRows, hardwareAgentRows] = await Promise.all([
    db
      .select({
        id: registers.id,
        code: registers.code,
        name: registers.name,
        isHardwareHub: registers.isHardwareHub,
      })
      .from(registers)
      .where(getDefaultPosRegisterCondition(outlet.id))
      .orderBy(asc(registers.name))
      .limit(1),

    db
      .select({
        status: hardwareAgents.status,
        isActive: hardwareAgents.isActive,
        lastSeenAt: hardwareAgents.lastSeenAt,
      })
      .from(hardwareAgents)
      .where(
        and(
          eq(hardwareAgents.organizationId, organizationId),
          eq(hardwareAgents.outletId, outlet.id),
          eq(hardwareAgents.isActive, true),
        ),
      )
      .orderBy(desc(hardwareAgents.lastSeenAt), desc(hardwareAgents.updatedAt))
      .limit(1),
  ]);

  const register = registerRows[0] ?? null;
  const outletWithHardwareStatus = {
    ...outlet,
    hardwareStatus: getOutletHardwareBadgeStatus(
      hardwareAgentRows[0] ?? null,
      new Date(),
    ),
  };

  if (!register) {
    return {
      outlet: outletWithHardwareStatus,
      register: null,
      query: normalizedQuery,
      heldCarts: [],
      summary: {
        totalHeldCarts: 0,
        totalItems: 0,
        totalAmount: 0,
      },
    };
  }

  const filters: SQL[] = [
    eq(posHeldCarts.organizationId, organizationId),
    eq(posHeldCarts.outletId, outlet.id),
    eq(posHeldCarts.registerId, register.id),
    eq(posHeldCarts.status, "active"),
  ];

  if (normalizedQuery) {
    const searchPattern = `%${normalizedQuery}%`;
    const itemHeldCartRows = await db
      .selectDistinct({
        heldCartId: posHeldCartItems.heldCartId,
      })
      .from(posHeldCartItems)
      .innerJoin(posHeldCarts, eq(posHeldCartItems.heldCartId, posHeldCarts.id))
      .innerJoin(
        productItems,
        eq(posHeldCartItems.productItemId, productItems.id),
      )
      .innerJoin(
        productMasters,
        eq(productItems.productMasterId, productMasters.id),
      )
      .where(
        and(
          eq(posHeldCarts.organizationId, organizationId),
          eq(posHeldCarts.outletId, outlet.id),
          eq(posHeldCarts.registerId, register.id),
          eq(posHeldCarts.status, "active"),
          eq(posHeldCartItems.isActive, true),
          or(
            ilike(productItems.sku, searchPattern),
            ilike(productItems.barcode, searchPattern),
            ilike(productItems.serialNumber, searchPattern),
            ilike(productItems.displayName, searchPattern),
            ilike(productMasters.code, searchPattern),
            ilike(productMasters.name, searchPattern),
          ),
        ),
      )
      .limit(80);

    const matchingHeldCartIds = itemHeldCartRows.map((row) => row.heldCartId);
    const searchCondition = or(
      ilike(posHeldCarts.holdNumber, searchPattern),
      ilike(posHeldCarts.title, searchPattern),
      ilike(posHeldCarts.note, searchPattern),
      ilike(customers.customerCode, searchPattern),
      ilike(customers.fullName, searchPattern),
      ilike(customers.phone, searchPattern),
      matchingHeldCartIds.length > 0
        ? inArray(posHeldCarts.id, matchingHeldCartIds)
        : undefined,
    );

    if (searchCondition) {
      filters.push(searchCondition);
    }
  }

  const heldCartRows = await db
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
    .where(and(...filters))
    .orderBy(desc(posHeldCarts.createdAt))
    .limit(50);

  const heldCartIds = heldCartRows.map((heldCart) => heldCart.id);

  const heldCartItemRows: HeldCartItemRow[] =
    heldCartIds.length > 0
      ? await db
          .select({
            heldCartId: posHeldCartItems.heldCartId,
            lineNumber: posHeldCartItems.lineNumber,
            listPriceAmount: posHeldCartItems.listPriceAmount,
            discountAmount: posHeldCartItems.discountAmount,
            finalPriceAmount: posHeldCartItems.finalPriceAmount,
            id: productItems.id,
            sku: productItems.sku,
            barcode: productItems.barcode,
            qrValue: productItems.qrValue,
            serialNumber: productItems.serialNumber,
            weightGram: productItems.weightGram,
            transactionWeightGram: sql<string>`coalesce(nullif(${posHeldCartItems.snapshot}->>'weightGram', ''), cast(${productItems.weightGram} as text), '')`,
            purityPercent: productItems.purityPercent,
            exchangePurityPercent: productItems.exchangePurityPercent,
            size: productItems.size,
            color: productItems.color,
            gemstone: productItems.gemstone,
            deductionPerGram: productItems.deductionPerGram,
            sellingAmount: productItems.sellingAmount,
            activePricePerGram: sql<string | null>`case
              when ${posHeldCartItems.snapshot}->>'priceSource' = 'manual_override'
                then nullif(${posHeldCartItems.snapshot}->>'globalPricePerGram', '')
              else coalesce(
                nullif(${posHeldCartItems.snapshot}->>'globalPricePerGram', ''),
                nullif(${posHeldCartItems.snapshot}->>'pricePerGram', '')
              )
            end`,
            priceSource: sql<PosPriceSource>`case when ${posHeldCartItems.snapshot}->>'priceSource' = 'manual_override' then 'manual_override' else 'global' end`,
            pricePerGram: sql<string>`coalesce(${posHeldCartItems.snapshot}->>'pricePerGram', '0')`,
            basePriceSource: sql<PosBasePriceSource>`case when ${posHeldCartItems.snapshot}->>'basePriceSource' = 'manual_override' then 'manual_override' else 'calculated' end`,
            calculatedBasePriceAmount: sql<string>`coalesce(
              nullif(${posHeldCartItems.snapshot}->>'calculatedBasePriceAmount', ''),
              cast(${posHeldCartItems.listPriceAmount} as text)
            )`,
            basePriceAmount: posHeldCartItems.listPriceAmount,
            laborAmount: sql<string>`coalesce(${posHeldCartItems.snapshot}->>'laborAmount', '0')`,
            adjustmentAmount: sql<string>`coalesce(${posHeldCartItems.snapshot}->>'adjustmentAmount', '0')`,
            imageKey: sql<string | null>`coalesce(
              nullif(${posHeldCartItems.snapshot}->>'imageKey', ''),
              ${productItems.imageKey}
            )`,
            productImageKey: sql<string | null>`coalesce(
              nullif(${posHeldCartItems.snapshot}->>'productImageKey', ''),
              ${productMasters.imageKey}
            )`,
            productId: productMasters.id,
            productCode: productMasters.code,
            productName: sql<string>`coalesce(${productItems.displayName}, ${productMasters.name})`,
            categoryId: productCategories.id,
            categoryName: productCategories.name,
            outletId: outlets.id,
            outletCode: outlets.code,
            outletName: outlets.name,
          })
          .from(posHeldCartItems)
          .innerJoin(
            productItems,
            eq(posHeldCartItems.productItemId, productItems.id),
          )
          .innerJoin(
            productMasters,
            eq(productItems.productMasterId, productMasters.id),
          )
          .innerJoin(
            productCategories,
            eq(productMasters.categoryId, productCategories.id),
          )
          .leftJoin(outlets, eq(productItems.currentOutletId, outlets.id))
          .where(
            and(
              inArray(posHeldCartItems.heldCartId, heldCartIds),
              eq(posHeldCartItems.isActive, true),
            ),
          )
          .orderBy(asc(posHeldCartItems.lineNumber))
      : [];

  const itemRowsByHeldCartId = new Map<string, PosHeldCartItem[]>();

  for (const itemRow of heldCartItemRows) {
    const currentItems = itemRowsByHeldCartId.get(itemRow.heldCartId) ?? [];
    currentItems.push(mapHeldCartItemRow(itemRow));
    itemRowsByHeldCartId.set(itemRow.heldCartId, currentItems);
  }

  const heldCarts = heldCartRows.map((heldCart) => ({
    id: heldCart.id,
    holdNumber: heldCart.holdNumber,
    status: heldCart.status,
    title: heldCart.title,
    note: heldCart.note,
    itemCount: heldCart.itemCount,
    subtotalAmount: heldCart.subtotalAmount,
    discountAmount: heldCart.discountAmount,
    totalAmount: heldCart.totalAmount,
    createdAt: heldCart.createdAt,
    updatedAt: heldCart.updatedAt,
    customer: heldCart.customerId
      ? {
          id: heldCart.customerId,
          customerCode: heldCart.customerCode,
          fullName: heldCart.customerName ?? "Customer tanpa nama",
          phone: heldCart.customerPhone,
          email: heldCart.customerEmail,
          customerDepositBalanceAmount: "0",
          customerDepositBalance: 0,
          customerDepositLastLedgerEntryAt: null,
        }
      : null,
    heldBy: {
      id: heldCart.heldByUserId,
      fullName: heldCart.heldByName,
    },
    shiftId: heldCart.shiftId,
    registerId: heldCart.registerId,
    items: itemRowsByHeldCartId.get(heldCart.id) ?? [],
  }));

  return {
    outlet: outletWithHardwareStatus,
    register,
    query: normalizedQuery,
    heldCarts,
    summary: {
      totalHeldCarts: heldCarts.length,
      totalItems: heldCarts.reduce(
        (total, heldCart) => total + heldCart.itemCount,
        0,
      ),
      totalAmount: heldCarts.reduce(
        (total, heldCart) =>
          total + parseTransactionAmount(heldCart.totalAmount),
        0,
      ),
    },
  } satisfies PosHeldCartListData;
}

export async function getPosCustomerListData({
  organizationId,
  outletId,
  query,
}: {
  organizationId: string;
  outletId?: string | null;
  query?: string | null;
}): Promise<PosCustomerListData> {
  const normalizedQuery = query?.trim() ?? "";

  if (!outletId) {
    return {
      outlet: null,
      query: normalizedQuery,
      customers: [],
      summary: {
        totalCustomers: 0,
        customersWithTransactions: 0,
        totalTransactionAmount: 0,
      },
    };
  }

  const outletRows = await db
    .select({
      id: outlets.id,
      code: outlets.code,
      name: outlets.name,
    })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, outletId),
        eq(outlets.organizationId, organizationId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1);

  const outlet = outletRows[0] ?? null;

  if (!outlet) {
    return {
      outlet: null,
      query: normalizedQuery,
      customers: [],
      summary: {
        totalCustomers: 0,
        customersWithTransactions: 0,
        totalTransactionAmount: 0,
      },
    };
  }

  const [hardwareAgent] = await db
    .select({
      status: hardwareAgents.status,
      isActive: hardwareAgents.isActive,
      lastSeenAt: hardwareAgents.lastSeenAt,
    })
    .from(hardwareAgents)
    .where(
      and(
        eq(hardwareAgents.organizationId, organizationId),
        eq(hardwareAgents.outletId, outlet.id),
        eq(hardwareAgents.isActive, true),
      ),
    )
    .orderBy(desc(hardwareAgents.lastSeenAt), desc(hardwareAgents.updatedAt))
    .limit(1);

  const outletWithHardwareStatus = {
    ...outlet,
    hardwareStatus: getOutletHardwareBadgeStatus(
      hardwareAgent ?? null,
      new Date(),
    ),
  };
  const filters: SQL[] = [
    eq(customers.organizationId, organizationId),
    eq(customers.isActive, true),
  ];

  if (normalizedQuery) {
    const searchPattern = `%${normalizedQuery}%`;
    const searchCondition = or(
      ilike(customers.customerCode, searchPattern),
      ilike(customers.fullName, searchPattern),
      ilike(customers.phone, searchPattern),
      ilike(customers.email, searchPattern),
    );

    if (searchCondition) {
      filters.push(searchCondition);
    }
  }

  const customerRows = await db
    .select({
      id: customers.id,
      customerCode: customers.customerCode,
      fullName: customers.fullName,
      phone: customers.phone,
      email: customers.email,
      address: customers.address,
      notes: customers.notes,
      isActive: customers.isActive,
      createdAt: customers.createdAt,
    })
    .from(customers)
    .where(and(...filters))
    .orderBy(asc(customers.fullName), desc(customers.createdAt))
    .limit(POS_CUSTOMER_LIST_LIMIT);

  const customerIds = customerRows.map((customer) => customer.id);

  const saleRows =
    customerIds.length > 0
      ? await db
          .select({
            id: sales.id,
            customerId: sales.customerId,
            invoiceNumber: sales.invoiceNumber,
            totalAmount: sales.totalAmount,
            completedAt: sales.completedAt,
            createdAt: sales.createdAt,
          })
          .from(sales)
          .where(
            and(
              eq(sales.organizationId, organizationId),
              eq(sales.outletId, outlet.id),
              eq(sales.status, "completed"),
              inArray(sales.customerId, customerIds),
            ),
          )
          .orderBy(desc(sales.completedAt), desc(sales.createdAt))
      : [];

  const customerMetrics = new Map<
    string,
    {
      totalTransactions: number;
      totalAmount: number;
      lastTransaction: PosCustomerListData["customers"][number]["lastTransaction"];
    }
  >();

  for (const sale of saleRows) {
    if (!sale.customerId) {
      continue;
    }

    const current = customerMetrics.get(sale.customerId) ?? {
      totalTransactions: 0,
      totalAmount: 0,
      lastTransaction: null,
    };

    current.totalTransactions += 1;
    current.totalAmount += parseTransactionAmount(sale.totalAmount);

    const currentLastDate =
      current.lastTransaction?.completedAt?.getTime() ?? 0;
    const saleDate = (sale.completedAt ?? sale.createdAt).getTime();

    if (!current.lastTransaction || saleDate >= currentLastDate) {
      current.lastTransaction = {
        id: sale.id,
        invoiceNumber: sale.invoiceNumber,
        completedAt: sale.completedAt,
        totalAmount: sale.totalAmount,
      };
    }

    customerMetrics.set(sale.customerId, current);
  }

  const customerList = customerRows.map(
    (customer): PosCustomerListData["customers"][number] => {
      const metrics = customerMetrics.get(customer.id) ?? {
        totalTransactions: 0,
        totalAmount: 0,
        lastTransaction: null,
      };

      return {
        id: customer.id,
        customerCode: customer.customerCode,
        fullName: customer.fullName,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        notes: customer.notes,
        isActive: customer.isActive,
        createdAt: customer.createdAt,
        totalTransactions: metrics.totalTransactions,
        totalAmount: metrics.totalAmount,
        lastTransaction: metrics.lastTransaction,
      };
    },
  );

  return {
    outlet: outletWithHardwareStatus,
    query: normalizedQuery,
    customers: customerList,
    summary: {
      totalCustomers: customerList.length,
      customersWithTransactions: customerList.filter(
        (customer) => customer.totalTransactions > 0,
      ).length,
      totalTransactionAmount: customerList.reduce(
        (total, customer) => total + customer.totalAmount,
        0,
      ),
    },
  } satisfies PosCustomerListData;
}

export async function getPosShiftOverviewData({
  organizationId,
  outletId,
}: {
  organizationId: string;
  outletId?: string | null;
}): Promise<PosShiftOverviewData> {
  if (!outletId) {
    return createEmptyPosShiftOverview();
  }

  const outletRows = await db
    .select({
      id: outlets.id,
      code: outlets.code,
      name: outlets.name,
    })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, outletId),
        eq(outlets.organizationId, organizationId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1);

  const outlet = outletRows[0] ?? null;

  if (!outlet) {
    return createEmptyPosShiftOverview();
  }

  const [registerRows, hardwareAgentRows] = await Promise.all([
    db
      .select({
        id: registers.id,
        code: registers.code,
        name: registers.name,
        isHardwareHub: registers.isHardwareHub,
      })
      .from(registers)
      .where(getDefaultPosRegisterCondition(outlet.id))
      .orderBy(asc(registers.name))
      .limit(1),

    db
      .select({
        status: hardwareAgents.status,
        isActive: hardwareAgents.isActive,
        lastSeenAt: hardwareAgents.lastSeenAt,
      })
      .from(hardwareAgents)
      .where(
        and(
          eq(hardwareAgents.organizationId, organizationId),
          eq(hardwareAgents.outletId, outlet.id),
          eq(hardwareAgents.isActive, true),
        ),
      )
      .orderBy(desc(hardwareAgents.lastSeenAt), desc(hardwareAgents.updatedAt))
      .limit(1),
  ]);

  const register = registerRows[0] ?? null;
  const outletWithHardwareStatus = {
    ...outlet,
    hardwareStatus: getOutletHardwareBadgeStatus(
      hardwareAgentRows[0] ?? null,
      new Date(),
    ),
  };

  if (!register) {
    return {
      outlet: outletWithHardwareStatus,
      register: null,
      activeShift: null,
      recentTransactions: [],
    };
  }

  const activeShiftRows = await db
    .select({
      id: shifts.id,
      status: shifts.status,
      openedAt: shifts.openedAt,
      openedByName: users.fullName,
      openingCash: shifts.openingCash,
      expectedCash: shifts.expectedCash,
    })
    .from(shifts)
    .leftJoin(users, eq(shifts.openedBy, users.id))
    .where(
      and(
        eq(shifts.outletId, outlet.id),
        eq(shifts.registerId, register.id),
        eq(shifts.status, "open"),
      ),
    )
    .orderBy(desc(shifts.openedAt))
    .limit(1);

  const activeShift = activeShiftRows[0] ?? null;

  if (!activeShift) {
    return {
      outlet: outletWithHardwareStatus,
      register,
      activeShift: null,
      recentTransactions: [],
    };
  }

  const [saleRows, movementRows] = await Promise.all([
    db
      .select({
        id: sales.id,
        invoiceNumber: sales.invoiceNumber,
        totalAmount: sales.totalAmount,
        discountAmount: sales.discountAmount,
        completedAt: sales.completedAt,
        customerName: customers.fullName,
      })
      .from(sales)
      .leftJoin(customers, eq(sales.customerId, customers.id))
      .where(
        and(
          eq(sales.organizationId, organizationId),
          eq(sales.outletId, outlet.id),
          eq(sales.registerId, register.id),
          eq(sales.shiftId, activeShift.id),
          eq(sales.status, "completed"),
        ),
      )
      .orderBy(desc(sales.completedAt), desc(sales.createdAt))
      .limit(50),

    db
      .select({
        type: cashMovements.type,
        amount: cashMovements.amount,
      })
      .from(cashMovements)
      .where(eq(cashMovements.shiftId, activeShift.id)),
  ]);

  const saleIds = saleRows.map((sale) => sale.id);

  const [paymentRows, itemRows] =
    saleIds.length > 0
      ? await Promise.all([
          db
            .select({
              saleId: payments.saleId,
              method: payments.method,
              amount: payments.amount,
              status: payments.status,
            })
            .from(payments)
            .where(inArray(payments.saleId, saleIds))
            .orderBy(asc(payments.createdAt)),

          db
            .select({
              saleId: saleItems.saleId,
            })
            .from(saleItems)
            .where(inArray(saleItems.saleId, saleIds)),
        ])
      : [[], []];

  const cashSummary = summarizeShiftCashMovements(
    movementRows,
    activeShift.openingCash,
  );
  const paymentsBySaleId = new Map<string, typeof paymentRows>();
  const itemCountBySaleId = new Map<string, number>();

  for (const payment of paymentRows) {
    const currentPayments = paymentsBySaleId.get(payment.saleId) ?? [];
    currentPayments.push(payment);
    paymentsBySaleId.set(payment.saleId, currentPayments);
  }

  for (const item of itemRows) {
    itemCountBySaleId.set(
      item.saleId,
      (itemCountBySaleId.get(item.saleId) ?? 0) + 1,
    );
  }

  const paidPayments = paymentRows.filter(
    (payment) => payment.status === "paid",
  );
  const cashPaymentAmount = paidPayments.reduce(
    (total, payment) =>
      total +
      (payment.method === "cash" ? parseTransactionAmount(payment.amount) : 0),
    0,
  );
  const nonCashPaymentAmount = paidPayments.reduce(
    (total, payment) =>
      total +
      (payment.method !== "cash" ? parseTransactionAmount(payment.amount) : 0),
    0,
  );
  const paidAmount = paidPayments.reduce(
    (total, payment) => total + parseTransactionAmount(payment.amount),
    0,
  );
  const totalAmount = saleRows.reduce(
    (total, sale) => total + parseTransactionAmount(sale.totalAmount),
    0,
  );
  const discountAmount = saleRows.reduce(
    (total, sale) => total + parseTransactionAmount(sale.discountAmount),
    0,
  );
  const paymentMethodMap = new Map<
    string,
    {
      method: string;
      amount: number;
      paymentCount: number;
      saleIds: Set<string>;
    }
  >();

  for (const payment of paidPayments) {
    const current = paymentMethodMap.get(payment.method) ?? {
      method: payment.method,
      amount: 0,
      paymentCount: 0,
      saleIds: new Set<string>(),
    };

    current.amount += parseTransactionAmount(payment.amount);
    current.paymentCount += 1;
    current.saleIds.add(payment.saleId);
    paymentMethodMap.set(payment.method, current);
  }

  const salePaymentTotals = new Map<string, number>();

  for (const payment of paidPayments) {
    salePaymentTotals.set(
      payment.saleId,
      (salePaymentTotals.get(payment.saleId) ?? 0) +
        parseTransactionAmount(payment.amount),
    );
  }

  const paymentStatusMap = new Map<
    "paid" | "partial" | "pending",
    {
      status: "paid" | "partial" | "pending";
      transactionCount: number;
      totalAmount: number;
      paidAmount: number;
    }
  >([
    [
      "paid",
      { status: "paid", transactionCount: 0, totalAmount: 0, paidAmount: 0 },
    ],
    [
      "partial",
      { status: "partial", transactionCount: 0, totalAmount: 0, paidAmount: 0 },
    ],
    [
      "pending",
      { status: "pending", transactionCount: 0, totalAmount: 0, paidAmount: 0 },
    ],
  ]);

  for (const sale of saleRows) {
    const saleTotalAmount = parseTransactionAmount(sale.totalAmount);
    const salePaidAmount = salePaymentTotals.get(sale.id) ?? 0;
    const salePaymentStatus = getPaymentStatusFromAmounts(
      saleTotalAmount,
      salePaidAmount,
    );
    const currentStatus = paymentStatusMap.get(salePaymentStatus);

    if (currentStatus) {
      currentStatus.transactionCount += 1;
      currentStatus.totalAmount += saleTotalAmount;
      currentStatus.paidAmount += salePaidAmount;
    }
  }

  return {
    outlet: outletWithHardwareStatus,
    register,
    activeShift: {
      id: activeShift.id,
      status: activeShift.status,
      openedAt: activeShift.openedAt,
      openedByName: activeShift.openedByName,
      openingCash: activeShift.openingCash,
      expectedCash: String(cashSummary.expectedCash),
      cashSummary,
      transactionSummary: {
        totalTransactions: saleRows.length,
        totalAmount,
        paidAmount,
        cashPaymentAmount,
        nonCashPaymentAmount,
        totalItems: itemRows.length,
        discountAmount,
        averageTransactionAmount:
          saleRows.length > 0 ? totalAmount / saleRows.length : 0,
      },
      paymentMethodSummary: Array.from(paymentMethodMap.values())
        .map((item) => ({
          method: item.method,
          amount: item.amount,
          paymentCount: item.paymentCount,
          transactionCount: item.saleIds.size,
        }))
        .sort((left, right) => right.amount - left.amount),
      paymentStatusSummary: Array.from(paymentStatusMap.values()),
    },
    recentTransactions: saleRows.slice(0, 8).map((sale) => {
      const transactionPayments = paymentsBySaleId.get(sale.id) ?? [];
      const paidTransactionPayments = transactionPayments.filter(
        (payment) => payment.status === "paid",
      );
      const paymentMethods = Array.from(
        new Set(paidTransactionPayments.map((payment) => payment.method)),
      );

      return {
        id: sale.id,
        invoiceNumber: sale.invoiceNumber,
        completedAt: sale.completedAt,
        customerName: sale.customerName,
        totalAmount: sale.totalAmount,
        paidAmount: paidTransactionPayments.reduce(
          (total, payment) => total + parseTransactionAmount(payment.amount),
          0,
        ),
        discountAmount: sale.discountAmount,
        paymentStatus: getPaymentStatusFromAmounts(
          parseTransactionAmount(sale.totalAmount),
          salePaymentTotals.get(sale.id) ?? 0,
        ),
        totalItems: itemCountBySaleId.get(sale.id) ?? 0,
        paymentMethods,
      };
    }),
  } satisfies PosShiftOverviewData;
}

export async function getPosTransactionListData({
  organizationId,
  outletId,
  query,
  range,
  shiftId,
  timeZone,
}: {
  organizationId: string;
  outletId?: string | null;
  query?: string | null;
  range?: string | null;
  shiftId?: string | null;
  timeZone: string;
}): Promise<PosTransactionListData> {
  const normalizedRange = normalizeTransactionRange(range);
  const normalizedQuery = query?.trim() ?? "";
  const normalizedShiftId = shiftId?.trim() || null;

  if (!outletId) {
    return {
      outlet: null,
      query: normalizedQuery,
      range: normalizedRange,
      shiftId: normalizedShiftId,
      transactions: [],
      summary: {
        totalTransactions: 0,
        totalAmount: 0,
        paidAmount: 0,
        totalItems: 0,
      },
      analytics: createEmptyPosTransactionAnalytics(normalizedRange),
    };
  }

  const outletRows = await db
    .select({
      id: outlets.id,
      code: outlets.code,
      name: outlets.name,
    })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, outletId),
        eq(outlets.organizationId, organizationId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1);

  const outlet = outletRows[0] ?? null;

  if (!outlet) {
    return {
      outlet: null,
      query: normalizedQuery,
      range: normalizedRange,
      shiftId: normalizedShiftId,
      transactions: [],
      summary: {
        totalTransactions: 0,
        totalAmount: 0,
        paidAmount: 0,
        totalItems: 0,
      },
      analytics: createEmptyPosTransactionAnalytics(normalizedRange),
    };
  }

  const [hardwareAgent] = await db
    .select({
      status: hardwareAgents.status,
      isActive: hardwareAgents.isActive,
      lastSeenAt: hardwareAgents.lastSeenAt,
    })
    .from(hardwareAgents)
    .where(
      and(
        eq(hardwareAgents.organizationId, organizationId),
        eq(hardwareAgents.outletId, outlet.id),
        eq(hardwareAgents.isActive, true),
      ),
    )
    .orderBy(desc(hardwareAgents.lastSeenAt), desc(hardwareAgents.updatedAt))
    .limit(1);

  const outletWithHardwareStatus = {
    ...outlet,
    hardwareStatus: getOutletHardwareBadgeStatus(
      hardwareAgent ?? null,
      new Date(),
    ),
  };
  const analyticsPromise = getPosTransactionAnalyticsData({
    organizationId,
    outletId: outlet.id,
    range: normalizedRange,
    shiftId: normalizedShiftId,
    timeZone,
  });

  const filters: SQL[] = [
    eq(sales.organizationId, organizationId),
    eq(sales.outletId, outlet.id),
    eq(sales.status, "completed"),
  ];

  const rangeStart = getTransactionRangeStart(normalizedRange, timeZone);
  const rangeEnd = getTransactionRangeEnd(normalizedRange, timeZone);

  if (rangeStart) {
    filters.push(gte(sales.completedAt, rangeStart));
  }

  if (rangeEnd) {
    filters.push(lt(sales.completedAt, rangeEnd));
  }

  if (normalizedShiftId) {
    filters.push(eq(sales.shiftId, normalizedShiftId));
  }

  if (normalizedQuery) {
    const searchPattern = `%${normalizedQuery}%`;
    const itemSaleRows = await db
      .selectDistinct({
        saleId: saleItems.saleId,
      })
      .from(saleItems)
      .innerJoin(sales, eq(saleItems.saleId, sales.id))
      .innerJoin(productItems, eq(saleItems.productItemId, productItems.id))
      .innerJoin(
        productMasters,
        eq(productItems.productMasterId, productMasters.id),
      )
      .where(
        and(
          eq(sales.organizationId, organizationId),
          eq(sales.outletId, outlet.id),
          or(
            sql`${saleItems.snapshot}->>'sku' ilike ${searchPattern}`,
            sql`${saleItems.snapshot}->>'barcode' ilike ${searchPattern}`,
            sql`${saleItems.snapshot}->>'serialNumber' ilike ${searchPattern}`,
            sql`${saleItems.snapshot}->>'itemDisplayName' ilike ${searchPattern}`,
            sql`${saleItems.snapshot}->>'productName' ilike ${searchPattern}`,
            sql`${saleItems.snapshot}->>'productCode' ilike ${searchPattern}`,
            sql`${saleItems.snapshot}->>'categoryName' ilike ${searchPattern}`,
            ilike(productItems.sku, searchPattern),
            ilike(productItems.barcode, searchPattern),
            ilike(productItems.serialNumber, searchPattern),
            ilike(productItems.displayName, searchPattern),
            ilike(productMasters.code, searchPattern),
            ilike(productMasters.name, searchPattern),
          ),
        ),
      )
      .limit(POS_TRANSACTION_LIST_LIMIT);

    const matchingSaleIds = itemSaleRows.map((row) => row.saleId);
    const searchFilters: SQL[] = [
      ilike(sales.invoiceNumber, searchPattern),
      ilike(customers.customerCode, searchPattern),
      ilike(customers.fullName, searchPattern),
      ilike(customers.phone, searchPattern),
      ilike(customers.email, searchPattern),
    ];

    if (matchingSaleIds.length > 0) {
      searchFilters.push(inArray(sales.id, matchingSaleIds));
    }

    const searchCondition = or(...searchFilters);

    if (searchCondition) {
      filters.push(searchCondition);
    }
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
      customerCode: customers.customerCode,
      customerName: customers.fullName,
      customerPhone: customers.phone,
      customerEmail: customers.email,
      cashierName: users.fullName,
      registerName: registers.name,
      shiftId: sales.shiftId,
    })
    .from(sales)
    .leftJoin(customers, eq(sales.customerId, customers.id))
    .innerJoin(users, eq(sales.cashierId, users.id))
    .innerJoin(registers, eq(sales.registerId, registers.id))
    .where(and(...filters))
    .orderBy(desc(sales.completedAt), desc(sales.createdAt))
    .limit(POS_TRANSACTION_LIST_LIMIT);

  const saleIds = saleRows.map((sale) => sale.id);

  const [paymentRows, itemRows, customerDepositUsedRows] =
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
              productName: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'itemDisplayName', ''), nullif(${saleItems.snapshot}->>'productName', ''), ${productItems.displayName}, ${productMasters.name})`,
              categoryName: sql<string>`coalesce(nullif(${saleItems.snapshot}->>'categoryName', ''), ${productCategories.name})`,
              imageKey: sql<string | null>`coalesce(nullif(${saleItems.snapshot}->>'imageKey', ''), nullif(${saleItems.snapshot}->>'productImageKey', ''), ${productItems.imageKey}, ${productMasters.imageKey})`,
              finalPriceAmount: saleItems.finalPriceAmount,
            })
            .from(saleItems)
            .innerJoin(
              productItems,
              eq(saleItems.productItemId, productItems.id),
            )
            .innerJoin(
              productMasters,
              eq(productItems.productMasterId, productMasters.id),
            )
            .innerJoin(
              productCategories,
              eq(productMasters.categoryId, productCategories.id),
            )
            .where(inArray(saleItems.saleId, saleIds))
            .orderBy(asc(saleItems.lineNumber)),

          db
            .select({
              saleId: customerDepositLedger.saleId,
              amount: customerDepositLedger.amount,
            })
            .from(customerDepositLedger)
            .where(
              and(
                inArray(customerDepositLedger.saleId, saleIds),
                eq(customerDepositLedger.entryType, "deposit_used"),
                eq(customerDepositLedger.direction, "debit"),
              ),
            )
            .orderBy(asc(customerDepositLedger.occurredAt)),
        ])
      : [[], [], []];

  const paymentsBySaleId = new Map<string, typeof paymentRows>();
  const itemsBySaleId = new Map<string, typeof itemRows>();
  const customerDepositUsedBySaleId = new Map<string, number>();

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

  for (const entry of customerDepositUsedRows) {
    if (!entry.saleId) {
      continue;
    }

    customerDepositUsedBySaleId.set(
      entry.saleId,
      (customerDepositUsedBySaleId.get(entry.saleId) ?? 0) +
        parseTransactionAmount(entry.amount),
    );
  }

  const transactions = saleRows.map(
    (sale): PosTransactionListData["transactions"][number] => {
      const transactionPayments = paymentsBySaleId.get(sale.id) ?? [];
      const transactionItems = itemsBySaleId.get(sale.id) ?? [];
      const totalAmount = parseTransactionAmount(sale.totalAmount);
      const externalPaidAmount = transactionPayments.reduce(
        (total, payment) =>
          payment.status === "paid"
            ? total + parseTransactionAmount(payment.amount)
            : total,
        0,
      );
      const customerDepositUsedAmount =
        customerDepositUsedBySaleId.get(sale.id) ?? 0;
      const paidAmount = externalPaidAmount + customerDepositUsedAmount;

      return {
        id: sale.id,
        invoiceNumber: sale.invoiceNumber,
        status: sale.status,
        subtotalAmount: sale.subtotalAmount,
        discountAmount: sale.discountAmount,
        additionalFeeAmount: sale.additionalFeeAmount,
        totalAmount: sale.totalAmount,
        paidAmount,
        customerDepositUsedAmount,
        paymentStatus: getPaymentStatusFromAmounts(totalAmount, paidAmount),
        completedAt: sale.completedAt,
        createdAt: sale.createdAt,
        customerCode: sale.customerCode,
        customerName: sale.customerName,
        customerPhone: sale.customerPhone,
        customerEmail: sale.customerEmail,
        cashierName: sale.cashierName,
        registerName: sale.registerName,
        shiftId: sale.shiftId,
        totalItems: transactionItems.length,
        items: transactionItems.map((item) => ({
          productItemId: item.productItemId,
          sku: item.sku,
          productName: item.productName,
          categoryName: item.categoryName,
          imageKey: item.imageKey,
          finalPriceAmount: item.finalPriceAmount,
        })),
        payments: transactionPayments.map((payment) => ({
          method: payment.method,
          provider: payment.provider,
          amount: payment.amount,
          status: payment.status,
          providerReference: payment.providerReference,
        })),
      };
    },
  );

  const analytics = await analyticsPromise;

  return {
    outlet: outletWithHardwareStatus,
    query: normalizedQuery,
    range: normalizedRange,
    shiftId: normalizedShiftId,
    transactions,
    summary: {
      totalTransactions: transactions.length,
      totalAmount: transactions.reduce(
        (total, transaction) =>
          total + parseTransactionAmount(transaction.totalAmount),
        0,
      ),
      paidAmount: transactions.reduce(
        (total, transaction) => total + transaction.paidAmount,
        0,
      ),
      totalItems: transactions.reduce(
        (total, transaction) => total + transaction.totalItems,
        0,
      ),
    },
    analytics,
  } satisfies PosTransactionListData;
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

function getPaymentMetadataString(metadata: PaymentMetadata, key: string) {
  if (!metadata) {
    return null;
  }

  const value = metadata[key];

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function getPosTransactionDetailData({
  organizationId,
  outletId,
  saleId,
}: {
  organizationId: string;
  outletId?: string | null;
  saleId?: string | null;
}): Promise<PosTransactionDetailData | null> {
  if (!outletId || !saleId) {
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
      createdAt: sales.createdAt,
      notes: sales.notes,
      outletName: outlets.name,
      cashierName: users.fullName,
      registerName: registers.name,
      shiftId: sales.shiftId,
      shiftOpenedAt: shifts.openedAt,
      shiftClosedAt: shifts.closedAt,
      shiftStatus: shifts.status,
      customerCode: customers.customerCode,
      customerName: customers.fullName,
      customerPhone: customers.phone,
      customerEmail: customers.email,
      customerAddress: customers.address,
    })
    .from(sales)
    .innerJoin(outlets, eq(sales.outletId, outlets.id))
    .innerJoin(users, eq(sales.cashierId, users.id))
    .innerJoin(registers, eq(sales.registerId, registers.id))
    .leftJoin(shifts, eq(sales.shiftId, shifts.id))
    .leftJoin(customers, eq(sales.customerId, customers.id))
    .where(
      and(
        eq(sales.id, saleId),
        eq(sales.organizationId, organizationId),
        eq(sales.outletId, outletId),
        eq(sales.status, "completed"),
      ),
    )
    .limit(1);

  const sale = saleRows[0] ?? null;

  if (!sale) {
    return null;
  }

  const [paymentRows, itemRows, hardwareJobRows, customerDepositUsedRows] = await Promise.all([
    db
      .select({
        id: payments.id,
        saleId: payments.saleId,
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
      .innerJoin(
        productMasters,
        eq(productItems.productMasterId, productMasters.id),
      )
      .innerJoin(
        productCategories,
        eq(productMasters.categoryId, productCategories.id),
      )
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
          eq(hardwareJobs.organizationId, organizationId),
          eq(hardwareJobs.outletId, outletId),
          eq(hardwareJobs.sourceType, "sale"),
          eq(hardwareJobs.sourceId, sale.id),
        ),
      )
      .orderBy(desc(hardwareJobs.createdAt))
      .limit(8),

    db
      .select({
        amount: customerDepositLedger.amount,
      })
      .from(customerDepositLedger)
      .where(
        and(
          eq(customerDepositLedger.saleId, sale.id),
          eq(customerDepositLedger.entryType, "deposit_used"),
          eq(customerDepositLedger.direction, "debit"),
        ),
      )
      .orderBy(asc(customerDepositLedger.occurredAt)),
  ]);

  const totalAmount = parseTransactionAmount(sale.totalAmount);
  const externalPaidAmount = paymentRows.reduce(
    (total, payment) =>
      payment.status === "paid"
        ? total + parseTransactionAmount(payment.amount)
        : total,
    0,
  );
  const customerDepositUsedAmount = customerDepositUsedRows.reduce(
    (total, entry) => total + parseTransactionAmount(entry.amount),
    0,
  );
  const paidAmount = externalPaidAmount + customerDepositUsedAmount;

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
    customerDepositUsedAmount,
    paymentStatus: getPaymentStatusFromAmounts(totalAmount, paidAmount),
    completedAt: sale.completedAt,
    createdAt: sale.createdAt,
    notes: sale.notes,
    outletName: sale.outletName,
    registerName: sale.registerName,
    shiftId: sale.shiftId,
    shiftOpenedAt: sale.shiftOpenedAt,
    shiftClosedAt: sale.shiftClosedAt,
    shiftStatus: sale.shiftStatus,
    cashierName: sale.cashierName,
    customer: sale.customerCode
      ? {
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
      sku: item.sku,
      barcode: item.barcode,
      serialNumber: item.serialNumber,
      productName: item.productName,
      categoryName: item.categoryName,
      imageKey: item.imageKey,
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
      receivedAmount: getPaymentMetadataNumber(
        payment.metadata,
        "receivedAmount",
      ),
      changeAmount: getPaymentMetadataNumber(payment.metadata, "changeAmount"),
      ...(payment.method === "trade_in" ? {
        tradeInCashPayoutAmount: getTradeInCashPayoutAmount(payment.amount, payment.metadata?.tradeInValueAmount),
      } : {}),
      note: getPaymentMetadataString(payment.metadata, "note"),
    })),
    hardwareJobs: hardwareJobRows.map((job) => ({
      id: job.id,
      jobType: job.jobType,
      deviceType: job.deviceType,
      status: job.status,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      completedAt: job.completedAt,
      failedAt: job.failedAt,
      cancelledAt: job.cancelledAt,
    })),
  } satisfies PosTransactionDetailData;
}
