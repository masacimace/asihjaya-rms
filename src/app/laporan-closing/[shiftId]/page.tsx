import { ArrowLeft, History } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  ClosingReportReviewPanel,
  PrintClosingReportButton,
} from "@/components/closing-reports/closing-report-controls";
import Waves from "@/components/media/waves";
import { isUuid } from "@/features/cash-movements/contracts";
import {
  formatClosingGrams,
  formatClosingMoney,
} from "@/features/closing-reports/contracts";
import { getClosingReportRevisions } from "@/features/closing-reports/queries";
import { hasPermission, requireAnyPermission } from "@/lib/auth/session";
import { getBusinessDateKey } from "@/lib/time/business-time";
import styles from "./report.module.css";

export const metadata = { title: "Laporan Closing Harian" };

function ReportTable({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.section}>
      <h2>{title}</h2>
      <table>
        <tbody>{children}</tbody>
      </table>
    </section>
  );
}

function Line({
  label,
  value,
  weight,
  strong,
}: {
  label: string;
  value: string;
  weight?: string;
  strong?: boolean;
}) {
  return (
    <tr className={strong ? "border-t border-neutral-300" : undefined}>
      <th scope="row">{strong ? <strong>{label}</strong> : label}</th>
      {weight !== undefined ? <td>{weight}</td> : null}
      <td>{strong ? <strong>{value}</strong> : value}</td>
    </tr>
  );
}

