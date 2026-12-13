import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  Info,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Plus,
  ReceiptText,
  Store,
  UsersRound,
} from "lucide-react";

import { createPosCustomerAction } from "@/app/actions/pos";
import { CustomerFilterPanel, CustomerPagination } from "@/components/customers/customer-list-controls";
import { PosPageContainer, PosPageHeader } from "@/components/layout/pos-page";
import { buildCustomerListUrl, parseCustomerFilters } from "@/features/customers/contracts";
import type {
  PosCustomerListData,
  PosCustomerListItem,
} from "@/features/pos/contracts";
import { getPosCustomerListData } from "@/features/pos/queries";
import { requirePermission } from "@/lib/auth/session";
import { cn } from "@/lib/utils";

export const metadata = {
  title: "Pelanggan POS",
};

export const runtime = "nodejs";

type PageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

type PosCustomerFeedbackType = "success" | "error" | "info";

function getSearchParam(
  searchParams: Record<string, string | string[] | undefined>,
  key: string,
) {
  const value = searchParams[key];

  return Array.isArray(value) ? value[0] : value;
}

function normalizeFeedbackType(value?: string): PosCustomerFeedbackType {
  if (value === "success" || value === "error") {
    return value;
  }

  return "info";
}

function formatMoney(value: string | number | null) {
  const parsedValue = typeof value === "number" ? value : Number(value ?? 0);

  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(Number.isFinite(parsedValue) ? parsedValue : 0);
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
    return "Belum ada transaksi";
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

function formatCustomerCode(
  customer: Pick<PosCustomerListItem, "customerCode">,
) {
  return customer.customerCode?.trim() || "Tanpa kode";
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

function buildTransactionsHref(customer: PosCustomerListItem) {
  const params = new URLSearchParams({
    range: "all",
    q: customer.customerCode || customer.fullName,
  });

  return `/pos/transaksi?${params.toString()}`;
}

function OutletBadge({ data }: { data: PosCustomerListData }) {
  const isOnline = data.outlet?.hardwareStatus === "online";

  return (
    <div className="rounded-2xl border border-[var(--border)] bg-white px-4 py-3 text-sm">
      <div className="flex items-start gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <Store className="size-5" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold uppercase text-[var(--muted)]">
              Outlet
            </p>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                isOnline
                  ? "bg-emerald-50 text-emerald-700"
                  : "bg-neutral-100 text-neutral-600",
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  isOnline ? "bg-emerald-500" : "bg-neutral-400",
                )}
              />
              {isOnline ? "Online" : "Offline"}
            </span>
          </div>
          <p className="mt-1 truncate font-semibold text-neutral-950">
            {data.outlet?.name ?? "Outlet belum tersedia"}
          </p>
        </div>
      </div>
    </div>
  );
}

