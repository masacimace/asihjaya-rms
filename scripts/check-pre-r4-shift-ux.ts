import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { canContinuePosShift } from "@/lib/shifts/pos-shift-rules";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

const schemaSource = read("src/db/schema/index.ts");
const closingSource = read("src/lib/shifts/shift-closing.ts");
const reopenSource = read("src/lib/shifts/shift-reopen.ts");
const posActionSource = read("src/app/actions/pos.ts");
const posPageSource = read("src/app/(pos)/pos/page.tsx");
const controlsSource = read("src/components/pos/workspace/pos-shift-controls.tsx");
const shiftClosePanelSource = read("src/components/pos/shift-close-panel.tsx");
const adminCloseSource = read("src/components/shifts/close-shift-form.tsx");
const querySource = read("src/features/pos/queries.ts");

function contains(source: string, value: string, label: string) {
  assert.ok(source.includes(value), `${label} belum ditemukan.`);
}

contains(
  closingSource,
  "actualCash < 0",
  "actual cash tetap tidak boleh negatif",
);
contains(
  closingSource,
  "variance !== 0 && !normalizedInput.varianceReason",
  "variance tetap membutuhkan alasan audit",
);
contains(
  reopenSource,
  'auth.permissionCodes.includes("shifts.manage")',
  "same-day continuation memakai shifts.manage",
);
assert.equal(
  reopenSource.includes('auth.permissionCodes.includes("shifts.reopen")'),
  false,
  "runtime continuation tidak boleh lagi bergantung pada shifts.reopen.",
);
contains(
  reopenSource,
  "getBusinessDateKey(now, auth.organization.timezone)",
  "continuation memakai timezone organisasi",
);
contains(
  querySource,
  "getBusinessDateKey(now, timezone)",
  "closing POS memakai timezone organisasi",
);
contains(
  reopenSource,
  "shift.businessDate !== currentBusinessDate",
  "continuation hanya untuk business date yang sama",
);
contains(
  schemaSource,
  '"shifts_outlet_business_date_uq"',
  "satu shift per outlet/business date tetap dipertahankan",
);
contains(reopenSource, "supersededAt: now", "snapshot lama tetap superseded");
assert.equal(
  reopenSource.includes('reportType: "shift_reopened"'),
  false,
  "Telegram reopen correction tidak boleh dikirim ke owner.",
);

contains(controlsSource, "Lanjutkan Shift Hari Ini", "copy continuation baru");
contains(controlsSource, "Shift Selesai", "aksi menandai shift selesai");
contains(controlsSource, 'disabled={Boolean(context.closedShift)}', "buka shift dinonaktifkan setelah closing");
assert.equal(controlsSource.includes('name="reason"'), false);
assert.equal(canContinuePosShift(new Date("2026-12-12T17:29:59.999+07:00"), "Asia/Jakarta"), true);
assert.equal(canContinuePosShift(new Date("2026-12-12T17:30:00+07:00"), "Asia/Jakarta"), false);
assert.equal(canContinuePosShift(new Date("2026-12-12T18:30:00+07:00"), "Asia/Jakarta"), false);
assert.equal(canContinuePosShift(new Date("2026-12-12T17:30:00+08:00"), "Asia/Makassar"), false);
assert.equal(canContinuePosShift(new Date("2026-12-12T17:30:00+08:00"), "Asia/Jakarta"), true);
contains(controlsSource, 'href="/pos/shift#tutup-shift"', "workspace leads to the same closing form");
contains(
  shiftClosePanelSource,
  "Payout Buyback menggunakan kas di luar laci.",
  "alasan selisih untuk payout Buyback",
);

contains(shiftClosePanelSource, "Posisi kas sistem berada di bawah Rp0.", "shift page negative warning");
contains(shiftClosePanelSource, "Kas fisik di laci (Rp)", "shift page physical cash label");
contains(shiftClosePanelSource, "Selisih kas", "shift page reconciliation label");
contains(shiftClosePanelSource, "Tutup & Simpan", "shift page saves the closing and opens the report");
contains(adminCloseSource, "Posisi kas sistem berada di bawah Rp0.", "admin negative warning");
contains(adminCloseSource, "Kas fisik di drawer", "admin physical cash label");

contains(
  posPageSource,
  'canContinueShift={auth.permissionCodes.includes("shifts.manage")}',
  "POS exposes same-day continuation to shift managers",
);
contains(
  posActionSource,
  'const auth = await requirePermission("shifts.manage");',
  "server action uses shifts.manage",
);
contains(
  posActionSource,
  "Muat ulang POS untuk melihat statusnya.",
  "percobaan buka shift ganda mengarah ke status POS terkini",
);

console.log("PRE-R4 Shift UX refinement contracts: OK");
