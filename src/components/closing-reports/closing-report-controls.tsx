"use client";

import { useActionState } from "react";
import { Printer } from "lucide-react";
import { reopenClosingReportAction } from "@/app/actions/pos";
import { initialPosShiftActionState } from "@/features/pos/contracts";

export function PrintClosingReportButton() {
  return (
    <button type="button" onClick={() => window.print()}
      className="inline-flex items-center gap-2 rounded-xl bg-neutral-900 px-4 py-2 font-semibold text-white hover:bg-neutral-700">
      <Printer className="size-4" /> Cetak A5
    </button>
  );
}

export function ReopenClosingReportForm({ shiftId }: { shiftId: string }) {
  const [state, action, pending] = useActionState(reopenClosingReportAction, initialPosShiftActionState);

  return (
    <details className="rounded-xl border border-neutral-300 bg-white p-4">
      <summary className="cursor-pointer font-semibold">Koreksi closing</summary>
      <form action={action} className="mt-3 space-y-3">
        <input type="hidden" name="shiftId" value={shiftId} />
        <p className="text-sm text-neutral-600">
          Buka kembali shift, perbaiki catatan kas atau transaksi, lalu tutup shift untuk menerbitkan revisi.
        </p>
        <label className="block text-sm font-medium">
          Alasan koreksi
          <textarea name="reason" required minLength={5} maxLength={500}
            className="mt-1 block w-full rounded-xl border border-neutral-300 p-2" />
        </label>
        {state.status === "error" ? <p role="alert" className="text-sm text-red-700">{state.message}</p> : null}
        <button type="submit" disabled={pending || state.status === "success"}
          className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-semibold disabled:opacity-50">
          {pending ? "Membuka shift…" : "Buka kembali shift"}
        </button>
      </form>
    </details>
  );
}
