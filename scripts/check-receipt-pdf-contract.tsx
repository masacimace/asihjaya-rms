/**
 * Receipt PDF regression test (A4 / A5 and pre-printed A5 vendor paper).
 *
 * Run: npm run check:receipt-pdf
 *      npm run check:receipt-pdf -- --keep-output
 *
 * The production receipt renderer uses `next/font/local`, which Next.js
 * rewrites during compilation. It cannot be executed directly under `tsx`.
 * Register a test-only module hook BEFORE dynamically importing the renderer.
 * The stub affects only the brand font class in this test, never production.
 *
 * This test DOES render real HTML/CSS with Chromium and checks PDF geometry.
 * Its brand font is substituted, so physical-print/font visual QA is still
 * required before releasing a new vendor-paper template.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";

import { chromium, type Browser, type Page } from "playwright";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  RECEIPT_DOCUMENT_PROFILE_A4_LANDSCAPE_V1,
  RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
  receiptDocumentProfiles,
  type ReceiptDocumentProfileId,
} from "@/features/sales/documents/receipt-document-profiles";
import {
  RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN,
  RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY,
  RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN_FRONT_ONLY,
  RECEIPT_CERTIFICATE_RENDER_MODE_VENDOR_STATIC_ARTWORK,
  type ReceiptCertificateRenderMode,
} from "@/features/sales/documents/receipt-certificate-render-modes";
import { receiptCertificateSampleData } from "@/features/sales/documents/receipt-certificate-sample-data";
import { validateReceiptPdfBuffer } from "@/features/sales/documents/receipt-pdf-contract";
import { waitForReceiptPrintReady } from "@/features/sales/documents/receipt-certificate-print-ready";
import {
  EPSON_L3251_PRINT_PROFILE_A4_V1,
  RECEIPT_PRINT_PROFILE_A5_V1,
  buildReceiptDocumentPayloadV2,
} from "@/lib/hardware/job-payload-contracts-v2";
import type { ReceiptCertificateData } from "@/features/sales/documents/receipt-certificate";

const KEEP_OUTPUT = process.argv.includes("--keep-output");
const FRONT_CSS = "src/features/sales/documents/receipt-certificate-front-client.css";
const BACK_CSS = "src/features/sales/documents/receipt-certificate-back-client.css";
const OVERLAY_CSS = "src/features/sales/documents/receipt-certificate-overlay-client.css";
const FRONT_SELECTOR = 'article[data-aj-receipt-page="front"]';
const VENDOR_PAYMENT_LABELS = [
  "Dana Titip",
  "Gunakan Saldo",
  "Harga Item",
  "Total Pembayaran",
];
const MM_TO_PX = 96 / 25.4;
const POSITION_TOLERANCE_PX = 0.6 * MM_TO_PX;

// Vendor paper v2.8: provisional physical-stock offsets from real UAT photos.
// These offsets are intentional for preprinted_overlay only, not for artwork
// or full-design modes. Confirm final millimetres with a ruler on paper.
const PHOTO_SIZE_MM = 28.4;
const PHOTO_X_MM = 2.4;
const PHOTO_Y_MM = 0.4;
const QR_X_MM = 1;
const QR_Y_MM = 0.9;
const TOTAL_AMOUNT_X_MM = 4;
const TOTAL_AMOUNT_Y_MM = 2;
const TOTAL_AMOUNT_FONT_SIZE_PT = 12.25;
const HEADER_INVOICE_Y_MM = 3.2;
const HEADER_VALUES_Y_MM = 3.9;

function getExecutablePath() {
  const configured = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  if (configured) return configured;
  if (process.platform === "linux" && fs.existsSync("/usr/bin/chromium")) {
    return "/usr/bin/chromium";
  }
  return undefined;
}

function readCss(relativePath: string) {
  const filePath = path.resolve(relativePath);
  assert.ok(fs.existsSync(filePath), `CSS receipt tidak ditemukan: ${filePath}`);
  return fs.readFileSync(filePath, "utf8");
}

// App layout imports client CSS globally. Include it here in exactly the same
// cascade order, otherwise rendering the component alone misses vendor layout.
const clientCss = [FRONT_CSS, BACK_CSS, OVERLAY_CSS].map(readCss).join("\n");

function installNextFontTestStub() {
  const source =
    'export default function localFont() { return { className: "aj-test-brand-font" }; }';
  const stubUrl = `data:text/javascript,${encodeURIComponent(source)}`;

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "next/font/local") {
        return { url: stubUrl, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

type RenderComponent =
  typeof import("@/features/sales/documents/receipt-certificate-html")["ReceiptCertificateHtmlDocument"];

function buildHtml(
  Component: RenderComponent,
  input: {
    data: ReceiptCertificateData;
    documentProfileId: ReceiptDocumentProfileId;
    renderMode: ReceiptCertificateRenderMode;
  },
) {
  const markup = renderToStaticMarkup(createElement(Component, input));
  return [
    "<!doctype html>",
    '<html lang="id"><head><meta charset="utf-8">',
    '<title>Receipt PDF Contract</title>',
    `<style id="aj-client-receipt-css">${clientCss}</style>`,
    `</head><body>${markup}</body></html>`,
  ].join("");
}

function buildSingleItemFixture(): ReceiptCertificateData {
  const data = structuredClone(receiptCertificateSampleData);
  data.items = data.items.slice(0, 1);
  assert.ok(data.items[0]);
  data.sale.subtotalAmount = data.items[0].listPriceAmount;
  data.sale.discountAmount = "0";
  data.sale.totalAmount = data.items[0].finalPriceAmount;
  data.customerDeposit.usedAmount = "0";
  data.customerDeposit.inAmount = "0";
  data.customerDeposit.externalPaymentDueAmount = data.items[0].finalPriceAmount;
  return data;
}

function buildDiscountedMultiItemFixture(): ReceiptCertificateData {
  const data = structuredClone(receiptCertificateSampleData);
  assert.ok(data.items.length > 1, "Fixture perlu lebih dari satu item.");
  // 7,185,000 subtotal - 500 discount + 20,000 labor + 5,000 adjustment =
  // 7,209,500 total, then deposit used 500,000 and deposit in 250,000.
  data.items[0]!.discountAmount = "500";
  data.items[0]!.finalPriceAmount = "3684500";
  data.items[1]!.finalPriceAmount = "2175000";
  data.items[1]!.snapshot.laborAmount = "20000";
  data.sale.discountAmount = "500";
  data.sale.additionalFeeAmount = "25000";
  data.sale.totalAmount = "7209500";
  data.customerDeposit.externalPaymentDueAmount = "6959500";
  return data;
}

function checkProductPurity(Component: RenderComponent) {
  const cases = [
    { purityPercent: "75.000", expected: "75%" },
    { purityPercent: "68.125", expected: "68,125%" },
    { purityPercent: null, expected: "-" },
  ];
  const documentKinds = [undefined, "sale", "buyback"] as const;
  const modes = [
    RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN,
    RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN_FRONT_ONLY,
    RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY,
  ] as const;

  for (const documentKind of documentKinds) {
    for (const renderMode of modes) {
      for (const { purityPercent, expected } of cases) {
        const data = buildSingleItemFixture();
        data.documentKind = documentKind;
        data.items[0]!.snapshot.purityPercent = purityPercent;
        data.items[0]!.snapshot.exchangePurityPercent = "375.000";
        const html = buildHtml(Component, {
          data,
          documentProfileId: RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
          renderMode,
        });
        const values = Array.from(html.matchAll(
          /<div class="aj-kadar aj-dynamic-print">([^<]*)<\/div>/g,
        ), (match) => match[1]);
        assert.deepEqual(values, [expected],
          `${documentKind ?? "default sale"}/${renderMode}: Kadar harus memakai kadar produk dari snapshot transaksi, termasuk saat kosong.`);
      }
    }
  }
}

function normalizeText(value: string | null | undefined) {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function checkTradeInReceipt(Component: RenderComponent) {
  for (const usedAmount of ["0", "1000000"]) {
    const data = buildSingleItemFixture();
    data.items[0]!.listPriceAmount = "5000000";
    data.items[0]!.finalPriceAmount = "5000000";
    data.sale.subtotalAmount = "5000000";
    data.sale.totalAmount = "5000000";
    data.customerDeposit.usedAmount = usedAmount;
    data.customerDeposit.externalPaymentDueAmount = String(5_000_000 - Number(usedAmount));
    const template = data.payments[0]!;
    data.payments = [
      { ...template, method: "trade_in", amount: "2000000" },
      { ...template, method: "cash", amount: String(3_000_000 - Number(usedAmount)) },
    ];
    for (const renderMode of [
      RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN,
      RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN_FRONT_ONLY,
      RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY,
    ] as const) {
      const html = buildHtml(Component, { data, documentProfileId: RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1, renderMode });
      for (const expression of [
        /class="aj-price aj-dynamic-print">([^<]*)</,
        /class="aj-total-detail-row aj-total-row-external">[\s\S]*?<strong class="aj-dynamic-print">([^<]*)</,
        /class="aj-total-amount aj-dynamic-print">([^<]*)</,
      ]) {
        assert.equal(normalizeText(expression.exec(html)?.[1]), formatRupiah("5000000"),
          `${renderMode}: Nota Tukar Tambah harus menampilkan nominal penuh, termasuk saat memakai saldo.`);
      }
    }
  }

  const data = buildSingleItemFixture();
  const payment = data.payments[0]!;
  data.sale.totalAmount = "1149500";
  data.payments = [{
    ...payment, method: "trade_in", amount: "1149500", metadata: { tradeInValueAmount: 1_495_003 },
  }];
  const documentProfileId = RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1;
  const full = buildHtml(Component, { data, documentProfileId, renderMode: RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN });
  assert.match(full, /Nilai Tukar Tambah<\/span><strong>[^<]*1\.495\.003/);
  assert.match(full, /Selisih dibayar tunai<\/span><strong>[^<]*345\.503/);
  const overlay = buildHtml(Component, { data, documentProfileId, renderMode: RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY });
  assert.doesNotMatch(overlay, /Selisih dibayar tunai/);
}

function formatRupiah(value: string | number) {
  return normalizeText(new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(Number(value)));
}

type PaymentRow = { label: string; amount: string };

type PaymentGeometry = {
  card: { x: number; y: number; width: number; height: number };
  rows: Array<{ label: string; labelY: number; valueY: number }>;
  label: { top: number; bottom: number };
  amount: { left: number; top: number; bottom: number };
};

type MediaGeometry = { x: number; y: number; width: number; height: number };

type ProductPhotoStyle = {
  loaded: boolean;
  naturalWidth: number;
  naturalHeight: number;
  fit: string;
  position: string;
  radius: string;
  border: string;
  shadow: string;
};

/**
 * Read DOM values using Playwright's locator APIs instead of evaluate/evaluateAll.
 *
 * In a tsx runtime, serializing inline callbacks can leak `__name` into the
 * browser; serialized arrow-function strings can also return `undefined`
 * instead of the expected data. Both failure modes are avoided here.
 *
 * Fail explicitly on missing DOM nodes/rectangles. Never replace unexpected
 * values with empty arrays, because that would hide actual layout regressions.
 */
