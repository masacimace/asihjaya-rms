import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
  Store,
} from "lucide-react";
import Link from "next/link";

import {
  buildCustomerListUrl,
  customerStatusLabels,
  type CustomerFilters,
  type CustomerListPath,
} from "@/features/customers/contracts";
import { cn } from "@/lib/utils";

function formatInteger(value: number) {
  return new Intl.NumberFormat("id-ID", {
    maximumFractionDigits: 0,
  }).format(value);
}

function getPaginationTokens(currentPage: number, totalPages: number) {
  const pages = Array.from(
    new Set([
      1,
      totalPages,
      currentPage - 2,
      currentPage - 1,
      currentPage,
      currentPage + 1,
      currentPage + 2,
    ]),
  )
    .filter((page) => page >= 1 && page <= totalPages)
    .sort((a, b) => a - b);

  const tokens: Array<number | "ellipsis"> = [];

  pages.forEach((page, index) => {
    const previous = pages[index - 1];

    if (previous && page - previous > 1) {
      tokens.push("ellipsis");
    }

    tokens.push(page);
  });

  return tokens;
}

export function CustomerFilterPanel({
  path,
  filters,
  outlets,
  total,
  className,
}: {
  path: CustomerListPath;
  filters: CustomerFilters;
  outlets: ReadonlyArray<{ id: string; name: string }>;
  total: number;
  className?: string;
}) {
  const selectedOutlet = outlets.find(
    (outlet) => outlet.id === filters.outletId,
  );
  const activeFilterCount = [
    filters.search,
    filters.status !== "active",
    filters.outletId,
  ].filter(Boolean).length;
  const isFiltered = activeFilterCount > 0;

  return (
    <details
      className={cn(
        "group overflow-hidden rounded-2xl border border-[var(--border)] bg-white",
        className,
      )}
    >
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-4 transition hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] sm:px-5 [&::-webkit-details-marker]:hidden">
        <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-[var(--border)] bg-neutral-50 text-neutral-600">
          <Search className="size-4" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold text-neutral-950">
              Filter pelanggan
            </p>
            {isFiltered ? (
              <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700">
                {activeFilterCount} filter aktif
              </span>
            ) : null}
            <span className="inline-flex rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-700">
              {customerStatusLabels[filters.status]}
            </span>
          </div>
          <p className="mt-1 line-clamp-2 text-xs leading-5 text-[var(--muted)]">
            {formatInteger(total)} pelanggan sesuai filter · Transaksi di{" "}
            {selectedOutlet?.name ?? "semua outlet akses"}.
          </p>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <span className="hidden text-xs font-semibold text-neutral-500 sm:inline group-open:hidden">
            Buka filter
          </span>
          <span className="hidden text-xs font-semibold text-neutral-500 sm:group-open:inline">
            Tutup filter
          </span>
          <ChevronDown className="size-4 text-neutral-500 transition-transform duration-200 group-open:rotate-180" />
        </div>
      </summary>

      <div className="border-t border-[var(--border)] p-4 sm:p-5">
        <form className="grid gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_220px_260px_auto]">
          <label className="flex h-11 min-w-0 items-center gap-3 rounded-xl border border-[var(--border)] px-3 transition focus-within:border-[var(--accent)] focus-within:ring-4 focus-within:ring-[var(--accent-soft)] md:col-span-2 xl:col-span-1">
            <Search className="size-4 shrink-0 text-neutral-400" />
            <input
              name="q"
              aria-label="Cari pelanggan"
              type="search"
              defaultValue={filters.search}
              placeholder="Cari nama, kode, WhatsApp, email, atau alamat..."
              className="min-w-0 flex-1 bg-transparent text-sm text-neutral-950 outline-none placeholder:text-neutral-400"
            />
          </label>

          <select
            name="status"
            aria-label="Status pelanggan"
            defaultValue={filters.status}
            className="h-11 min-w-0 rounded-xl border border-[var(--border)] bg-white px-3 text-sm text-neutral-950 outline-none transition focus:border-[var(--accent)] focus:ring-4 focus:ring-[var(--accent-soft)]"
          >
            {Object.entries(customerStatusLabels).map(([status, label]) => (
              <option key={status} value={status}>
                {label}
              </option>
            ))}
          </select>

          <label className="flex h-11 min-w-0 items-center gap-2 rounded-xl border border-[var(--border)] px-3 transition focus-within:border-[var(--accent)] focus-within:ring-4 focus-within:ring-[var(--accent-soft)]">
            <Store className="size-4 shrink-0 text-neutral-400" />
            <select
              name="outletId"
              aria-label="Outlet transaksi"
              defaultValue={filters.outletId ?? ""}
              className="min-w-0 flex-1 bg-transparent text-sm text-neutral-950 outline-none"
            >
              <option value="">Semua outlet akses</option>
              {outlets.map((outlet) => (
                <option key={outlet.id} value={outlet.id}>
                  {outlet.name}
                </option>
              ))}
            </select>
          </label>

          <div className="flex gap-2 md:col-span-2 xl:col-span-1">
            <button
              type="submit"
              className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-neutral-950 px-4 text-sm font-semibold !text-white transition hover:bg-neutral-800 [&_svg]:!text-white"
            >
              <Search className="size-4" />
              Terapkan
            </button>
            {isFiltered ? (
              <Link
                href={path}
                className="inline-flex h-11 items-center justify-center rounded-xl border border-[var(--border)] bg-white px-4 text-sm font-semibold text-neutral-700 transition hover:bg-neutral-50"
              >
                Reset
              </Link>
            ) : null}
          </div>
        </form>
      </div>
    </details>
  );
}