function CustomerContactInfo({ customer }: { customer: PosCustomerListItem }) {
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

function CustomerFeedbackNotice({
  type,
  message,
}: {
  type: PosCustomerFeedbackType;
  message: string;
}) {
  const icon =
    type === "success" ? (
      <CheckCircle2 className="size-4" />
    ) : type === "error" ? (
      <AlertCircle className="size-4" />
    ) : (
      <Info className="size-4" />
    );

  return (
    <section
      className={cn(
        "mt-5 flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm leading-6",
        type === "success"
          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
          : type === "error"
            ? "border-red-200 bg-red-50 text-red-800"
            : "border-amber-200 bg-amber-50 text-amber-800",
      )}
    >
      <div className="mt-0.5 shrink-0">{icon}</div>
      <p>{message}</p>
    </section>
  );
}

function QuickCreateCustomerForm({ returnTo }: { returnTo: string }) {
  return (
    <section className="mt-5 rounded-2xl border border-[var(--border)] bg-white p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-neutral-950">
            Tambah Customer
          </p>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-[var(--muted)]">
            Buat data pelanggan dari POS. Kode customer akan dibuat otomatis dan
            customer langsung muncul di daftar pelanggan.
          </p>
        </div>
      </div>

      <form action={createPosCustomerAction} className="mt-4 grid gap-3">
        <input type="hidden" name="returnTo" value={returnTo} />
        <div className="grid gap-3 lg:grid-cols-3">
          <label className="grid gap-1.5 text-sm lg:col-span-1">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">
              Nama Customer
            </span>
            <input
              name="fullName"
              required
              maxLength={180}
              placeholder="Contoh: Siti Aminah"
              className="h-11 rounded-xl border border-[var(--border)] bg-white px-3 text-sm text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-[var(--accent)]"
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">
              Nomor HP
            </span>
            <input
              name="phone"
              maxLength={32}
              inputMode="tel"
              placeholder="08xxxxxxxxxx"
              className="h-11 rounded-xl border border-[var(--border)] bg-white px-3 text-sm text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-[var(--accent)]"
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">
              Email
            </span>
            <input
              name="email"
              type="email"
              maxLength={254}
              placeholder="customer@email.com"
              className="h-11 rounded-xl border border-[var(--border)] bg-white px-3 text-sm text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-[var(--accent)]"
            />
          </label>
        </div>

        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <label className="grid gap-1.5 text-sm">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">
              Alamat
            </span>
            <textarea
              name="address"
              rows={3}
              maxLength={1000}
              placeholder="Alamat customer jika tersedia"
              className="rounded-xl border border-[var(--border)] bg-white px-3 py-2 text-sm text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-[var(--accent)]"
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="text-xs font-semibold uppercase text-[var(--muted)]">
              Catatan
            </span>
            <textarea
              name="notes"
              rows={3}
              maxLength={500}
              placeholder="Catatan opsional untuk kasir"
              className="rounded-xl border border-[var(--border)] bg-white px-3 py-2 text-sm text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-[var(--accent)]"
            />
          </label>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-5 text-[var(--muted)]">
            Minimal isi nama customer. Nomor HP atau email membantu menghindari
            data customer dobel.
          </p>
          <button
            type="submit"
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-black px-4 text-sm font-semibold text-white transition hover:bg-black/80"
          >
            <Plus className="size-4" />
            Simpan Customer
          </button>
        </div>
      </form>
    </section>
  );
}

function CustomerCompactRow({
  customer,
  timeZone,
  activeOutletId,
}: {
  customer: PosCustomerListItem;
  timeZone: string;
  activeOutletId: string | undefined;
}) {
  const transactionsHref =
    customer.totalTransactions > 0
      ? buildTransactionsHref(customer)
      : "/pos/transaksi";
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
              <p className="truncate text-base font-semibold text-neutral-950">
                {customer.fullName}
              </p>
              <span
                className={cn(
                  "inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold",
                  customer.isActive
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-neutral-100 text-neutral-600",
                )}
              >
                {customer.isActive ? "Aktif" : "Nonaktif"}
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--muted)]">
              {formatCustomerCode(customer)} · Bergabung{" "}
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
              aria-label={`Chat WhatsApp ${customer.fullName}`}
            >
              <MessageCircle className="size-4" />
              WhatsApp
            </a>
          ) : null}

          <Link
            href={transactionsHref}
            aria-label="Transaksi di outlet aktif"
            title="Transaksi di outlet aktif"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-neutral-950 px-4 text-xs font-semibold !text-white transition hover:bg-neutral-800 [&_svg]:!text-white"
          >
            <ReceiptText className="size-3.5" />
            Transaksi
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

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="rounded-xl bg-neutral-50 p-3.5">
            <p className="text-[11px] font-medium uppercase text-[var(--muted)]">
              Total belanja
            </p>
            <p className="mt-1.5 break-words text-base font-semibold text-neutral-950">
              {formatMoney(customer.totalAmount)}
            </p>
          </div>
          <div className="rounded-xl bg-neutral-50 p-3.5">
            <p className="text-[11px] font-medium uppercase text-[var(--muted)]">
              Transaksi
            </p>
            <p className="mt-1.5 text-base font-semibold text-neutral-950">
              {customer.totalTransactions}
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
                {customer.lastTransaction.outletId === activeOutletId ? (
                  <Link
                    href={transactionsHref}
                    className="font-semibold text-neutral-950 transition hover:text-[var(--accent)]"
                  >
                    {customer.lastTransaction.invoiceNumber}
                  </Link>
                ) : (
                  <span className="font-semibold text-neutral-950">
                    {customer.lastTransaction.invoiceNumber}
                  </span>
                )}
                <span className="text-neutral-300">·</span>
                <span className="text-[var(--muted)]">
                  {formatDateTime(
                    customer.lastTransaction.completedAt,
                    timeZone,
                  )}
                </span>
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-[var(--muted)]">
                Belum ada transaksi selesai untuk pilihan outlet ini.
              </p>
            )}
          </div>

          {customer.lastTransaction ? (
            <p className="shrink-0 text-xs font-semibold text-neutral-800">
              {formatMoney(customer.lastTransaction.totalAmount)}
            </p>
          ) : null}
        </div>
      </div>
    </article>
  );
}