async function requireBoundingBox(
  locator: ReturnType<Page["locator"]>,
  description: string,
): Promise<MediaGeometry> {
  assert.equal(await locator.count(), 1,
    `${description}: expected exactly one element.`);
  const rectangle = await locator.boundingBox();
  assert.ok(rectangle, `${description}: element has no measurable rectangle.`);
  for (const coordinate of [rectangle.x, rectangle.y, rectangle.width, rectangle.height]) {
    assert.ok(Number.isFinite(coordinate),
      `${description}: non-finite bounding-box coordinate.`);
  }
  return rectangle;
}

function firstFrontPage(page: Page) {
  return page.locator(FRONT_SELECTOR).first();
}

function paymentRowLocator(page: Page) {
  return firstFrontPage(page).locator(".aj-total-card .aj-total-detail-row");
}

async function readPaymentRows(page: Page): Promise<PaymentRow[]> {
  const locator = paymentRowLocator(page);
  const count = await locator.count();
  assert.ok(count > 0,
    "Payment rows were not rendered. Inspect the receipt HTML/CSS before checking amounts.");

  const rows: PaymentRow[] = [];
  for (let index = 0; index < count; index += 1) {
    const row = locator.nth(index);
    const labelLocator = row.locator("span");
    const amountLocator = row.locator("strong");
    assert.equal(await labelLocator.count(), 1,
      `Payment row ${index + 1}: label is missing or duplicated.`);
    assert.equal(await amountLocator.count(), 1,
      `Payment row ${index + 1}: amount is missing or duplicated.`);
    const [label, amount] = await Promise.all([
      labelLocator.textContent(),
      amountLocator.textContent(),
    ]);
    rows.push({ label: normalizeText(label), amount: normalizeText(amount) });
  }
  return rows;
}

