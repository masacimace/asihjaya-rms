"use client";

import { X } from "lucide-react";
import { useState, useTransition } from "react";

import { repairPosProductItemPhotoAction } from "@/app/actions/product-items";
import { SingleImageInput } from "@/components/media/single-image-input";
import type { PosAvailableItem } from "@/features/pos/contracts";

export function PosItemPhotoDialog({
  item,
  onClose,
  onSaved,
}: {
  item: PosAvailableItem;
  onClose: () => void;
  onSaved: (imageKey: string) => void;
}) {
  const [hasImage, setHasImage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/40 p-3 sm:p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-item-photo-title"
        className="max-h-[calc(100dvh-1.5rem)] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-4 shadow-xl sm:p-5"
      >
        <header className="mb-4 flex items-start justify-between gap-4 border-b border-[var(--border)] pb-4">
          <div className="min-w-0">
            <h2 id="pos-item-photo-title" className="font-semibold text-neutral-950">
              {item.productName}
            </h2>
            <p className="mt-1 text-xs text-[var(--muted)]">SKU {item.sku}</p>
          </div>
          <button
            type="button"
            aria-label="Tutup foto item"
            disabled={isSaving}
            onClick={onClose}
            className="grid size-10 shrink-0 place-items-center rounded-xl text-neutral-600 hover:bg-neutral-100 disabled:opacity-50"
          >
            <X className="size-5" />
          </button>
        </header>

        <form onSubmit={(event) => {
          event.preventDefault();
          if (!hasImage || isSaving) return;

          const formData = new FormData(event.currentTarget);
          setError(null);
          startSaving(async () => {
            try {
              const result = await repairPosProductItemPhotoAction(item.id, formData);
              if (result.status === "error") {
                setError(result.message);
                return;
              }
              onSaved(result.imageKey);
            } catch {
              setError("Foto item gagal disimpan. Silakan coba lagi.");
            }
          });
        }}>
          <SingleImageInput
            label="Foto item fisik"
            description="Periksa foto sebelum menyimpan ke SKU ini."
            autoOpenCamera
            disabled={isSaving}
            onStateChange={({ hasImage }) => {
              setHasImage(hasImage);
              setError(null);
            }}
          />
          {error ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p> : null}

          <div className="mt-5 flex justify-end border-t border-[var(--border)] pt-4">
            <button
              type="submit"
              disabled={!hasImage || isSaving}
              className="min-h-11 rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {isSaving ? "Menyimpan…" : "Simpan Foto"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
