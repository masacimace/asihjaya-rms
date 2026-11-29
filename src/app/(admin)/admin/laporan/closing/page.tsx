import Link from "next/link";
import { closingReportHref, formatClosingMoney } from "@/features/closing-reports/contracts";
import { getClosingReportHistory } from "@/features/closing-reports/queries";
import { requireAnyPermission } from "@/lib/auth/session";
import { getStartOfBusinessDateKey } from "@/lib/time/business-time";

export const metadata = { title: "Riwayat Closing Harian" };

export default async function ClosingHistoryPage({ searchParams }: {
  searchParams: Promise<{ outletId?: string; tanggal?: string }>;
}) {
  const auth = await requireAnyPermission(["reports.view", "shifts.manage"]);
  const { outletId: rawOutlet, tanggal } = await searchParams;
  const outletId = auth.outlets.find((outlet) => outlet.id === rawOutlet)?.id;
  const requestedDate = typeof tanggal === "string" ? tanggal.trim() : "";
  const date = getStartOfBusinessDateKey(requestedDate, auth.organization.timezone)
    ? requestedDate
    : undefined;
  const reports = await getClosingReportHistory(auth, { outletId, date });

  return (
    <section className="overflow-hidden rounded-2xl border border-neutral-200 bg-white">
      <div className="border-b border-neutral-200 p-5">
        <h2 className="text-xl font-semibold text-neutral-950">Riwayat Closing Harian</h2>
        <form className="mt-4 flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm font-medium">
            Outlet
            <select name="outletId" defaultValue={outletId ?? ""} className="h-10 rounded-xl border border-neutral-300 px-3">
              <option value="">Semua outlet</option>
              {auth.outlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">
            Tanggal operasional
            <input name="tanggal" type="date" defaultValue={date} className="h-10 rounded-xl border border-neutral-300 px-3" />
          </label>
          <button type="submit" className="h-10 rounded-xl bg-neutral-900 px-4 text-sm font-semibold text-white">Tampilkan</button>
          {outletId || date ? <Link href="/admin/laporan/closing" className="self-center text-sm underline">Reset</Link> : null}
        </form>
      </div>
      {reports.length ? (
        <ul className="divide-y divide-neutral-200">
          {reports.map((report) => (
            <li key={report.shiftId}>
              <Link href={closingReportHref(report.shiftId)} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-neutral-50">
                <div>
                  <p className="font-semibold">{report.outletName}</p>
                  <p className="text-sm text-neutral-600">
                    {report.businessDate} · Revisi {report.revision} · {report.supersededAt ? "Sedang dikoreksi" : "Final"}
                  </p>
                </div>
                <span className="text-sm tabular-nums">Kas fisik {formatClosingMoney(report.actualCash)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-5 text-sm text-neutral-600">Belum ada laporan closing yang tersimpan untuk pilihan ini.</p>
      )}
      {reports.length === 60 ? <p className="border-t border-neutral-200 px-5 py-3 text-xs text-neutral-600">Menampilkan 60 laporan terbaru. Gunakan filter tanggal untuk laporan lain.</p> : null}
    </section>
  );
}
