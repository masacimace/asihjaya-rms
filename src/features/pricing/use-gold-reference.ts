"use client";

import { useEffect, useState } from "react";

import type { GoldReferenceResult } from "@/server/integrations/gold-reference/emas-api";

export function useGoldReference() {
  const [result, setResult] = useState<GoldReferenceResult | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    async function loadReference() {
      try {
        const response = await fetch("/api/admin/gold-reference", {
          signal: controller.signal,
        });

        if (!response.ok) throw new Error("GOLD_REFERENCE_REQUEST_FAILED");

        const payload: GoldReferenceResult = await response.json();
        if (!controller.signal.aborted) setResult(payload);
      } catch {
        if (!controller.signal.aborted) setResult({ status: "unavailable" });
      }
    }

    void loadReference();
    return () => controller.abort();
  }, []);

  return result;
}