async function readPaymentGeometry(page: Page): Promise<PaymentGeometry> {
  const card = firstFrontPage(page).locator(".aj-total-card");
  const cardBox = await requireBoundingBox(card, "Payment card");
  const rowLocator = paymentRowLocator(page);
  const count = await rowLocator.count();
  assert.ok(count > 0, "Payment geometry: no rows found.");
  const rows: PaymentGeometry["rows"] = [];

  for (let index = 0; index < count; index += 1) {
    const row = rowLocator.nth(index);
    const [labelBox, valueBox, label] = await Promise.all([
      requireBoundingBox(row.locator("span"), `Payment row ${index + 1} label`),
      requireBoundingBox(row.locator("strong"), `Payment row ${index + 1} amount`),
      row.locator("span").textContent(),
    ]);
    rows.push({
      label: normalizeText(label),
      labelY: labelBox.y + labelBox.height / 2,
      valueY: valueBox.y + valueBox.height / 2,
    });
  }

  const [totalLabel, totalAmount] = await Promise.all([
    requireBoundingBox(card.locator(".aj-total-label"), "TOTAL ITEM label"),
    requireBoundingBox(card.locator(".aj-total-amount"), "TOTAL ITEM amount"),
  ]);
  return {
    card: cardBox,
    rows,
    label: { top: totalLabel.y, bottom: totalLabel.y + totalLabel.height },
    amount: {
      left: totalAmount.x,
      top: totalAmount.y,
      bottom: totalAmount.y + totalAmount.height,
    },
  };
}

type HeaderMetadataRow = {
  label: string;
  value: string;
  labelBox: MediaGeometry;
  valueBox: MediaGeometry;
};

const VENDOR_HEADER_LABELS = [
  "No. Order :",
  "Item :",
  "Tanggal :",
  "Sales :",
  "Outlet :",
] as const;

async function readHeaderMetadata(page: Page): Promise<HeaderMetadataRow[]> {
  const rows = firstFrontPage(page).locator(".aj-certificate-card .aj-summary-row");
  assert.equal(await rows.count(), VENDOR_HEADER_LABELS.length,
    "Vendor header must contain exactly five fixed metadata rows.");
  const result: HeaderMetadataRow[] = [];
  for (let index = 0; index < VENDOR_HEADER_LABELS.length; index += 1) {
    const row = rows.nth(index);
    const label = row.locator(".aj-static-artwork");
    const value = row.locator(".aj-dynamic-print");
    const [labelText, valueText, labelBox, valueBox] = await Promise.all([
      label.textContent(),
      value.textContent(),
      requireBoundingBox(label, `Header row ${index + 1} label`),
      requireBoundingBox(value, `Header row ${index + 1} value`),
    ]);
    assert.equal(normalizeText(labelText), VENDOR_HEADER_LABELS[index],
      `Header label ${index + 1} differs from physical vendor-paper wording.`);
    result.push({
      label: normalizeText(labelText),
      value: normalizeText(valueText),
      labelBox,
      valueBox,
    });
  }
  return result;
}

function verticalCenter(box: MediaGeometry) {
  return box.y + box.height / 2;
}

async function checkHeaderMetadataOverlay(
  browser: Browser,
  Component: RenderComponent,
) {
  const profile = RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1;
  const longInvoice = buildSingleItemFixture();
  longInvoice.sale.invoiceNumber = "AJ-TOKO-BG-20261006-D91E4AA6";
  longInvoice.outlet.name = "Pasar Bantar Gebang";
  const shortInvoice = structuredClone(longInvoice);
  shortInvoice.sale.invoiceNumber = "AJ-BG-1";

  const vendor = await withRenderPage(browser, Component, profile,
    RECEIPT_CERTIFICATE_RENDER_MODE_VENDOR_STATIC_ARTWORK, longInvoice,
    readHeaderMetadata);
  const overlay = await withRenderPage(browser, Component, profile,
    RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY, longInvoice,
    readHeaderMetadata);
  const short = await withRenderPage(browser, Component, profile,
    RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY, shortInvoice,
    readHeaderMetadata);

  assert.equal(overlay[0]?.value, longInvoice.sale.invoiceNumber,
    "Invoice number was truncated/changed in overlay data.");
  assert.equal(short[0]?.value, shortInvoice.sale.invoiceNumber,
    "Short invoice number changed in overlay data.");
  for (let index = 0; index < overlay.length; index += 1) {
    const vendorRow = vendor[index]!;
    const actualRow = overlay[index]!;
    const shortRow = short[index]!;
    // Exact same five tracks, despite invoice/brand/date differences.
    approx(actualRow.labelBox.x, vendorRow.labelBox.x,
      `Header ${actualRow.label}: vendor/overlay X`);
    approx(verticalCenter(actualRow.labelBox), verticalCenter(vendorRow.labelBox),
      `Header ${actualRow.label}: vendor/overlay label Y`);
    approx(actualRow.valueBox.x, vendorRow.valueBox.x,
      `Header ${actualRow.label}: vendor/overlay value X`);
    const headerOffsetMm = index === 0 ? HEADER_INVOICE_Y_MM : HEADER_VALUES_Y_MM;
    approx(actualRow.valueBox.y,
      vendorRow.valueBox.y + headerOffsetMm * MM_TO_PX,
      `Header ${actualRow.label}: physical stock value Y offset`);
    if (index > 0) {
      // Values use a 2.65mm line box; labels use an approximately 4.12mm
      // line box. Compare the FIRST value line to the vendor label, not the
      // entire span center (Outlet wraps to two lines in this fixture).
      const firstValueLineCenter = actualRow.valueBox.y +
        Math.min(actualRow.valueBox.height, 2.65 * MM_TO_PX) / 2;
      approx(firstValueLineCenter, verticalCenter(vendorRow.labelBox) + HEADER_VALUES_Y_MM * MM_TO_PX,
        `Header ${actualRow.label}: first value line against preprinted label`);
      if (index === 4) {
        approx(actualRow.valueBox.height, 5.3 * MM_TO_PX,
          "Header Outlet: expected exactly two 2.65mm lines");
      }
      approx(actualRow.valueBox.y, shortRow.valueBox.y,
        `Header ${actualRow.label}: shorter invoice must not shift row`);
    }
  }
  // The three-line invoice may start close to the No. Order label after
  // physical-stock calibration; it must still finish before Item.
  const first = overlay[0]!.valueBox;
  const second = overlay[1]!.valueBox;
  assert.ok(first.y <= overlay[0]!.labelBox.y + 0.5 * MM_TO_PX,
    "No. Order first line starts too low relative to its vendor label.");
  const invoiceHeightMm = first.height / MM_TO_PX;
  assert.ok(invoiceHeightMm >= 7.75 && invoiceHeightMm <= 8.2,
    `Normal POS invoice must wrap into exactly three lines; got ${invoiceHeightMm.toFixed(2)}mm.`);
  assert.ok(first.y + first.height <= second.y + 0.3 * MM_TO_PX,
    "No. Order text collides with the fixed Item amount; inspect invoice wrap/font sizing.");

  const labelPitchMm = (verticalCenter(vendor[4]!.labelBox) -
    verticalCenter(vendor[0]!.labelBox)) / (4 * MM_TO_PX);
  assert.ok(Math.abs(labelPitchMm - 5.55) <= 0.2,
    `Header vendor-paper pitch should be 5.55mm, got ${labelPitchMm.toFixed(2)}mm.`);

  await withRenderPage(browser, Component, profile,
    RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN, longInvoice,
    async (page) => {
      const digital = await readHeaderMetadata(page);
      assert.equal(digital[0]?.value, longInvoice.sale.invoiceNumber,
        "Full-design receipt must preserve complete invoice data.");
    });
}

