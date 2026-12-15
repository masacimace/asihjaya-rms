import { NextResponse } from "next/server";

import { getCurrentAuth, hasPermission } from "@/lib/auth/session";
import { getGoldReference } from "@/server/integrations/gold-reference/emas-api";

export const runtime = "nodejs";

export async function GET() {
  const auth = await getCurrentAuth();

  if (!auth) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  if (!hasPermission(auth, "admin.access")) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }

  return NextResponse.json(await getGoldReference(), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
