import {
  ArrowLeft,
  ArrowRight,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Plus,
  UserRound,
  Users,
} from "lucide-react";
import Link from "next/link";

import { CustomerFilterPanel, CustomerPagination } from "@/components/customers/customer-list-controls";
import { parseCustomerFilters, type AdminCustomerListRow } from "@/features/customers/contracts";
import { getAdminCustomerListData } from "@/features/customers/queries";
import { requirePermission } from "@/lib/auth/session";
import { cn } from "@/lib/utils";

export const metadata = {
  title: "Pelanggan",
};

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function formatMoney(value: number | string | null) {
  const amount = typeof value === "string" ? Number(value) : (value ?? 0);

  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(Number.isFinite(amount) ? amount : 0);
}

function formatInteger(value: number) {
  return new Intl.NumberFormat("id-ID", {
    maximumFractionDigits: 0,
  }).format(value);
}

function formatDate(value: Date | null, timeZone: string) {
  if (!value) {
    return "Belum pernah";
  }

  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone,
  }).format(value);
}

function formatDateTime(value: Date | null, timeZone: string) {
  if (!value) {
    return "Belum pernah";
  }

  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(value);
}

function getCustomerInitials(name: string) {
  const words = name
    .split(/\s+/)
    .map((word) => word.trim())
    .filter(Boolean);

  if (words.length === 0) {
    return "?";
  }

  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

function buildWhatsAppHref(phone: string | null) {
  if (!phone) {
    return null;
  }

  let digits = phone.replace(/\D/g, "");

  if (!digits) {
    return null;
  }

  if (digits.startsWith("0")) {
    digits = `62${digits.slice(1)}`;
  }

  if (!digits.startsWith("62")) {
    digits = `62${digits}`;
  }

  return `https://wa.me/${digits}`;
}

function CustomerStatusBadge({ isActive }: { isActive: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold",
        isActive
          ? "bg-emerald-50 text-emerald-700"
          : "bg-neutral-100 text-neutral-600",
      )}
    >
      {isActive ? "Aktif" : "Nonaktif"}
    </span>
  );
}

function CustomerContactInfo({ customer }: { customer: AdminCustomerListRow }) {
  return (
    <div className="space-y-2 text-xs leading-5 text-[var(--muted)]">
      {customer.phone ? (
        <p className="flex min-w-0 items-center gap-2">
          <Phone className="size-3.5 shrink-0" />
          <span className="truncate">{customer.phone}</span>
        </p>
      ) : null}
      {customer.email ? (
        <p className="flex min-w-0 items-center gap-2">
          <Mail className="size-3.5 shrink-0" />
          <span className="truncate">{customer.email}</span>
        </p>
      ) : null}
      {customer.address ? (
        <p className="flex min-w-0 items-start gap-2">
          <MapPin className="mt-0.5 size-3.5 shrink-0" />
          <span className="line-clamp-2">{customer.address}</span>
        </p>
      ) : null}
      {!customer.phone && !customer.email && !customer.address ? (
        <p>Kontak belum dilengkapi.</p>
      ) : null}
    </div>
  );
}