async function readMediaSlotGeometry(page: Page, selector: string): Promise<MediaGeometry> {
  return requireBoundingBox(firstFrontPage(page).locator(selector),
    `Vendor media slot (${selector})`);
}

async function withRenderPage<T>(
  browser: Browser,
  Component: RenderComponent,
  documentProfileId: ReceiptDocumentProfileId,
  renderMode: ReceiptCertificateRenderMode,
  data: ReceiptCertificateData,
  fn: (page: Page) => Promise<T>,
): Promise<T> {
  const page = await browser.newPage({
    viewport: receiptDocumentProfiles[documentProfileId].viewport,
    deviceScaleFactor: 1,
  });
  try {
    await page.route("https://receipt-assets.test/media/**", (route) => {
      if (new URL(route.request().url()).pathname === "/media/unreadable-photo.webp") {
        return route.fulfill({ contentType: "image/webp", body: "invalid photo data" });
      }
      return route.fulfill({ status: 404 });
    });
    await page.route("https://receipt-assets.test/logo/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      assert.match(pathname, /^\/logo\/[a-zA-Z0-9/_.-]+\.(png|svg)$/);
      await route.fulfill({
        contentType: pathname.endsWith(".svg") ? "image/svg+xml" : "image/png",
        body: fs.readFileSync(path.join("public", pathname)),
      });
    });
    await page.emulateMedia({ media: "print" });
    const html = buildHtml(Component, { data, documentProfileId, renderMode })
      .replace("<head>", '<head><base href="https://receipt-assets.test/">');
    await page.setContent(html, {
      waitUntil: "load",
    });
    await waitForReceiptPrintReady(page);
    return await fn(page);
  } finally {
    await page.close();
  }
}

async function checkPrintReadiness(browser: Browser) {
  const page = await browser.newPage();
  let releaseImage!: () => void;
  let releaseFont!: () => void;
  let releaseBackground!: () => void;
  const imageGate = new Promise<void>((resolve) => { releaseImage = resolve; });
  const fontGate = new Promise<void>((resolve) => { releaseFont = resolve; });
  const backgroundGate = new Promise<void>((resolve) => { releaseBackground = resolve; });
  try {
    await page.route("https://receipt-ready.test/**", async (route) => {
      const url = route.request().url();
      if (url.endsWith("/font.ttf")) {
        await fontGate;
        await route.fulfill({ contentType: "font/ttf",
          body: fs.readFileSync("src/features/sales/documents/fonts/benguiat-bold.ttf") });
      } else if (url.endsWith("/photo.svg")) {
        await imageGate;
        await route.fulfill({ contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="gold"/></svg>' });
      } else {
        await backgroundGate;
        await route.fulfill({ body: "ok" });
      }
    });
    await page.emulateMedia({ media: "print" });
    const imageRequested = page.waitForRequest("https://receipt-ready.test/photo.svg");
    const fontRequested = page.waitForRequest("https://receipt-ready.test/font.ttf");
    await page.setContent(`<html><head><base href="https://receipt-ready.test/">
      <style>@font-face {font-family: ReadyFont;src:url('/font.ttf')} body {font-family:ReadyFont}</style>
      </head><body><div data-aj-receipt-stage="true">Nota <img src="/photo.svg" loading="lazy"></div>
      <script>fetch('/background')</script></body></html>`, { waitUntil: "domcontentloaded" });
    let ready = false;
    const readiness = waitForReceiptPrintReady(page).then(() => { ready = true; });
    await Promise.all([imageRequested, fontRequested]);
    assert.equal(ready, false, "PDF must wait for delayed photo and font.");
    releaseImage();
    await page.waitForFunction("document.images[0].naturalWidth === 40");
    assert.equal(ready, false, "Photo alone must not bypass font readiness.");
    releaseFont();
    await readiness;
    assert.equal(ready, true, "Unrelated background requests must not delay PDF readiness.");
    releaseBackground();
    await page.setContent('<div data-aj-receipt-stage="true"><img alt="QR nota" src="data:image/png;base64,broken"></div>');
    await assert.rejects(waitForReceiptPrintReady(page), /decode|decoded|EncodingError/i,
      "An unreadable QR must still fail before printing.");
    await page.setContent('<div data-aj-receipt-stage="true" style="font-family:BrokenFont">Nota</div><style>@font-face {font-family:BrokenFont;src:url(data:font/ttf;base64,broken)}</style>');
    await assert.rejects(waitForReceiptPrintReady(page), /Font nota gagal/);
    await page.setContent("<p>Halaman error</p>");
    await assert.rejects(waitForReceiptPrintReady(page), /Halaman nota belum tersedia/);
  } finally {
    releaseImage(); releaseFont(); releaseBackground();
    await page.close();
  }
}

async function checkLaborSummary(
  browser: Browser,
  Component: RenderComponent,
  outputDir: string,
) {
  const data = structuredClone(receiptCertificateSampleData);
  data.items[0]!.snapshot.itemDisplayName = "GELANG KRC OVAL KB HATI MPAD K.SAM 1X MULUS 6K/300";
  data.items[0]!.snapshot.masterProductName = "Gelang Keroncong 6K";
  data.items[0]!.snapshot.laborAmount = "50000";
  data.items[0]!.finalPriceAmount = "3735000";
  data.items[1]!.snapshot.laborAmount = "0";
  delete data.items[2]!.snapshot.laborAmount;
  data.sale.additionalFeeAmount = "50000";
  data.sale.totalAmount = "7235000";
  data.customerDeposit.externalPaymentDueAmount = "6985000";
  data.payments[0]!.amount = "6985000";

  for (const [profile, mode] of [
    [RECEIPT_DOCUMENT_PROFILE_A4_LANDSCAPE_V1, RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN],
    [RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1, RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN],
    [RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1, RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN_FRONT_ONLY],
    [RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1, RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY],
  ] as const) {
    await withRenderPage(browser, Component, profile, mode, data, async (page) => {
      const fronts = page.locator(FRONT_SELECTOR);
      assert.equal(await fronts.count(), data.items.length);
      const first = fronts.first();
      const labor = first.locator(".aj-product-labor");
      assert.equal(await labor.count(), 1);
      assert.equal(normalizeText(await labor.textContent()), `Ongkos: ${formatRupiah("50000")}`);
      const categoryBox = await requireBoundingBox(first.locator(".aj-product-meta:not(.aj-product-labor)"), "Product category");
      const laborBox = await requireBoundingBox(labor, "Product labor summary");
      const copyBox = await requireBoundingBox(first.locator(".aj-product-copy"), "Product copy");
      assert.ok(laborBox.y >= categoryBox.y + categoryBox.height - 0.5, "Ongkos harus berada di bawah kategori.");
      assert.ok(Math.abs(laborBox.x - categoryBox.x) <= 0.5, "Ongkos harus rata kiri dengan kategori.");
      assert.ok(laborBox.x + laborBox.width <= copyBox.x + copyBox.width + 0.5 &&
        laborBox.y + laborBox.height <= copyBox.y + copyBox.height + 0.5,
        "Ringkasan ongkos tidak boleh keluar dari kolom PRODUCT.");
      for (const index of [1, 2]) {
        const copy = fronts.nth(index).locator(".aj-product-copy");
        assert.equal(await copy.locator(".aj-product-labor").count(), 0,
          "Ongkos nol atau snapshot lama tanpa ongkos harus menyembunyikan seluruh baris.");
        assert.ok(!(await copy.textContent())?.includes("Ongkos:"));
      }
      for (const [index, item] of data.items.entries()) {
        const front = fronts.nth(index);
        assert.equal(normalizeText(await front.locator(".aj-price").textContent()), formatRupiah(item.listPriceAmount));
        assert.equal(normalizeText(await front.locator(".aj-total-breakdown .aj-total-detail-row").first().locator("strong").textContent()),
          formatRupiah(item.listPriceAmount), "Harga Item harus tetap harga asli meskipun ada ongkos.");
        assert.equal(normalizeText(await front.locator(".aj-total-row-external strong").textContent()), formatRupiah("6985000"));
        assert.equal(normalizeText(await front.locator(".aj-total-amount").textContent()), formatRupiah("6985000"),
          "Ringkasan ongkos hanya menampilkan biaya yang sudah dihitung; total tidak boleh bertambah lagi.");
      }
      if (KEEP_OUTPUT) {
        await first.locator(".aj-products-card").screenshot({ path: path.join(outputDir, `${profile}-${mode}-labor.png`) });
      }
    });
  }
  for (const laborAmount of ["", null, undefined, "-1", "invalid"]) {
    const empty = buildSingleItemFixture();
    empty.items[0]!.snapshot.laborAmount = laborAmount;
    const html = buildHtml(Component, {
      data: empty, documentProfileId: RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
      renderMode: RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN,
    });
    assert.doesNotMatch(html, /<div class="[^"]*aj-product-labor/);
  }
  const artwork = buildHtml(Component, {
    data, documentProfileId: RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
    renderMode: RECEIPT_CERTIFICATE_RENDER_MODE_VENDOR_STATIC_ARTWORK,
  });
  assert.doesNotMatch(artwork, /<div class="[^"]*aj-product-labor/);
}

