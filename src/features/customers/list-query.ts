import { and, asc, count, desc, eq, ilike, or } from "drizzle-orm";

import { db } from "@/db";
import { customers } from "@/db/schema";
import { CUSTOMERS_PAGE_SIZE, type CustomerFilters } from "@/features/customers/contracts";
import type { AuthContext } from "@/lib/auth/session";

export function getAccessibleOutletIds(auth: AuthContext, outletId: string | null) {
  return auth.outlets
    .filter((outlet) => !outletId || outlet.id === outletId)
    .map((outlet) => outlet.id);
}

export async function getCustomerListPage(
  organizationId: string,
  { search, status, page: requestedPage }: CustomerFilters,
) {
  const pattern = `%${search}%`;
  const where = and(
    eq(customers.organizationId, organizationId),
    status === "all" ? undefined : eq(customers.isActive, status === "active"),
    search
      ? or(
          ilike(customers.customerCode, pattern),
          ilike(customers.fullName, pattern),
          ilike(customers.phone, pattern),
          ilike(customers.email, pattern),
          ilike(customers.address, pattern),
        )
      : undefined,
  );

  return db.transaction(async (tx) => {
    const [countRow] = await tx
      .select({ total: count() })
      .from(customers)
      .where(where);
    const total = countRow?.total ?? 0;
    const pageCount = Math.max(1, Math.ceil(total / CUSTOMERS_PAGE_SIZE));
    const page = Math.min(requestedPage, pageCount);

    const rows = await tx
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
        updatedAt: customers.updatedAt,
      })
      .from(customers)
      .where(where)
      .orderBy(desc(customers.updatedAt), asc(customers.fullName), asc(customers.id))
      .limit(CUSTOMERS_PAGE_SIZE)
      .offset((page - 1) * CUSTOMERS_PAGE_SIZE);

    return { rows, total, page, pageCount };
  }, { accessMode: "read only", isolationLevel: "repeatable read" });
}
