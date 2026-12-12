"use client";

import {
  Check,
  Clock3,
  LoaderCircle,
  RotateCcw,
  StopCircle,
  WalletCards,
} from "lucide-react";
import { useActionState, useEffect, useId, useState } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { QuickCashButton } from "@/components/cash-movements/quick-cash-button";

import {
  openPosShiftAction,
  resolvePosShiftClosingAction,
} from "@/app/actions/pos";
import {
  initialPosShiftActionState,
  type PosOperationalContext,
  type PosShiftActionState,
} from "@/features/pos/contracts";
import {
  formatCurrency,
  formatRupiahInput,
} from "@/features/pos/payment-draft";
import { formatPosShiftOpenedAt } from "@/features/pos/shift-view-state";
import { cn } from "@/lib/utils";

function ActionMessage({ state }: { state: PosShiftActionState }) {
  if (state.status === "idle" || !state.message) {
    return null;
  }

  return (
    <div
      role="alert"
      className={cn(
        "rounded-xl border px-4 py-3 text-sm",
        state.status === "success"
          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
          : "border-red-200 bg-red-50 text-red-700",
      )}
    >
      {state.message}
    </div>
  );
}

function FieldError({ message }: { message?: string }) {
  if (!message) {
    return null;
  }

  return <p className="mt-1.5 text-xs text-red-600">{message}</p>;
}

function CurrencyFormInput({
  name,
  placeholder,
  className,
  onValueChange,
}: {
  name: string;
  placeholder: string;
  className?: string;
  onValueChange?: (numericValue: number | null) => void;
}) {
  const [displayValue, setDisplayValue] = useState("");

  function handleChange(value: string) {
    const nextDisplayValue = formatRupiahInput(value);
    const numericValue = nextDisplayValue.replace(/[^0-9]/g, "");

    setDisplayValue(nextDisplayValue);
    onValueChange?.(numericValue ? Number(numericValue) : null);
  }

  return (
    <>
      <input
        type="hidden"
        name={name}
        value={displayValue.replace(/[^0-9]/g, "")}
      />
      <input
        value={displayValue}
        onChange={(event) => handleChange(event.target.value)}
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder}
        className={className}
      />
    </>
  );
}

function OpenShiftSubmitButton() {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending}
      className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 !text-sm font-semibold text-white transition hover:bg-[var(--accent)]/90 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
    >
      {pending ? (
        <>
          <LoaderCircle className="size-4 animate-spin" />
          Membuka shift...
        </>
      ) : (
        <>
          <Clock3 className="size-4" />
          Buka Shift
        </>
      )}
    </button>
  );
}