async function checkProductPhotos(
  browser: Browser,
  Component: RenderComponent,
  outputDir: string,
) {
  const dimensions = [[600, 300], [300, 600], [400, 400]] as const;
  const data = structuredClone(receiptCertificateSampleData);
  assert.equal(data.items.length, dimensions.length);
  for (const [index, item] of data.items.entries()) {
    item.snapshot.imageKey = `receipt-photo-${index}.svg`;
  }
  data.items[0]!.currentItemImageKey = "receipt-photo-2.svg";
  data.items[1]!.snapshot.imageKey = "missing.svg";
  data.items[1]!.currentItemImageKey = "receipt-photo-1.svg";
  const cases = [
    [RECEIPT_DOCUMENT_PROFILE_A4_LANDSCAPE_V1, RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN],
    [RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1, RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN],
    [RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1, RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN_FRONT_ONLY],
    [RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1, RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY],
  ] as const;

  for (const [documentProfileId, renderMode] of cases) {
    const page = await browser.newPage({
      viewport: receiptDocumentProfiles[documentProfileId].viewport,
      deviceScaleFactor: 1,
    });
    try {
      await page.route("https://receipt-photo.test/**", async (route) => {
        const match = /\/media\/receipt-photo-(\d)\.svg$/.exec(route.request().url());
        const size = match ? dimensions[Number(match[1])] : undefined;
        if (!size) return route.fulfill({ status: 404 });
        const [width, height] = size;
        await route.fulfill({
          contentType: "image/svg+xml",
          body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#faf7ef"/><rect x="8" y="8" width="${width - 16}" height="${height - 16}" fill="none" stroke="#a87324" stroke-width="16"/><ellipse cx="${width / 2}" cy="${height / 2}" rx="${width * 0.36}" ry="${height * 0.36}" fill="none" stroke="#a87324" stroke-width="24"/></svg>`,
        });
      });
      await page.emulateMedia({ media: "print" });
      const html = buildHtml(Component, { data, documentProfileId, renderMode })
        .replace("<head>", '<head><base href="https://receipt-photo.test/">');
      await page.setContent(html, { waitUntil: "load" });
      const photos = page.locator(`${FRONT_SELECTOR} .aj-thumb img`);
      assert.equal(await photos.count(), dimensions.length);
      await page.waitForFunction(`document.querySelectorAll('.aj-thumb img[hidden]').length === 0`);
      if (KEEP_OUTPUT) {
        await firstFrontPage(page).locator(".aj-products-card").screenshot({
          path: path.join(outputDir, `${documentProfileId}-${renderMode}-photo.png`),
        });
      }
      const styles = await page.evaluate<ProductPhotoStyle[]>(String.raw`
        Array.from(document.querySelectorAll('article[data-aj-receipt-page="front"] .aj-thumb img')).map(function(img) {
          const slotStyle = getComputedStyle(img.parentElement);
          const imageStyle = getComputedStyle(img);
          return {
            loaded: img.complete && img.naturalWidth > 0,
            naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
            fit: imageStyle.objectFit, position: imageStyle.objectPosition,
            radius: slotStyle.borderRadius, border: slotStyle.borderWidth,
            shadow: slotStyle.boxShadow,
          };
        })
      `);
      for (const [index, [width, height]] of dimensions.entries()) {
        const photo = photos.nth(index);
        const prefix = `${documentProfileId}/${renderMode}/photo ${index + 1}`;
        assert.equal(await photo.getAttribute("src"), `/media/receipt-photo-${index}.svg`);
        const style = styles[index];
        assert.ok(style, `${prefix}: computed style harus tersedia.`);
        assert.ok(style.loaded, `${prefix}: gambar harus benar-benar dimuat.`);
        assert.equal(style.naturalWidth, width);
        assert.equal(style.naturalHeight, height);
        assert.equal(style.fit, "cover", `${prefix}: foto harus memenuhi kotak dengan crop proporsional.`);
        assert.equal(style.position, "50% 50%", `${prefix}: foto harus di tengah slot.`);
        assert.equal(style.radius, "0px", `${prefix}: sudut foto tidak boleh dipotong.`);
        assert.equal(style.border, "0px", `${prefix}: foto tidak memakai border tambahan.`);
        assert.equal(style.shadow, "none", `${prefix}: foto tidak memakai bayangan.`);
        const imageBox = await requireBoundingBox(photo, `${prefix} image`);
        const slotBox = await requireBoundingBox(photo.locator(".."), `${prefix} slot`);
        assert.ok(Math.abs(imageBox.width - imageBox.height) <= 0.5,
          `${prefix}: aspect ratio foto harus 1:1 untuk semua orientasi sumber.`);
        assert.ok(Math.abs(slotBox.width - slotBox.height) <= 0.5,
          `${prefix}: slot foto harus tetap persegi.`);
        assert.ok(imageBox.width <= slotBox.width + 0.5 && imageBox.height <= slotBox.height + 0.5,
          `${prefix}: gambar tidak boleh melampaui slot.`);
        if (KEEP_OUTPUT) {
          await photo.screenshot({
            path: path.join(outputDir, `${documentProfileId}-${renderMode}-photo-${index + 1}.png`),
          });
        }
      }
    } finally {
      await page.close();
    }
  }
}

