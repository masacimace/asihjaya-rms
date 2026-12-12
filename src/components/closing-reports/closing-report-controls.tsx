"use client";

import { useActionState, useId, useState } from "react";
import { PencilLine, Printer } from "lucide-react";
import Link from "next/link";
import { reopenClosingReportAction } from "@/app/actions/pos";
import { closingReportHref } from "@/features/closing-reports/contracts";
import { initialPosShiftActionState } from "@/features/pos/contracts";
import { cn } from "@/lib/utils";

export function PrintClosingReportButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--success)] px-4 !font-semibold !text-xs text-white"
    >
      <Printer className="size-4" aria-hidden="true" /> Cetak Laporan
    </button>
  );
}

export function ClosingReportReviewPanel({
  shiftId,
  revisions,
  selectedRevision,
  canReopen,
}: {
  shiftId: string;
  revisions: number[];
  selectedRevision: number;
  canReopen: boolean;
}) {
  const correctionFormId = useId();
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [state, action, pending] = useActionState(
    reopenClosingReportAction,
    initialPosShiftActionState,
  );

  return (
    <section className="rounded-2xl border border-neutral-600 bg-white p-4">
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="mb-2 text-lg font-semibold text-black">
            Revisi Closing Harian
          </h2>
          <nav className="flex flex-wrap gap-2" aria-label="Revisi laporan">
            {revisions.map((revision) => (
              <Link
                key={revision}
                href={closingReportHref(shiftId, revision)}
                aria-current={
                  selectedRevision === revision ? "page" : undefined
                }
                className={cn(
                  "inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition",
                  selectedRevision === revision
                    ? "border-amber-200 bg-amber-50 !text-amber-950"
                    : "border-neutral-200 bg-white !text-neutral-700 hover:bg-neutral-100",
                )}
              >
                Revisi {revision}
                {revision === revisions[0] ? (
                  <span className="rounded-full bg-neutral-100 px-1.5 py-0.5 text-[10px] text-neutral-700">
                    Terkini
                  </span>
                ) : null}
              </Link>
            ))}
          </nav>
        </div>
        {canReopen ? (
          <button
            type="button"
            aria-expanded={correctionOpen}
            aria-controls={correctionFormId}
            onClick={() => setCorrectionOpen((open) => !open)}
            className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-black px-3 !font-semibold !text-xs !text-white"
          >
            <PencilLine className="size-4" aria-hidden="true" />
            Koreksi closing
          </button>
        ) : null}
      </div>
      {canReopen ? (
        <form
          id={correctionFormId}
          hidden={!correctionOpen}
          action={action}
          className="mt-4 space-y-3 border-t border-neutral-600 pt-4"
        >
          <input type="hidden" name="shiftId" value={shiftId} />
          <p className="text-sm text-neutral-600">
            Buka kembali shift, perbaiki catatan kas atau transaksi, lalu tutup
            shift untuk menerbitkan revisi.
          </p>
          <label className="block text-sm font-medium">
            Alasan koreksi
            <textarea
              name="reason"
              required
              minLength={5}
              maxLength={500}
              rows={3}
              className="mt-1 block w-full rounded-xl border border-neutral-300 p-2.5"
            />
          </label>
          {state.status === "error" ? (
            <p role="alert" className="text-sm text-red-700">
              {state.message}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={pending || state.status === "success"}
            className="inline-flex min-h-10 items-center justify-center rounded-xl bg-amber-800 px-4 !font-semibold text-white transition hover:bg-amber-900 disabled:opacity-50"
          >
            {pending ? "Membuka shift…" : "Buka kembali shift"}
          </button>
        </form>
      ) : null}
    </section>
  );
}
