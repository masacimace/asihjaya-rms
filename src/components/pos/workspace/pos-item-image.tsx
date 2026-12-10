"use client";

import { Camera, Gem } from "lucide-react";
import { useState } from "react";

import { ImageLightbox } from "@/components/media/image-lightbox";
import type { PosAvailableItem } from "@/features/pos/contracts";
import {
  getPosItemBackground,
  getPosItemImageUrl,
} from "@/features/pos/catalog-state";
import { cn } from "@/lib/utils";

type PosItemImageProps = {
  item: PosAvailableItem;
  alt: string;
  className?: string;
  iconClassName?: string;
  showCatalogBadge?: boolean;
  onTakePhoto?: (item: PosAvailableItem) => void;
  compactPhotoButton?: boolean;
};

export function PosItemImage({
  item,
  alt,
  className,
  iconClassName,
  showCatalogBadge = false,
  onTakePhoto,
  compactPhotoButton = false,
}: PosItemImageProps) {
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const imageUrl = getPosItemImageUrl(item);
  const shouldShowImage = Boolean(imageUrl) && imageUrl !== failedImageUrl;
  const usesCatalogPhoto = false;

  if (!shouldShowImage || !imageUrl) {
    return (
      <div
        className={cn(
          "relative overflow-hidden",
          getPosItemBackground(item),
          className,
        )}
      >
        <div className="grid size-full place-items-center">
          {onTakePhoto ? (
            <button
              type="button"
              aria-label={`Ambil foto ${item.productName} (${item.sku})`}
              title="Ambil Foto"
              onClick={() => onTakePhoto(item)}
              className={cn(
                "inline-flex min-h-10 min-w-10 items-center justify-center gap-1.5 rounded-xl bg-white px-2.5 text-xs font-semibold text-[var(--accent)] shadow-sm hover:bg-[var(--accent-soft)]",
                compactPhotoButton && "px-0",
              )}
            >
              <Camera className={compactPhotoButton ? "size-5" : "size-4"} aria-hidden="true" />
              {compactPhotoButton ? null : "Ambil Foto"}
            </button>
          ) : (
            <Gem
              className={cn(
                "text-[var(--accent)] transition-transform group-hover:scale-105",
                iconClassName,
              )}
              strokeWidth={1.25}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <ImageLightbox
      src={imageUrl}
      alt={alt}
      caption={alt}
      triggerClassName={cn("overflow-hidden bg-neutral-100", className)}
    >
      {/* Foto produk disajikan melalui route media internal yang dilindungi sesi. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={imageUrl}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => setFailedImageUrl(imageUrl)}
        className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
      />

      {showCatalogBadge && usesCatalogPhoto ? (
        <span className="absolute bottom-3 left-3 rounded-full bg-white/90 px-2 py-1 text-[10px] font-medium text-neutral-600 backdrop-blur">
          Foto katalog
        </span>
      ) : null}
    </ImageLightbox>
  );
}
