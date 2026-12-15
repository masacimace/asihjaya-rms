import { LoaderCircle, WifiOff } from "lucide-react";

import type { GoldReferenceResult } from "@/server/integrations/gold-reference/emas-api";

const statusLabels = {
  loading: "Memuat referensi harga emas…",
  not_configured: "Integrasi belum diaktifkan",
  unavailable: "Referensi sementara tidak tersedia",
};

export function GoldReferenceStatus({
  status,
}: {
  status: Exclude<GoldReferenceResult["status"], "ready"> | "loading";
}) {
  return (
    <div
      role="status"
      className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--muted)]"
    >
      {status === "loading" ? (
        <LoaderCircle
          aria-hidden="true"
          className="size-4 motion-safe:animate-spin"
        />
      ) : (
        <WifiOff aria-hidden="true" className="size-4" />
      )}
      {statusLabels[status]}
    </div>
  );
}
