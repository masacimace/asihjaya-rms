"use client";

import { useActionState, useState } from "react";
import { StopCircle } from "lucide-react";
import { closePosShiftAction } from "@/app/actions/pos";
import { initialPosShiftActionState } from "@/features/pos/contracts";
import { formatCurrency, formatRupiahInput } from "@/features/pos/payment-draft";
import { getPosShiftCashReconciliation } from "@/features/pos/shift-view-state";

type ShiftClosePanelProps = {
  shiftId: string;
  registerId: string;
  registerName: string;
  expectedCash: string | null;
};

export function ShiftClosePanel({ shiftId, registerId, registerName, expectedCash }: ShiftClosePanelProps) {
  const [state, formAction, pending] = useActionState(closePosShiftAction, initialPosShiftActionState);
  const [actualCash, setActualCash] = useState("");
  const [reasonChoice, setReasonChoice] = useState("");
  const [otherReason, setOtherReason] = useState("");
  const amount = actualCash ? Number(actualCash.replaceAll(".", "")) : null;
  const { expectedCashAmount, cashVarianceAmount } = getPosShiftCashReconciliation({ expectedCash, actualCashAmount: amount });
  const hasVariance = cashVarianceAmount !== null && cashVarianceAmount !== 0;
  const reason = hasVariance ? (reasonChoice === "other" ? otherReason.trim() : reasonChoice) : "";
  const canClose = amount !== null && Number.isSafeInteger(amount) && amount <= 10_000_000_000 &&
    (!hasVariance || reason.length >= 5);

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5">
      <h2 className="font-semibold text-neutral-950">Tutup Shift</h2>
      <p className="mt-1 text-sm text-neutral-600">{registerName}</p>
      <dl className="mt-3 space-y-2 rounded-xl bg-neutral-50 p-3 text-sm">
        <div className="flex justify-between gap-3">
          <dt>Kas menurut sistem</dt>
          <dd className="font-semibold tabular-nums">{formatCurrency(expectedCashAmount)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt>Selisih kas</dt>
          <dd className={hasVariance ? "font-semibold text-amber-900" : "font-semibold"}>
            {cashVarianceAmount === null ? "—" : formatCurrency(cashVarianceAmount)}
          </dd>
        </div>
      </dl>

      {expectedCashAmount < 0 ? (
        <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          Posisi kas sistem berada di bawah Rp0. Isi jumlah uang yang ada di laci.
        </p>
      ) : null}

      <form action={formAction} className="mt-4 space-y-3">
        <input type="hidden" name="shiftId" value={shiftId} />
        <input type="hidden" name="registerId" value={registerId} />
        <input type="hidden" name="varianceReason" value={reason} />
        <label className="block text-sm font-medium">
          Kas fisik di laci (Rp)
          <input required name="actualCash" inputMode="numeric" maxLength={15}
            value={actualCash} onChange={(event) => setActualCash(formatRupiahInput(event.target.value))}
            placeholder="Contoh: 500.000"
            className="mt-1 block h-11 w-full rounded-xl border border-neutral-300 px-3" />
        </label>
        {hasVariance ? (
          <label className="block text-sm font-medium">
            Alasan selisih
            <select value={reasonChoice} onChange={(event) => setReasonChoice(event.target.value)}
              className="mt-1 block h-11 w-full rounded-xl border border-neutral-300 px-3" required>
              <option value="" disabled>Pilih alasan</option>
              <option>Menggunakan kas cadangan toko.</option>
              <option>Payout Buyback menggunakan kas di luar laci.</option>
              <option value="other">Lainnya</option>
            </select>
          </label>
        ) : null}
        {hasVariance && reasonChoice === "other" ? (
          <label className="block text-sm font-medium">
            Catatan selisih
            <textarea value={otherReason} onChange={(event) => setOtherReason(event.target.value)}
              required minLength={5} maxLength={500}
              className="mt-1 block w-full rounded-xl border border-neutral-300 p-3" />
          </label>
        ) : null}
        {state.status === "error" ? (
          <div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">
            <p>{state.message}</p>
            {Object.values(state.fieldErrors ?? {}).map((error) => <p key={error}>{error}</p>)}
          </div>
        ) : null}
        <button type="submit" disabled={pending || !canClose}
          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-neutral-900 px-4 font-semibold text-white hover:bg-neutral-700 disabled:opacity-50">
          <StopCircle className="size-4" /> {pending ? "Menutup shift…" : "Tutup & Simpan"}
        </button>
      </form>
    </section>
  );
}