export default async function ClosingReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ shiftId: string }>;
  searchParams: Promise<{ revisi?: string }>;
}) {
  const auth = await requireAnyPermission(["reports.view", "shifts.manage"]);
  const [{ shiftId }, { revisi }] = await Promise.all([params, searchParams]);
  if (
    !isUuid(shiftId) ||
    (revisi !== undefined &&
      (typeof revisi !== "string" || !/^\d+$/.test(revisi)))
  )
    notFound();
  const revisions = await getClosingReportRevisions(auth, shiftId);
  const snapshot =
    revisi === undefined
      ? revisions[0]
      : revisions.find((row) => row.revision === Number(revisi));
  if (!snapshot) notFound();

  const posAccess = hasPermission(auth, "pos.access");
  const canViewHistory = posAccess && hasPermission(auth, "admin.access");
  const back = posAccess ? "/pos/shift" : "/admin/laporan/closing";
  const report = snapshot.report;
  const active =
    snapshot.supersededAt === null && snapshot.shiftStatus === "closed";
  const canReopen =
    active &&
    report !== null &&
    hasPermission(auth, "shifts.manage") &&
    snapshot.businessDate ===
      getBusinessDateKey(new Date(), auth.organization.timezone);
  const dateLabel = new Intl.DateTimeFormat("id-ID", {
    dateStyle: "full",
    timeZone: "UTC",
  }).format(new Date(`${snapshot.businessDate}T00:00:00Z`));

  return (
    <main
      className={`${styles.shell} relative isolate min-h-screen bg-neutral-100 px-4 py-6 text-sm sm:py-8`}
    >
      <div
        aria-hidden="true"
        className={`${styles.screenOnly} pointer-events-none fixed inset-0 -z-10`}
      >
        <Waves
          lineColor="#ffffff"
          spacing={11}
          amplitude={31}
          twist={1.4}
          speed={2.4}
          mouseRadius={145}
          mouseStrength={0.45}
          accentColor="#18181b"
          rotation={125}
          scale={1.45}
          variation={16}
          bounce={0.55}
          opacity={0.8}
          clickRipple={false}
          intro={false}
          lightMode
        />
      </div>
      <nav
        aria-label="Navigasi closing"
        className={`${styles.screenOnly} mx-auto mb-4 flex max-w-[148mm] flex-wrap items-center gap-3`}
      >
        <Link
          href={back}
          className="inline-flex min-h-11 items-center gap-2 font-semibold hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Kembali
        </Link>
        {canViewHistory || report ? (
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
            {canViewHistory ? (
              <Link
                href="/admin/laporan/closing"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-black px-3 font-semibold !text-xs !text-white sm:px-4"
              >
                <History className="size-4 shrink-0" aria-hidden="true" />
                Riwayat Closing
              </Link>
            ) : null}
            {report ? <PrintClosingReportButton /> : null}
          </div>
        ) : null}
      </nav>
      {canReopen || revisions.length > 1 ? (
        <div className={`${styles.screenOnly} mx-auto mb-4 max-w-[148mm]`}>
          <ClosingReportReviewPanel
            key={`${shiftId}:${snapshot.revision}`}
            shiftId={shiftId}
            revisions={revisions.map((row) => row.revision)}
            selectedRevision={snapshot.revision}
            canReopen={canReopen}
          />
        </div>
      ) : null}
      {!report ? (
        <section className="mx-auto max-w-[148mm] rounded-2xl bg-white p-6">
          <h1 className="text-lg font-semibold">Laporan Closing Harian</h1>
          <p className="mt-2 text-neutral-600">
            Rincian laporan belum disimpan untuk shift pada {dateLabel}.
          </p>
        </section>
      ) : (
        <article
          className={`${styles.page} rounded-2xl border border-neutral-600`}
        >
          <header className="border-b-2 border-neutral-900 pb-2">
            <p className="text-xs font-semibold uppercase tracking-wide">
              Asihjaya · {report.outletName}
            </p>
            <h1 className="text-xl font-bold">Laporan Closing Harian</h1>
            <p>
              {dateLabel} · {report.registerName}
            </p>
            <p className="text-xs">
              Revisi {snapshot.revision} ·{" "}
              {active ? "Final" : "Versi sebelumnya"} · {report.closedBy}
            </p>
          </header>
          <ReportTable title="Penjualan dan barang masuk">
            <Line
              label="P.K · Penjualan keluar"
              weight={formatClosingGrams(report.sales.grams)}
              value={formatClosingMoney(report.sales.amount)}
            />
            <Line
              label="P.M Penjualan Masuk"
              weight={formatClosingGrams(report.incoming.grams)}
              value={formatClosingMoney(report.incoming.amount)}
            />
          </ReportTable>
          {report.tradeIn.missingWeight || report.sales.missingWeight ? (
            <p className="mt-1 text-xs">
              Berat belum tercatat untuk{" "}
              {report.sales.missingWeight
                ? `${report.sales.missingWeight} item penjualan`
                : ""}
              {report.sales.missingWeight && report.tradeIn.missingWeight
                ? " dan "
                : ""}
              {report.tradeIn.missingWeight
                ? `${report.tradeIn.missingWeight} pembayaran Tukar Tambah`
                : ""}
              . Total gram memakai data yang tersedia.
            </p>
          ) : null}
          <div className={styles.columns}>
            <ReportTable title="Gram P.K per kadar">
              {report.soldByWeight.map((row) => (
                <Line
                  key={row.label}
                  label={row.label}
                  value={formatClosingGrams(row.grams)}
                />
              ))}
              <Line
                label="Selisih gramasi"
                value={formatClosingGrams(report.reweigh.grams)}
                strong
              />
            </ReportTable>
            <ReportTable title="ATM · Kartu dan transfer POS">
              {report.atm.banks.map((row) => (
                <Line
                  key={row.label}
                  label={row.label}
                  value={formatClosingMoney(row.amount)}
                />
              ))}
              <Line
                label="Total ATM"
                value={formatClosingMoney(report.atm.amount)}
                strong
              />
            </ReportTable>
          </div>
          <div className={styles.columns}>
            <ReportTable title="Kas keluar manual">
              {report.expenses.length ? (
                report.expenses.map((row) => (
                  <Line
                    key={row.label}
                    label={row.label}
                    value={formatClosingMoney(row.amount)}
                  />
                ))
              ) : (
                <Line label="Total" value={formatClosingMoney("0")} />
              )}
            </ReportTable>
            <ReportTable title="Kas laci">
              <Line
                label="Kas awal"
                value={formatClosingMoney(report.cashOpening)}
              />
              {report.tradeIn.cashPayoutAmount ? (
                <Line
                  label="Selisih tunai Tukar Tambah"
                  value={formatClosingMoney(
                    `-${report.tradeIn.cashPayoutAmount}`,
                  )}
                />
              ) : null}
              {report.tradeIn.cashPayoutReturnedAmount ? (
                <Line
                  label="Selisih Tukar Tambah diterima kembali"
                  value={formatClosingMoney(
                    report.tradeIn.cashPayoutReturnedAmount,
                  )}
                />
              ) : null}
              <Line
                label="Kas menurut sistem"
                value={formatClosingMoney(snapshot.expectedCash)}
              />
              <Line
                label="Kas fisik"
                value={formatClosingMoney(snapshot.actualCash)}
              />
              <Line
                label="Selisih kas"
                value={formatClosingMoney(snapshot.cashVariance)}
                strong
              />
            </ReportTable>
          </div>
          {report.varianceReason ? (
            <p className="mt-2 break-words text-xs">
              Catatan kas · {report.varianceReason}
            </p>
          ) : null}
          <p className="mt-3 border-t border-neutral-300 pt-2 text-[0.8em]">
            P.K, P.M, dan ATM menampilkan nilai transaksi tercatat sebelum
            refund. Kas laci mengikuti arus tunai.
          </p>
        </article>
      )}
      {report &&
      (snapshot.shiftStatus === "open" || report.reweigh.items.length > 0) ? (
        <section
          className={`${styles.screenOnly} mx-auto mt-4 max-w-[148mm] space-y-4`}
        >
          {snapshot.shiftStatus === "open" ? (
            <p className="rounded-xl bg-amber-50 p-3">
              Shift sedang dibuka kembali. Revisi baru tersedia setelah shift
              ditutup.
            </p>
          ) : null}
          {report.reweigh.items.length ? (
            <details className="rounded-xl border border-neutral-600 bg-white p-4">
              <summary className="cursor-pointer font-semibold">
                Rincian selisih gramasi ({report.reweigh.items.length} item)
              </summary>
              <ul className="mt-2 divide-y divide-neutral-200">
                {report.reweigh.items.map((item, index) => (
                  <li
                    key={`${item.invoice}-${item.sku}-${index}`}
                    className="py-2"
                  >
                    <strong>
                      {item.invoice} · {item.sku}
                    </strong>
                    <p>
                      {formatClosingGrams(item.before)} →{" "}
                      {formatClosingGrams(item.after)} (
                      {formatClosingGrams(item.difference)})
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}
