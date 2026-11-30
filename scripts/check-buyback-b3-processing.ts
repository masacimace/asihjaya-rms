import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function read(relativePath: string) {
  const file = path.join(root, relativePath);
  assert(existsSync(file), `${relativePath} tidak ditemukan.`);
  return readFileSync(file, "utf8");
}

const contracts = read("src/features/buybacks/processing-contracts.ts");
const query = read("src/features/buybacks/processing-queries.ts");
const service = read("src/features/buybacks/processing-service.ts");
const action = read("src/app/actions/buyback-processing.ts");
const workspace = read(
  "src/components/buybacks/buyback-processing-workspace.tsx",
);
const page = read("src/app/(pos)/pos/buyback/pemrosesan/page.tsx");
const buybackPage = read("src/app/(pos)/pos/buyback/page.tsx");
const seed = read("src/db/seed.ts");
const cashierPrintLabelMigration = read(
  "drizzle/0029_cashier_inventory_print_label.sql",
);
const migrationJournal = read("drizzle/meta/_journal.json");
const adminLayout = read("src/app/(admin)/admin/layout.tsx");

assert(
  query.includes("buybackItemProcessings") &&
    query.includes("sourceSnapshot") &&
    query.includes("resultSnapshot"),
  "B3 queue wajib membaca lifecycle processing dan snapshot sebelum/sesudah.",
);

assert(
  service.includes('.for("update")') &&
    service.includes('processing.processingStatus === "completed"') &&
    service.includes('eq(productItems.availability, "processing")'),
  "B3 completion wajib lock lifecycle dan hanya mengaktifkan item processing.",
);

assert(
  service.includes('availability: "available"') &&
    service.includes('condition: "used"') &&
    service.includes('locationState: "outlet"'),
  "B3 completion wajib menghasilkan Physical Item saleable.",
);

assert(
  service.includes("getNextProductItemIdentifiers") &&
    service.includes("transaction.insert(itemBarcodes)") &&
    service.includes('processing.source === "asihjaya"'),
  "B3 wajib mempertahankan existing item dan membuat identifier baru untuk external item.",
);

assert(
  service.includes('status: "completed"') &&
    service.includes("resultProductItemId") &&
    service.includes("resultSnapshot") &&
    service.includes("processedAt: now"),
  "B3 wajib menutup lifecycle processing secara atomik.",
);

assert(
  service.includes('movementType: "repair_in"') &&
    service.includes('"buyback_item.processing_completed"'),
  "B3 wajib mencatat inventory movement dan audit completion.",
);

assert(
  contracts.includes("exchangePurityPercent: string") &&
    contracts.includes("deductionPerGram: string"),
  "B3 contract wajib membawa Kadar Tukaran dan Potongan/Gram hasil.",
);

assert(
  service.includes("exchangePurityPercent: payload.exchangePurityPercent") &&
    service.includes("deductionPerGram: payload.deductionPerGram"),
  "B3 completion wajib menyimpan Kadar Tukaran dan Potongan/Gram ke Physical Item final.",
);

assert(
  action.includes("normalizeExchangePurity") &&
    action.includes('normalizeBuybackMoney(raw.deductionPerGram, {') &&
    action.includes("allowZero: true"),
  "B3 action wajib memvalidasi Kadar Tukaran dan Potongan/Gram secara server-side.",
);

assert(
  action.includes('formData.get("resultImage")') &&
    action.includes("if (!resultImage)") &&
    action.includes("validateImageFile") &&
    action.includes("storeImageFile") &&
    action.includes("deleteImageFile") &&
    action.includes('revalidatePath("/pos/buyback/pemrosesan")'),
  "B3 action wajib menjaga lifecycle foto dan revalidate queue.",
);

assert(
  workspace.includes("Belum Diproses") &&
    workspace.includes("Cuci") &&
    workspace.includes("Rongsok") &&
    workspace.includes("QuickProductMasterDialog") &&
    workspace.includes("Berat Sesudah") &&
    workspace.includes("Kadar Tukaran") &&
    workspace.includes("Harga / Gram") &&
    workspace.includes("Potongan / Gram") &&
    workspace.includes("Foto Sesudah"),
  "B3 UI belum membawa queue dan form hasil final yang disepakati.",
);

assert(
  workspace.includes("QuickLabelPrintButton") &&
    workspace.includes('fetch("/api/print-jobs"') &&
    workspace.includes("Cetak Label") &&
    workspace.includes("Cetak Lagi") &&
    page.includes('hasPermission(auth, "inventory.print_label")'),
  "Processing selesai wajib menyediakan quick print dengan permission label existing.",
);

const cashierPermissionBlock =
  seed.match(/cashier:\s*\[([\s\S]*?)\n\s*\],\n\n\s*stock_admin:/)?.[1] ?? "";

assert(
  /"inventory\.print_label"/.test(cashierPermissionBlock) &&
    /"buybacks\.view"/.test(cashierPermissionBlock) &&
    /"buybacks\.create"/.test(cashierPermissionBlock),
  "Role cashier wajib membawa inventory.print_label untuk workflow hasil Buyback di POS.",
);

assert(
  !/"admin\.access"/.test(cashierPermissionBlock) &&
    !/"settings\.manage"/.test(cashierPermissionBlock),
  "Permission cetak label cashier tidak boleh membuka akses Admin/Settings.",
);

assert(
  /JOIN "permissions" p ON p\."code" = 'inventory\.print_label'/.test(
    cashierPrintLabelMigration,
  ) &&
    /WHERE r\."code" = 'cashier'/.test(cashierPrintLabelMigration) &&
    /ON CONFLICT \("role_id", "permission_id"\) DO NOTHING/.test(
      cashierPrintLabelMigration,
    ),
  "Migration cashier print label wajib idempotent dan hanya menarget role cashier.",
);

assert(
  migrationJournal.includes("0029_cashier_inventory_print_label"),
  "Migration journal wajib mendaftarkan 0029_cashier_inventory_print_label.",
);

assert(
  adminLayout.includes('requirePermission("admin.access")'),
  "Admin layout harus tetap diproteksi admin.access setelah cashier mendapat permission cetak label.",
);

assert(
  service.includes("calculateJewelryBasePrice({") &&
    !service.includes("pricePerGram: payload.pricePerGram -"),
  "Potongan/Gram metadata tidak boleh mengubah kalkulasi sellingAmount hasil.",
);

assert(
  page.includes('title="Pemrosesan Cuci / Rongsok"') &&
    page.includes("getBuybackProcessingData") &&
    page.includes("getActiveGoldPriceRates"),
  "Route pemrosesan B3 belum lengkap.",
);

assert(
  buybackPage.includes('href="/pos/buyback/pemrosesan"'),
  "Halaman Buyback wajib mempunyai akses jelas ke Pemrosesan.",
);

console.log(
  "OK: B3 Processing Cuci/Rongsok contract valid — pending -> completed -> saleable dengan Kadar Tukaran dan Potongan/Gram final.",
);
