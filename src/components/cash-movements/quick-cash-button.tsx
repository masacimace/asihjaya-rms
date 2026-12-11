"use client";

import {
  type ReactNode,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import { Wallet, X } from "lucide-react";
import { createQuickCashMovementAction } from "@/app/actions/cash-movements";
import {
  CASH_MOVEMENT_CATEGORY_MAX_LENGTH,
  initialAdminCashMovementActionState,
} from "@/features/cash-movements/contracts";

export type QuickCashShift = {
  id: string;
  outletName: string;
  registerName: string;
};

const fieldClass =
  "mt-1 block h-11 w-full rounded-xl border border-neutral-300 bg-white px-3";

function QuickCashForm({
  shifts,
  onClose,
}: {
  shifts: QuickCashShift[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState(
    createQuickCashMovementAction,
    initialAdminCashMovementActionState,
  );
  const [direction, setDirection] = useState("cash_out");
  const [category, setCategory] = useState("");
  const onlyShift = shifts.length === 1 ? shifts[0] : undefined;

  useEffect(() => {
    if (state.status === "success") router.refresh();
  }, [router, state.status]);

  if (state.status === "success") {
    return (
      <div className="space-y-4">
        <p
          role="status"
          className="rounded-xl bg-emerald-50 p-3 text-emerald-900"
        >
          {state.message}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl bg-neutral-900 px-4 py-2 text-white"
        >
          Selesai
        </button>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-4">
      {onlyShift ? (
        <>
          <input type="hidden" name="shiftId" value={onlyShift.id} />
          <p className="text-sm text-neutral-600">
            {onlyShift.outletName} · {onlyShift.registerName}
          </p>
        </>
      ) : (
        <label className="block text-sm font-medium">
          Shift aktif
          <select
            required
            name="shiftId"
            defaultValue=""
            className={fieldClass}
          >
            <option value="" disabled>
              Pilih outlet dan laci
            </option>
            {shifts.map((shift) => (
              <option key={shift.id} value={shift.id}>
                {shift.outletName} · {shift.registerName}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="block text-sm font-medium">
        Pergerakan
        <select
          name="type"
          value={direction}
          onChange={(event) => setDirection(event.target.value)}
          className={fieldClass}
        >
          <option value="cash_out">Kas keluar</option>
          <option value="cash_in">Kas masuk</option>
        </select>
      </label>
      {direction === "cash_out" ? (
        <label className="block text-sm font-medium">
          Kategori
          <input
            required
            name="category"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            maxLength={CASH_MOVEMENT_CATEGORY_MAX_LENGTH}
            placeholder="Contoh: Uang makan atau biaya parkir"
            className={fieldClass}
          />
        </label>
      ) : null}
      <label className="block text-sm font-medium">
        Nominal (Rp)
        <input
          required
          name="amount"
          inputMode="numeric"
          pattern="[0-9.]+"
          maxLength={15}
          className={fieldClass}
        />
      </label>
      <label className="block text-sm font-medium">
        {direction === "cash_in" ? "Catatan" : "Catatan (opsional)"}
        <textarea
          required={direction === "cash_in"}
          name="reason"
          minLength={5}
          maxLength={500}
          className="mt-1 block w-full rounded-xl border border-neutral-300 p-3"
        />
      </label>
      {state.status === "error" ? (
        <div
          role="alert"
          className="rounded-xl bg-red-50 p-3 text-sm text-red-900"
        >
          <p>{state.message}</p>
          {Object.values(state.fieldErrors ?? {}).map((error) => (
            <p key={error}>{error}</p>
          ))}
        </div>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-xl bg-neutral-900 px-4 py-3 font-semibold text-white disabled:opacity-50"
      >
        {pending ? "Menyimpan…" : "Simpan kas"}
      </button>
    </form>
  );
}

export function QuickCashButton({
  shifts,
  className,
  children,
}: {
  shifts: QuickCashShift[];
  className?: string;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        className={
          className ??
          "inline-flex items-center justify-center gap-2 rounded-xl bg-black px-3 py-2.5 !text-xs !text-white !font-semibold hover:bg-neutral-900"
        }
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        {children ?? (
          <>
            <Wallet className="size-4" /> Catat Kas
          </>
        )}
      </button>
      <dialog
        ref={dialog}
        onClose={() => setOpen(false)}
        aria-label="Catat Kas"
        className="fixed inset-0 m-auto max-h-[90dvh] w-11/12 max-w-md overflow-auto rounded-2xl border border-neutral-200 bg-white p-5 text-neutral-900 shadow-xl backdrop:bg-black/40"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Catat Kas</h2>
          <button
            type="button"
            aria-label="Tutup"
            onClick={() => dialog.current?.close()}
            className="rounded-lg p-2 hover:bg-neutral-100"
          >
            <X className="size-4" />
          </button>
        </div>
        {open &&
          (shifts.length ? (
            <QuickCashForm
              shifts={shifts}
              onClose={() => dialog.current?.close()}
            />
          ) : (
            <p className="text-sm text-neutral-600">
              Belum ada shift aktif. Buka shift terlebih dahulu untuk mencatat
              kas.
            </p>
          ))}
      </dialog>
    </>
  );
}