async function checkMissingProductPhotos(browser: Browser, Component: RenderComponent) {
  const data = structuredClone(receiptCertificateSampleData);
  data.items[0]!.snapshot.imageKey = "missing-photo.webp";
  data.items[0]!.currentItemImageKey = "unreadable-photo.webp";
  await withRenderPage(
    browser,
    Component,
    RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
    RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY,
    data,
    async (page) => {
      assert.equal(await page.locator(`${FRONT_SELECTOR} .aj-thumb-fallback:visible`).count(), data.items.length);
      assert.equal(await page.locator(`${FRONT_SELECTOR} .aj-thumb img:visible`).count(), 0);
      assert.equal(await page.locator(".aj-qr-box img:visible").count(), data.items.length);
      assert.ok((await page.pdf({ preferCSSPageSize: true })).subarray(0, 5).equals(Buffer.from("%PDF-")));
    },
  );
}

async function renderPdfAndCheck(
  browser: Browser,
  Component: RenderComponent,
  documentProfileId: ReceiptDocumentProfileId,
  renderMode: ReceiptCertificateRenderMode,
  data: ReceiptCertificateData,
  expectedPageCount: number,
  outputDir: string,
) {
  return withRenderPage(browser, Component, documentProfileId, renderMode, data,
    async (page) => {
      if (renderMode !== RECEIPT_CERTIFICATE_RENDER_MODE_VENDOR_STATIC_ARTWORK) {
        const fronts = page.locator(FRONT_SELECTOR);
        assert.equal(await fronts.count(), data.items.length);
        for (const [index, item] of data.items.entries()) {
          const front = fronts.nth(index);
          assert.equal(normalizeText(await front.locator(".aj-price").textContent()),
            formatRupiah(item.listPriceAmount),
            `${documentProfileId}/${renderMode}: HARGA item ${index + 1} harus harga dasar sebelum diskon, ongkos, dan penyesuaian.`);
          assert.equal(normalizeText(await front.locator(".aj-total-breakdown .aj-total-detail-row").first().locator("strong").textContent()),
            formatRupiah(item.listPriceAmount),
            `${documentProfileId}/${renderMode}: Harga Item pada ringkasan harus sama dengan harga asli item ${index + 1}.`);
          const expectedPayment = formatRupiah(data.customerDeposit.externalPaymentDueAmount);
          assert.equal(normalizeText(await front.locator(".aj-total-row-external strong").textContent()),
            expectedPayment, "Total Pembayaran harus mencakup seluruh transaksi dan Dana Titip/saldo.");
          assert.equal(normalizeText(await front.locator(".aj-total-amount").textContent()),
            expectedPayment, "TOTAL ITEM harus sama dengan total pembayaran seluruh transaksi.");
        }
      }
      const pdf = await page.pdf({
        printBackground: true,
        preferCSSPageSize: true,
        margin: { top: "0mm", right: "0mm", bottom: "0mm", left: "0mm" },
      });
      const contract = validateReceiptPdfBuffer(pdf, receiptDocumentProfiles[documentProfileId]);
      assert.equal(contract.pageCount, expectedPageCount,
        `${documentProfileId}/${renderMode}: jumlah halaman tidak sesuai.`);
      assert.ok(pdf.length > 10_000, `${documentProfileId}/${renderMode}: PDF terlalu kecil.`);
      if (KEEP_OUTPUT) {
        const filename = `${documentProfileId}-${renderMode}.pdf`;
        fs.writeFileSync(path.join(outputDir, filename), pdf);
      }
      return contract;
    });
}

function approx(actual: number, expected: number, description: string) {
  assert.ok(Math.abs(actual - expected) <= POSITION_TOLERANCE_PX,
    `${description}: berbeda ${(Math.abs(actual - expected) / MM_TO_PX).toFixed(2)} mm`);
}