export function CustomerPagination({
  path,
  filters,
  page,
  pageCount,
  total,
  className,
}: {
  path: CustomerListPath;
  filters: CustomerFilters;
  page: number;
  pageCount: number;
  total: number;
  className?: string;
}) {
  if (pageCount <= 1) return null;

  const paginationTokens = getPaginationTokens(page, pageCount);

  return (
    <nav
      aria-label="Paginasi pelanggan"
      className={cn(
        "rounded-2xl border border-[var(--border)] bg-white px-4 py-4",
        className,
      )}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-[var(--muted)]">
          Halaman {page} dari {pageCount} · {formatInteger(total)} pelanggan
        </p>

        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <Link
            href={buildCustomerListUrl(path, filters, Math.max(1, page - 1))}
            aria-disabled={page <= 1}
            tabIndex={page <= 1 ? -1 : undefined}
            className={cn(
              "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] px-3 text-xs font-semibold transition",
              page <= 1
                ? "pointer-events-none bg-neutral-50 text-neutral-300"
                : "bg-white text-neutral-700 hover:bg-neutral-50",
            )}
          >
            <ChevronLeft className="size-4" />
            Sebelumnya
          </Link>

          <div className="hidden items-center gap-1 md:flex">
            {paginationTokens.map((token, index) =>
              token === "ellipsis" ? (
                <span
                  key={`ellipsis-${index}`}
                  className="grid size-9 place-items-center text-xs font-semibold text-neutral-400"
                >
                  …
                </span>
              ) : (
                <Link
                  key={token}
                  href={buildCustomerListUrl(path, filters, token)}
                  aria-current={token === page ? "page" : undefined}
                  className={cn(
                    "grid size-9 place-items-center rounded-lg text-xs font-semibold transition",
                    token === page
                      ? "bg-neutral-950 !text-white"
                      : "border border-[var(--border)] bg-white text-neutral-700 hover:bg-neutral-50",
                  )}
                >
                  {token}
                </Link>
              ),
            )}
          </div>

          <Link
            href={buildCustomerListUrl(
              path,
              filters,
              Math.min(pageCount, page + 1),
            )}
            aria-disabled={page >= pageCount}
            tabIndex={page >= pageCount ? -1 : undefined}
            className={cn(
              "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] px-3 text-xs font-semibold transition",
              page >= pageCount
                ? "pointer-events-none bg-neutral-50 text-neutral-300"
                : "bg-white text-neutral-700 hover:bg-neutral-50",
            )}
          >
            Berikutnya
            <ChevronRight className="size-4" />
          </Link>
        </div>
      </div>
    </nav>
  );
}