function ClosedShiftButtons({ canContinue }: { canContinue: boolean }) {
  const descriptionId = useId();
  const { pending, data } = useFormStatus();
  const submittedIntent = data?.get("intent");

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[var(--border)] pt-4">
      {canContinue ? (
        <p
          id={descriptionId}
          className="min-w-0 max-w-lg flex-[1_1_22rem] text-xs leading-5 text-[var(--muted)]"
        >
          Jika dilanjutkan, shift kembali aktif pada tanggal operasional yang
          sama. Laporan sebelumnya tetap tersimpan untuk audit. Revisi baru
          dibuat saat shift ditutup kembali.
        </p>
      ) : null}
      <div className="ml-auto grid w-full gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-end">
        <button
          type="submit"
          name="intent"
          value="finish"
          disabled={pending}
          className="flex h-11 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 !text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-70"
        >
          <Check className="size-4" />
          {pending && submittedIntent === "finish"
            ? "Menyelesaikan shift..."
            : "Shift Selesai"}
        </button>
        {canContinue ? (
          <button
            type="submit"
            name="intent"
            value="continue"
            aria-describedby={descriptionId}
            disabled={pending}
            className="flex h-11 items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 !text-sm font-semibold text-white transition hover:bg-amber-700 disabled:cursor-wait disabled:opacity-70"
          >
            <RotateCcw className="size-4" />
            {pending && submittedIntent === "continue"
              ? "Melanjutkan shift..."
              : "Lanjutkan Shift Hari Ini"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function PosContextNotice({
  context,
  canManageShifts,
}: {
  context: PosOperationalContext;
  canManageShifts: boolean;
}) {
  const router = useRouter();
  const nextOpenAt = context.closedShift?.nextOpenAt;

  useEffect(() => {
    if (nextOpenAt === undefined) return;
    const timer = window.setTimeout(
      () => router.refresh(),
      Math.max(0, nextOpenAt - Date.now()) + 1_000,
    );
    return () => window.clearTimeout(timer);
  }, [nextOpenAt, router]);

  if (!context.outlet) {
    return (
      <div className="mb-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        Outlet aktif tidak ditemukan. Hubungi manager/admin untuk mengatur akses
        outlet staff ini.
      </div>
    );
  }

  if (!context.register) {
    return (
      <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        Register aktif untuk {context.outlet.name} belum tersedia. POS bisa
        menampilkan katalog, tapi transaksi belum bisa diproses.
      </div>
    );
  }

  if (!context.activeShift) {
    if (context.closedShift) {
      const { businessDate, closedAt } = context.closedShift;
      return (
        <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Shift tanggal operasional {businessDate} sudah ditutup
          {closedAt
            ? ` pada ${formatPosShiftOpenedAt(closedAt, context.timezone)}`
            : ""}
          . Checkout diblokir selama shift tertutup.
        </div>
      );
    }

    return (
      <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        Shift untuk register {context.register.name} belum aktif. Sales masih
        bisa melihat katalog, tetapi checkout akan diblokir sampai shift dibuka.
        {canManageShifts
          ? " Buka shift terlebih dahulu sebelum menerima pembayaran."
          : " Hubungi manager untuk membuka shift."}
      </div>
    );
  }

  const expectedCash =
    context.activeShift.expectedCash ?? context.activeShift.openingCash;

  return (
    <div className="mb-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-3 py-2.5 text-sm text-emerald-900 sm:px-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-white text-emerald-600">
            <Clock3 className="size-4" />
          </div>

          <div className="min-w-0">
            <p className="truncate font-semibold text-neutral-950">
              Shift aktif · {context.register.name}
            </p>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs leading-5 text-emerald-800">
              <span>
                Jam buka: {formatPosShiftOpenedAt(context.activeShift.openedAt)}
              </span>
              <span>
                Saldo Cash: {formatCurrency(context.activeShift.openingCash)}
              </span>
              <span>Total Expected: {formatCurrency(expectedCash)}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          {canManageShifts && context.outlet && context.register ? (
            <QuickCashButton
              shifts={[
                {
                  id: context.activeShift.id,
                  outletName: context.outlet.name,
                  registerName: context.register.name,
                },
              ]}
            />
          ) : null}
          {canManageShifts ? (
            <Link
              href="/pos/shift#tutup-shift"
              className="inline-flex h-9 items-center justify-center gap-2 rounded-xl bg-red-600 px-3 text-xs font-semibold !text-white hover:bg-red-700"
            >
              <StopCircle className="size-3.5" />
              Tutup Shift
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function PosOpenShiftCard({
  context,
}: {
  context: PosOperationalContext;
}) {
  const router = useRouter();
  const [state, formAction] = useActionState(
    openPosShiftAction,
    initialPosShiftActionState,
  );

  useEffect(() => {
    if (state.status === "success") {
      router.refresh();
    }
  }, [router, state.status]);

  if (
    !context.outlet ||
    !context.register ||
    context.activeShift ||
    context.closedShift?.needsReview
  ) {
    return null;
  }

  return (
    <section className="mb-4 rounded-2xl border border-[var(--border)] bg-white p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <WalletCards className="size-5" />
        </div>

        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-neutral-950">Buka Shift POS</h2>
          <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
            Shift akan dibuka untuk {context.register.name} di{" "}
            {context.outlet.name}. Semua transaksi sales HP dan Mini PC akan
            masuk ke shift aktif ini.
          </p>
        </div>
      </div>

      <form action={formAction} className="mt-4 space-y-4">
        <input type="hidden" name="registerId" value={context.register.id} />

        <ActionMessage state={state} />

        <fieldset
          disabled={Boolean(context.closedShift)}
          className="min-w-0 space-y-4"
        >
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <label className="block text-sm">
              <span className="mb-2 block font-medium text-neutral-800">
                Modal (Opening)
              </span>
              <CurrencyFormInput
                name="openingCash"
                placeholder="Contoh: 500.000"
                className="h-11 w-full rounded-xl border border-[var(--border)] bg-white px-3 text-sm text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-[var(--accent)] focus:ring-4 focus:ring-[var(--accent-soft)]"
              />
              <FieldError message={state.fieldErrors?.openingCash} />
              <p className="mt-1.5 text-xs text-[var(--muted)]">
                Kosongkan jika tidak ada modal awal.
              </p>
            </label>

            <label className="block text-sm">
              <span className="mb-2 block font-medium text-neutral-800">
                Catatan (Opsional)
              </span>
              <input
                name="note"
                maxLength={240}
                placeholder="Contoh: Shift pagi outlet utama"
                className="h-11 w-full rounded-xl border border-[var(--border)] bg-white px-3 text-sm text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-[var(--accent)] focus:ring-4 focus:ring-[var(--accent-soft)]"
              />
              <FieldError message={state.fieldErrors?.note} />
            </label>
          </div>

          <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-5 text-[var(--muted)]">
              {context.closedShift
                ? "Shift baru bisa dibuka setelah tanggal operasional berganti."
                : "Checkout tersedia setelah shift aktif."}
            </p>
            <OpenShiftSubmitButton />
          </div>
        </fieldset>
      </form>
    </section>
  );
}

export function PosClosedShiftCard({
  context,
  canContinueShift,
}: {
  context: PosOperationalContext;
  canContinueShift: boolean;
}) {
  const router = useRouter();
  const [state, formAction] = useActionState(
    resolvePosShiftClosingAction,
    initialPosShiftActionState,
  );

  useEffect(() => {
    if (state.status === "success") router.refresh();
  }, [router, state.status]);

  const closing = context.closedShift;
  if (
    !context.outlet ||
    !context.register ||
    context.activeShift ||
    !closing?.closedAt ||
    !closing.needsReview
  ) {
    return null;
  }

  return (
    <section className="mb-4 rounded-2xl border border-amber-200 bg-white p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-700">
          <StopCircle className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-neutral-950">
            Shift Sudah Ditutup
          </h2>
          <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
            Ringkasan kas tanggal operasional {closing.businessDate}.
          </p>
        </div>
      </div>

      <form action={formAction} className="mt-4 space-y-4">
        <input type="hidden" name="shiftId" value={closing.id} />
        <input
          type="hidden"
          name="closedAt"
          value={closing.closedAt.toISOString()}
        />
        <ActionMessage state={state} />

        <div className="grid gap-3 rounded-xl border border-amber-100 bg-amber-50/70 p-3 text-xs text-amber-950 sm:grid-cols-3">
          <div>
            <span className="block text-[var(--muted)]">
              Posisi kas saat closing
            </span>
            <strong>
              {closing.expectedCash === null
                ? "—"
                : formatCurrency(closing.expectedCash)}
            </strong>
          </div>
          <div>
            <span className="block text-[var(--muted)]">
              Kas fisik saat closing
            </span>
            <strong>
              {closing.actualCash === null
                ? "—"
                : formatCurrency(closing.actualCash)}
            </strong>
          </div>
          <div>
            <span className="block text-[var(--muted)]">Selisih Saldo</span>
            <strong>
              {closing.cashVariance === null
                ? "—"
                : formatCurrency(closing.cashVariance)}
            </strong>
          </div>
        </div>

        <ClosedShiftButtons
          canContinue={canContinueShift && closing.canContinue}
        />
      </form>
    </section>
  );
}