async function checkPaymentOverlay(
  browser: Browser,
  Component: RenderComponent,
  data: ReceiptCertificateData,
) {
  const profile = RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1;
  const artwork = await withRenderPage(browser, Component, profile,
    RECEIPT_CERTIFICATE_RENDER_MODE_VENDOR_STATIC_ARTWORK, data,
    async (page) => {
      const rows = await readPaymentRows(page);
      assert.deepEqual(rows.map((row) => row.label), VENDOR_PAYMENT_LABELS);
      return {
        payment: await readPaymentGeometry(page),
        qr: await readMediaSlotGeometry(page, ".aj-qr-box"),
        photo: await readMediaSlotGeometry(page, ".aj-thumb"),
      };
    });

  await withRenderPage(browser, Component, profile,
    RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY, data,
    async (page) => {
      const rows = await readPaymentRows(page);
      assert.deepEqual(rows.map((row) => row.label), VENDOR_PAYMENT_LABELS,
        "Overlay harus mempunyai tepat empat baris tanpa Diskon Item/Total Order.");
      assert.equal(normalizeText(rows[2]?.amount), formatRupiah(data.items[0]!.listPriceAmount),
        "Harga Item overlay harus harga asli sebelum diskon, ongkos, dan penyesuaian.");
      assert.equal(normalizeText(rows[3]?.amount),
        formatRupiah(data.customerDeposit.externalPaymentDueAmount),
        "Total Pembayaran harus mengambil nilai backend.");
      assert.equal(await page.locator(FRONT_SELECTOR).count(), data.items.length,
        "Overlay perlu satu halaman per item.");

      const overlay = await readPaymentGeometry(page);
      approx(overlay.card.x, artwork.payment.card.x, "Posisi X card vendor/overlay");
      approx(overlay.card.y, artwork.payment.card.y, "Posisi Y card vendor/overlay");
      assert.equal(overlay.rows.length, 4);
      assert.equal(artwork.payment.rows.length, 4);
      for (let index = 0; index < 4; index += 1) {
        const row = overlay.rows[index]!;
        const vendorRow = artwork.payment.rows[index]!;
        assert.equal(row.label, vendorRow.label);
        approx(row.valueY, vendorRow.labelY,
          `Posisi nominal ${row.label} terhadap label vendor`);
      }

      assert.ok(overlay.amount.top >= artwork.payment.label.bottom - POSITION_TOLERANCE_PX,
        "Nominal besar menimpa label TOTAL ITEM pada kertas vendor.");
      assert.ok(overlay.amount.bottom <= overlay.card.y + overlay.card.height + POSITION_TOLERANCE_PX,
        "Nominal besar keluar dari card pembayaran.");

      approx(overlay.amount.left,
        artwork.payment.amount.left + TOTAL_AMOUNT_X_MM * MM_TO_PX,
        "TOTAL ITEM: physical paper amount X offset");
      approx(overlay.amount.top,
        artwork.payment.amount.top + TOTAL_AMOUNT_Y_MM * MM_TO_PX,
        "TOTAL ITEM: physical paper amount Y offset");
      const totalAmountFontSizePx = Number.parseFloat(await page.evaluate(
        String.raw`getComputedStyle(document.querySelector('article[data-aj-receipt-page="front"] .aj-total-amount')).fontSize`,
      ));
      assert.ok(Number.isFinite(totalAmountFontSizePx) &&
        Math.abs(totalAmountFontSizePx - TOTAL_AMOUNT_FONT_SIZE_PT * 96 / 72) < 0.2,
        "TOTAL ITEM overlay font size must match the 12.25pt physical-stock contract.");

      const qrSlot = await readMediaSlotGeometry(page, ".aj-qr-box");
      approx(qrSlot.x, artwork.qr.x + QR_X_MM * MM_TO_PX, "Posisi X QR vendor/overlay");
      approx(qrSlot.y, artwork.qr.y + QR_Y_MM * MM_TO_PX, "Posisi Y QR vendor/overlay");
      approx(qrSlot.width, artwork.qr.width, "Lebar QR vendor/overlay");
      approx(qrSlot.height, artwork.qr.height, "Tinggi QR vendor/overlay");
      const photoSlot = await readMediaSlotGeometry(page, ".aj-thumb");
      // The 28.4mm photo grows around its grid-centered position; compare
      // centers rather than the top-left corners of unequal-sized boxes.
      approx(photoSlot.x + photoSlot.width / 2,
        artwork.photo.x + artwork.photo.width / 2 + PHOTO_X_MM * MM_TO_PX,
        "Posisi center X foto vendor/overlay");
      approx(photoSlot.y + photoSlot.height / 2,
        artwork.photo.y + artwork.photo.height / 2 + PHOTO_Y_MM * MM_TO_PX,
        "Posisi center Y foto vendor/overlay");
      approx(photoSlot.width, PHOTO_SIZE_MM * MM_TO_PX,
        "Lebar foto overlay harus 28.4mm");
      approx(photoSlot.height, PHOTO_SIZE_MM * MM_TO_PX,
        "Tinggi foto overlay harus 28.4mm");
      const photo = firstFrontPage(page).locator(".aj-thumb");
      assert.equal(await photo.count(), 1, "Photo slot is missing or duplicated.");
      // Evaluate only a plain CSS expression, never a callback arrow function.
      // In Node/tsx, callback serialization previously caused __name errors.
      const photoPadding = await page.evaluate(
        String.raw`getComputedStyle(document.querySelector('article[data-aj-receipt-page="front"] .aj-thumb')).padding`,
      );
      assert.equal(photoPadding, "0px", "Slot foto preprinted harus mempertahankan ukuran tanpa padding tambahan.");

      // Keep only PRODUCT name/meta away from the enlarged vendor-paper photo.
      // The front-design baseline is 0.7mm; overlay adds 1.5mm inside its own column.
      const productCopyPaddingLeft = Number.parseFloat(await page.evaluate(
        String.raw`getComputedStyle(document.querySelector('article[data-aj-receipt-page="front"] .aj-product-body .aj-product-copy')).paddingLeft`,
      ));
      approx(productCopyPaddingLeft, 2.2 * MM_TO_PX,
        "Overlay PRODUCT summary must have 2.2mm left padding.");

      const qr = firstFrontPage(page).locator(".aj-qr-box img");
      assert.equal(await qr.count(), 1, "QR dinamis harus ada pada overlay.");
      const qrBox = await requireBoundingBox(qr, "QR image");
      const qrFit = await page.evaluate(
        String.raw`getComputedStyle(document.querySelector('article[data-aj-receipt-page="front"] .aj-qr-box img')).objectFit`,
      );
      assert.equal(qrFit, "contain", "Quiet zone QR harus dipertahankan.");
      assert.ok(qrBox.width > 0 && qrBox.height > 0,
        "QR image must have nonzero dimensions.");
    });

  await withRenderPage(browser, Component, profile,
    RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN, data,
    async (page) => {
      const rows = await readPaymentRows(page);
      assert.ok(rows.some((row) => row.label === "Diskon Item"),
        "Full design harus tetap menampilkan Diskon Item.");
      assert.ok(rows.some((row) => row.label === "Total Order"),
        "Full design multi-item harus tetap menampilkan Total Order.");
      assert.equal(normalizeText(rows.find((row) => row.label === "Harga Item")?.amount),
        formatRupiah(data.items[0]!.listPriceAmount),
        "Harga Item digital harus mempertahankan listPriceAmount.");
    });
}

async function checkSingleItemOverlay(
  browser: Browser,
  Component: RenderComponent,
) {
  const data = buildSingleItemFixture();
  await withRenderPage(browser, Component, RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
    RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY, data,
    async (page) => {
      const rows = await readPaymentRows(page);
      assert.deepEqual(rows.map((row) => row.label), VENDOR_PAYMENT_LABELS,
        "Overlay single-item tanpa diskon juga harus tepat empat baris.");
      assert.equal(await page.locator(FRONT_SELECTOR).count(), 1);
      assert.equal(normalizeText(rows[2]?.amount), formatRupiah(data.items[0]!.listPriceAmount));
      assert.equal(normalizeText(rows[3]?.amount),
        formatRupiah(data.customerDeposit.externalPaymentDueAmount));
    });
}

