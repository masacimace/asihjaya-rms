import {
  formatClosingGrams,
  formatClosingMoney,
  type ClosingReportFigures,
} from "@/features/closing-reports/contracts";

export function ClosingReportPreview({
  figures,
}: {
  figures: ClosingReportFigures;
}) {
  const summary = [
    [
      "P.K · Penjualan Keluar",
      `${formatClosingMoney(figures.sales.amount)} · ${formatClosingGrams(figures.sales.grams)}`,
    ],
    [
      "P.M · Penjualan Masuk",
      `${formatClosingMoney(figures.incoming.amount)} · ${formatClosingGrams(figures.incoming.grams)}`,
    ],
    ["ATM · Kartu dan Transfer", formatClosingMoney(figures.atm.amount)],
    ["Selisih Gramasi", formatClosingGrams(figures.reweigh.grams)],
  ];
  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5">
      <h2 className="font-semibold text-neutral-950">
        Pratinjau Laporan Closing
      </h2>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2">
        {summary.map(([label, value]) => (
          <div key={label} className="rounded-xl bg-neutral-50 p-3">
            <dt className="text-xs text-neutral-600">{label}</dt>
            <dd className="mt-1 font-semibold text-neutral-950">{value}</dd>
          </div>
        ))}
      </dl>
      {figures.tradeIn.missingWeight || figures.sales.missingWeight ? (
        <p className="mt-3 text-xs text-amber-800">
          Ada berat yang belum tercatat. Angka gram hanya mencakup data yang
          tersedia.
        </p>
      ) : null}
      <details className="mt-3 text-sm text-neutral-800">
        <summary className="cursor-pointer font-medium">
          Lihat rincian closing
        </summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <dl className="space-y-1">
            {figures.soldByWeight.map((row) => (
              <div key={row.label} className="flex justify-between gap-2">
                <dt>{row.label}</dt>
                <dd>{formatClosingGrams(row.grams)}</dd>
              </div>
            ))}
          </dl>
          <dl className="space-y-1">
            <div className="flex justify-between gap-2">
              <dt>Buyback</dt>
              <dd>{formatClosingMoney(figures.buyback.amount)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Tukar Tambah</dt>
              <dd>{formatClosingMoney(figures.tradeIn.amount)}</dd>
            </div>
            {[...figures.atm.banks, ...figures.expenses].map((row, index) => (
              <div
                key={`${row.label}-${index}`}
                className="flex justify-between gap-2"
              >
                <dt>{row.label}</dt>
                <dd>{formatClosingMoney(row.amount)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </details>
    </section>
  );
}
