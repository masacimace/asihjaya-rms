import type { ReceiptCertificateData } from "./receipt-certificate";

export function getReceiptItemPhotoKeys(item: ReceiptCertificateData["items"][number]) {
  const originalKey = item.snapshot.imageKey?.trim() || item.snapshot.productImageKey?.trim();
  const keys = [originalKey, item.currentItemImageKey?.trim()];
  return Array.from(new Set(keys.filter((key): key is string => Boolean(key))));
}

export function collectReceiptMediaKeys(data: ReceiptCertificateData) {
  return Array.from(new Set(data.items.flatMap(getReceiptItemPhotoKeys)));
}

// The HTML preview and the PDF renderer can both start this work. Reuse the
// same promise on each slot so a second call waits for the same image decode.
export const LOAD_RECEIPT_PRODUCT_PHOTOS = String.raw`Promise.all(Array.from(
  document.querySelectorAll('[data-aj-receipt-product-photo]'),
  (image) => image.ajPhotoReady ??= (async () => {
    const sources = JSON.parse(image.dataset.ajReceiptProductPhoto);
    for (const source of sources) {
      let timer;
      try {
        image.src = source;
        await Promise.race([
          image.decode(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Foto produk tidak bisa dimuat.')), 3500);
          }),
        ]);
        if (image.naturalWidth && image.naturalHeight) {
          image.nextElementSibling.hidden = true;
          image.hidden = false;
          return;
        }
      } catch {
        // Try the next photo of this item and keep the placeholder if none loads.
      } finally {
        clearTimeout(timer);
      }
      image.removeAttribute('src');
    }
  })(),
))`;