function checkHardwarePayload() {
  const id = "8ad038f7-d346-4bd4-8f96-f3fd5c01af70";
  const base = {
    saleId: id,
    invoiceNumber: "AJ-TEST-0001",
    requestSource: "check.receipt-pdf-contract",
    reprint: false,
    requestedAt: new Date("2026-07-17T00:00:00.000Z"),
  };
  // Explicit profile keeps the test deterministic regardless of the outlet's
  // local RECEIPT_DOCUMENT_PROFILE_ID setting.
  const a4 = buildReceiptDocumentPayloadV2({
    ...base,
    documentProfileId: RECEIPT_DOCUMENT_PROFILE_A4_LANDSCAPE_V1,
  });
  assert.equal(a4.printProfileId, EPSON_L3251_PRINT_PROFILE_A4_V1);
  assert.equal(a4.download.path, `/api/sales/${id}/receipt-certificate?profile=receipt_a4_landscape_v1`);

  const a5 = buildReceiptDocumentPayloadV2({
    ...base,
    documentProfileId: RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
    renderMode: RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY,
  });
  assert.equal(a5.printProfileId, RECEIPT_PRINT_PROFILE_A5_V1);
  assert.equal(a5.metadata.renderMode, RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY);
  assert.equal(a5.download.path,
    `/api/sales/${id}/receipt-certificate?profile=receipt_a5_landscape_v1&mode=preprinted_overlay`);
  const front = buildReceiptDocumentPayloadV2({
    ...base, documentProfileId: RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
    renderMode: RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN_FRONT_ONLY,
  });
  assert.equal(front.printProfileId, RECEIPT_PRINT_PROFILE_A5_V1);
  assert.equal(front.metadata.renderMode, RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN_FRONT_ONLY);
  assert.equal(front.download.path,
    `/api/sales/${id}/receipt-certificate?profile=receipt_a5_landscape_v1&mode=full_design_front_only`);
}

async function main() {
  checkHardwarePayload();
  installNextFontTestStub();
  // Crucial: no static runtime import of the renderer above this line.
  const { ReceiptCertificateHtmlDocument } = await import(
    "@/features/sales/documents/receipt-certificate-html"
  );
  checkProductPurity(ReceiptCertificateHtmlDocument);
  checkTradeInReceipt(ReceiptCertificateHtmlDocument);
  const data = buildDiscountedMultiItemFixture();
  const outputDir = KEEP_OUTPUT
    ? path.resolve(".data/receipt-contract-output")
    : fs.mkdtempSync(path.join(os.tmpdir(), "ajrms-receipt-contract-"));
  fs.mkdirSync(outputDir, { recursive: true });

  let browser: Browser | undefined;
  try {
    try {
      browser = await chromium.launch({
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
        executablePath: getExecutablePath(),
        headless: true,
      });
    } catch (error) {
      throw new Error(
        "Chromium Playwright belum dapat dijalankan. Pastikan sudah menjalankan `npx playwright install chromium` atau atur PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.",
        { cause: error },
      );
    }

    assert.ok(browser, "Playwright Chromium belum dibuat.");
    const totalItems = data.items.length;
    await renderPdfAndCheck(browser, ReceiptCertificateHtmlDocument,
      RECEIPT_DOCUMENT_PROFILE_A4_LANDSCAPE_V1,
      RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN,
      data, totalItems + 1, outputDir);
    await renderPdfAndCheck(browser, ReceiptCertificateHtmlDocument,
      RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
      RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN,
      data, totalItems + 1, outputDir);
    await renderPdfAndCheck(browser, ReceiptCertificateHtmlDocument,
      RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
      RECEIPT_CERTIFICATE_RENDER_MODE_VENDOR_STATIC_ARTWORK,
      data, 2, outputDir);
    await renderPdfAndCheck(browser, ReceiptCertificateHtmlDocument,
      RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
      RECEIPT_CERTIFICATE_RENDER_MODE_FULL_DESIGN_FRONT_ONLY,
      data, totalItems, outputDir);
    await renderPdfAndCheck(browser, ReceiptCertificateHtmlDocument,
      RECEIPT_DOCUMENT_PROFILE_A5_LANDSCAPE_V1,
      RECEIPT_CERTIFICATE_RENDER_MODE_PREPRINTED_OVERLAY,
      data, totalItems, outputDir);
    await checkPrintReadiness(browser);
    await checkPaymentOverlay(browser, ReceiptCertificateHtmlDocument, data);
    await checkSingleItemOverlay(browser, ReceiptCertificateHtmlDocument);
    await checkHeaderMetadataOverlay(browser, ReceiptCertificateHtmlDocument);
    await checkProductPhotos(browser, ReceiptCertificateHtmlDocument, outputDir);
    await checkMissingProductPhotos(browser, ReceiptCertificateHtmlDocument);
    await checkLaborSummary(browser, ReceiptCertificateHtmlDocument, outputDir);

    console.log("PASS: Sale/Buyback Kadar uses product purity, including decimals and missing snapshots, across receipt modes.");
    console.log("PASS: Trade-in receipts retain full HARGA, Total Pembayaran and TOTAL ITEM in every print mode.");
    console.log("PASS: Ongkos appears below the category only for items with positive historical labor, without changing prices or totals.");
    console.log("PASS: HARGA and Harga Item use each item's base price in every mode; payment totals cover the full transaction, discounts, fees and customer deposits.");
    console.log("PASS: PDF A4/A5 landscape & mode page counts.");
    console.log("PASS: Missing product photos show a placeholder, recovered photos load, and the PDF still requires a valid QR and fonts.");
    console.log("PASS: A5 overlay exactly 4 payment rows; discount/multi-item unchanged in full_design.");
    console.log("PASS: Vendor label/overlay nominal alignment and TOTAL ITEM collision guard.");
    console.log("PASS: QR/photo vendor slot geometry, QR quiet zone, and A5 hardware payload contract.");
    console.log("PASS: Landscape, portrait and square source photos fill a centered square crop without frames in full-design and overlay modes.");
    console.log("PASS: Fixed vendor header rows, 3-line invoice clearance, and stable item/date/sales/outlet positions.");
    console.log("NOTE: Font brand di-stub khusus test; verifikasi visual/scan/print fisik tetap diperlukan.");
    if (KEEP_OUTPUT) console.log(`PDF tersedia di: ${outputDir}`);
  } finally {
    await browser?.close();
    if (!KEEP_OUTPUT) fs.rmSync(outputDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