export default async function PosCustomersPage({ searchParams }: PageProps) {
  const auth = await requirePermission("pos.access");
  const resolvedSearchParams = (await searchParams) ?? {};
  const filters = parseCustomerFilters(resolvedSearchParams, auth.outlets);
  const feedbackMessage =
    getSearchParam(resolvedSearchParams, "feedbackMessage")?.trim() ?? "";
  const feedbackType = normalizeFeedbackType(
    getSearchParam(resolvedSearchParams, "feedbackType"),
  );
  const data = await getPosCustomerListData(auth, filters);
  const currentHref = buildCustomerListUrl("/pos/pelanggan", filters, data.page);
  const timeZone = auth.organization.timezone;

  return (
    <PosPageContainer>
      <PosPageHeader
        eyebrow="Data POS"
        title="Daftar Customer"
        description="Cari dan kelola pelanggan untuk kebutuhan transaksi, kontak, histori pembelian."
        icon={<UsersRound className="size-5 sm:size-6" />}
        actions={<OutletBadge data={data} />}
      />

      <QuickCreateCustomerForm returnTo={currentHref} />

      <CustomerFilterPanel
        path="/pos/pelanggan"
        filters={filters}
        outlets={auth.outlets}
        total={data.total}
        className="mt-5"
      />

      {feedbackMessage ? (
        <CustomerFeedbackNotice type={feedbackType} message={feedbackMessage} />
      ) : null}

      {data.customers.length === 0 ? (
        <section className="mt-5 grid min-h-72 place-items-center rounded-2xl border border-dashed border-[var(--border)] bg-white p-8 text-center">
          <div>
            <div className="mx-auto grid size-16 place-items-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <UsersRound className="size-7" />
            </div>
            <h2 className="mt-4 font-semibold text-neutral-950">
              Customer belum ditemukan
            </h2>
            <p className="mt-2 max-w-md text-sm leading-6 text-[var(--muted)]">
              Coba ubah filter pencarian atau tambahkan pelanggan baru.
            </p>
          </div>
        </section>
      ) : (
        <section className="mt-5 rounded-2xl border border-[var(--border)] bg-white p-3 sm:p-4">
          <div className="flex flex-col gap-2 px-1 pb-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="font-semibold text-neutral-950">
                Daftar pelanggan
              </h2>
              <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
                Kontak, metrik belanja, dan transaksi terakhir.
              </p>
            </div>
            <span className="inline-flex w-fit rounded-full border border-[var(--border)] bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700">
              {data.total.toLocaleString("id-ID")} pelanggan
            </span>
          </div>

          <div className="space-y-3">
            {data.customers.map((customer) => (
              <CustomerCompactRow
                key={customer.id}
                customer={customer}
                timeZone={timeZone}
                activeOutletId={data.outlet?.id}
              />
            ))}
          </div>
        </section>
      )}

      <CustomerPagination
        path="/pos/pelanggan"
        filters={filters}
        page={data.page}
        pageCount={data.pageCount}
        total={data.total}
        className="mt-5"
      />
    </PosPageContainer>
  );
}
