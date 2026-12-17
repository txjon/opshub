import { NextResponse } from "next/server";
import { godGate } from "@/lib/god";
import { FOG_DASHBOARD_HTML } from "./dashboard-html.generated";

// Serves the FOG God Mode dashboard (built by tools/fog-godmode) as a full
// HTML document for the /fog-analytics iframe. Internal only: is_god,
// same as the page (lib/god).
// The HTML ships as a generated TS string so it bundles without fs tracing.

export const dynamic = "force-dynamic";
// Next 14 caches fetches forever in a GET-only force-dynamic route; this
// route must always read live data.
export const fetchCache = "force-no-store";

export async function GET() {
  const gate = await godGate();
  if (gate === "signed_out") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (gate !== "ok") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  return new NextResponse(FOG_DASHBOARD_HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
    },
  });
}
