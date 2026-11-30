import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (relativePath: string) =>
  readFileSync(path.join(root, relativePath), "utf8");

const service = read("src/features/buybacks/service.ts");
const shiftClosing = read("src/lib/shifts/shift-closing.ts");
const cashReconciliation = read("src/lib/shifts/cash-reconciliation.ts");
const cashContracts = read("src/features/cash-movements/contracts.ts");
const cashQueries = read("src/features/cash-movements/queries.ts");
const cashPage = read("src/app/(admin)/admin/operasional/kas/page.tsx");
const reportContracts = read("src/features/reports/contracts.ts");
const reportQueries = read("src/features/reports/queries.ts");
const stockPage = read("src/app/(admin)/admin/laporan/stok/page.tsx");
const reportExport = read("src/features/reports/export.ts");
const workspace = read("src/components/buybacks/buyback-workspace.tsx");
const processingWorkspace = read("src/components/buybacks/buyback-processing-workspace.tsx");
const processingAction = read("src/app/actions/buyback-processing.ts");

// Core Buyback financial integration stays atomic and references Buyback explicitly.
assert.match(service, /type: "cash_out"/);
assert.match(service, /referenceType: "buyback"/);
assert.match(service, /referenceType: "buyback_funding"/);
assert.match(service, /type: "cash_in"/);
assert.match(
  service,
  /expectedCash: sql`coalesce\(\$\{shifts\.expectedCash\}, 0\) \+ \$\{buybackFundingAmount\} - \$\{cashPayout\}`/,
);
assert.match(service, /entryType: "deposit_in"/);
assert.match(service, /direction: "credit"/);
assert.match(service, /lockCustomerDepositBalance/);
assert.match(
  service,
  /idempotencyKey: `buyback:\$\{payload\.idempotencyKey\}:deposit_in`/,
);
assert.match(service, /movementType: "buyback" as const/);
assert.doesNotMatch(
  service,
  /Kas shift tidak mencukupi untuk payout Cash Buyback/,
);

// Closing shift recomputes expected cash from append-only cash movements, so Buyback cash_out is included once.
assert.match(shiftClosing, /summarizeCashMovements\(movementRows\)/);
assert.match(cashReconciliation, /if \(movement\.type === "cash_out"\)/);
assert.match(
  cashReconciliation,
  /summary\.expectedCash =[\s\S]*summary\.cashOut/,
);

// Admin cash reporting separates automatic Buyback funding from manual cash-in and payout.
assert.match(cashContracts, /buybackCashFunding: number/);
assert.match(cashContracts, /buybackCashPayouts: number/);
assert.match(cashQueries, /referenceType} = 'buyback_funding'/);
assert.match(cashQueries, /referenceType} = 'buyback'/);
assert.match(
  cashQueries,
  /not in \('customer_deposit_withdrawal', 'buyback', \$\{TRADE_IN_PAYOUT_REFERENCE\}\)/,
);
assert.match(cashQueries, /buybackNumber: buybacks\.buybackNumber/);
assert.match(cashPage, /Dana Tambahan Buyback/);
assert.match(cashPage, /Payout Buyback/);

// Inventory report recognizes Buyback as stock-in everywhere.
assert.match(reportContracts, /\| "buyback";/);
assert.match(reportContracts, /value: "buyback", label: "Buyback masuk"/);
const stockInBuybackOccurrences =
  reportQueries.match(/'migration_opening', 'buyback', 'transfer_in'/g)
    ?.length ?? 0;
assert.ok(
  stockInBuybackOccurrences >= 2,
  "Buyback wajib dihitung sebagai stock-in pada summary dan trend.",
);
assert.match(stockPage, /buyback: "Buyback masuk"/);
assert.match(reportExport, /buyback: "Buyback masuk"/);

// General financial report separates Buyback funding/payout from manual cash movement.
assert.match(reportContracts, /buybackCashFunding: number/);
assert.match(reportContracts, /buybackCashPayouts: number/);
assert.match(reportQueries, /buybackCashFunding:/);
assert.match(reportQueries, /buybackCashPayouts:/);
assert.match(reportQueries, /buybackCashFunding \+/);
assert.match(reportQueries, /buybackCashPayouts -/);

// Payout is recorded at intake. The result photo is uploaded at processing completion.
assert.match(workspace, /3\. Payout ke Customer/);
assert.match(workspace, /Simpan ke Dana Titip/);
assert.match(processingWorkspace, /name="resultImage"/);
assert.match(processingWorkspace, /<ResultImageInput/);
assert.match(processingAction, /storeImageFile\(\{/);

console.log("BB3-A Buyback cash/deposit/inventory integration contracts: OK");