function CustomerCompactRow({
  customer,
  timeZone,
}: {
  customer: AdminCustomerListRow;
  timeZone: string;
}) {
  const whatsappHref = buildWhatsAppHref(customer.phone);

  return (
    <article
      data-customer-layout="compact-row-card"
      className="min-w-0 overflow-hidden rounded-2xl border border-[var(--border)] bg-white p-4 transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/20 sm:p-5"
    >
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[var(--accent-soft)] text-sm font-semibold text-[var(--accent)]">
            {getCustomerInitials(customer.fullName)}
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/admin/pelanggan/${customer.id}`}
                className="truncate text-base font-semibold text-neutral-950 transition hover:text-[var(--accent)]"
              >
                {customer.fullName}
              </Link>
              <CustomerStatusBadge isActive={customer.isActive} />
            </div>

            <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
              {customer.customerCode ?? "Tanpa kode customer"} · Bergabung{" "}
              {formatDate(customer.createdAt, timeZone)}
            </p>

            {customer.notes ? (
              <p className="mt-2 line-clamp-2 max-w-3xl text-xs leading-5 text-[var(--muted)]">
                {customer.notes}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap gap-2">
          {whatsappHref ? (
            <a
              href={whatsappHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
            >
              <MessageCircle className="size-4" />
              WhatsApp
            </a>
          ) : null}

          <Link
            href={`/admin/pelanggan/${customer.id}`}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-neutral-950 px-4 text-xs font-semibold !text-white transition hover:bg-neutral-800 [&_svg]:!text-white"
          >
            Lihat detail
            <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div className="rounded-xl border border-[var(--border)] bg-neutral-50/60 p-3.5">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
            Kontak pelanggan
          </p>
          <CustomerContactInfo customer={customer} />
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="rounded-xl bg-neutral-50 p-3.5">
            <p className="text-[11px] font-medium uppercase text-[var(--muted)]">
              Total belanja
            </p>
            <p className="mt-1.5 break-words text-base font-semibold text-neutral-950">
              {formatMoney(customer.totalSpent)}
            </p>
          </div>
          <div className="rounded-xl bg-neutral-50 p-3.5">
            <p className="text-[11px] font-medium uppercase text-[var(--muted)]">
              Transaksi
            </p>
            <p className="mt-1.5 text-base font-semibold text-neutral-950">
              {formatInteger(customer.totalTransactions)}
            </p>
          </div>
          <div className="rounded-xl bg-neutral-50 p-3.5">
            <p className="text-[11px] font-medium uppercase text-[var(--muted)]">
              Item
            </p>
            <p className="mt-1.5 text-base font-semibold text-neutral-950">
              {formatInteger(customer.totalItems)}
            </p>
          </div>
        </div>
      </div>

      <div className="mt-3 rounded-xl border border-[var(--border)] px-3.5 py-3">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
              Transaksi terakhir
            </p>
            {customer.lastTransaction ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <Link
                  href={`/admin/penjualan/${customer.lastTransaction.id}`}
                  className="font-semibold text-neutral-950 transition hover:text-[var(--accent)]"
                >
                  {customer.lastTransaction.invoiceNumber}
                </Link>
                <span className="text-neutral-300">·</span>
                <span className="text-[var(--muted)]">
                  {formatDateTime(
                    customer.lastTransaction.completedAt ??
                      customer.lastTransaction.createdAt,
                    timeZone,
                  )}
                </span>
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-[var(--muted)]">
                Belum ada transaksi selesai.
              </p>
            )}
          </div>

          {customer.lastTransaction ? (
            <p className="text-xs text-[var(--muted)]">
              {customer.lastTransaction.outletName} ·{" "}
              {customer.lastTransaction.cashierName}
            </p>
          ) : null}
        </div>
      </div>
    </article>
  );
}

export default async function CustomerListPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requirePermission("admin.access");
  const filters = parseCustomerFilters(await searchParams, auth.outlets);
  const data = await getAdminCustomerListData(auth, filters);
  const organizationCustomerCount =
    data.summary.activeCustomers + data.summary.inactiveCustomers;
  const timeZone = auth.organization.timezone;

  return (
    <div className="space-y-6">
      <section className="overflow-hidden rounded-3xl border border-[var(--border)] bg-white">
        <div className="grid gap-6 p-6 lg:grid-cols-[1fr_22rem] lg:items-start lg:p-7">
          <div>
            <Link
              href="/admin"
              className="inline-flex items-center gap-2 bg-white px-3 py-2 text-sm font-semibold text-neutral-900 transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/40"
            >
              <ArrowLeft className="size-4" />
              Kembali ke Dashboard
            </Link>

            <h1 className="mt-4 text-2xl font-semibold text-neutral-950 sm:text-3xl">
              Daftar Customer
            </h1>

            <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--muted)]">
              Kelola profil pelanggan real dari POS, pantau histori belanja, dan
              siapkan follow-up WhatsApp untuk transaksi jewelry berikutnya.
            </p>
          </div>

          <div className="rounded-2xl border border-[var(--border)] bg-neutral-50 p-4">
            <p className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1 text-xs font-semibold text-neutral-700 ring-1 ring-[var(--border)]">
              <Users className="size-3.5 text-[var(--accent)]" />
              Pelanggan aktif
            </p>
            <p className="mt-2 text-2xl font-semibold text-neutral-950">
              {formatInteger(data.summary.activeCustomers)} customer
            </p>
            <p className="mt-1 text-sm leading-6 text-[var(--muted)]">
              {formatInteger(organizationCustomerCount)} total pelanggan ·{" "}
              {formatInteger(data.summary.customersWithTransactions)} sudah
              bertransaksi.
            </p>

            <Link
              href="/admin/pelanggan/baru"
              className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-neutral-950 px-4 text-sm font-semibold !text-white transition hover:bg-neutral-800 [&_svg]:!text-white"
            >
              <Plus className="size-4" />
              Tambah Customer
            </Link>
          </div>
        </div>
      </section>

      <CustomerFilterPanel
        path="/admin/pelanggan"
        filters={filters}
        outlets={data.outlets}
        total={data.total}
      />

      <section className="rounded-2xl border border-[var(--border)] bg-white p-3 sm:p-4">
        <div className="flex flex-col gap-2 px-1 pb-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="font-semibold text-neutral-950">Daftar pelanggan</h2>
            <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
              Profil, kontak, metrik belanja, dan aktivitas transaksi terakhir.
            </p>
          </div>
          <span className="inline-flex w-fit rounded-full border border-[var(--border)] bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700">
            {formatInteger(data.total)} pelanggan
          </span>
        </div>

        {data.rows.length > 0 ? (
          <div className="space-y-3">
            {data.rows.map((customer) => (
              <CustomerCompactRow
                key={customer.id}
                customer={customer}
                timeZone={timeZone}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-[var(--border)] bg-white px-5 py-10 text-center">
            <UserRound className="mx-auto size-10 text-neutral-300" />
            <h2 className="mt-3 font-semibold text-neutral-950">
              Pelanggan belum ditemukan
            </h2>
            <p className="mt-1 text-sm text-[var(--muted)]">
              Ubah filter pencarian atau tambahkan pelanggan baru.
            </p>
          </div>
        )}
      </section>

      <CustomerPagination
        path="/admin/pelanggan"
        filters={filters}
        page={data.page}
        pageCount={data.pageCount}
        total={data.total}
      />
    </div>
  );
}
