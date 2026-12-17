import { redirect } from "next/navigation";
import { godGate } from "@/lib/god";

// FOG God Mode — internal drop analytics for Forward Observations Group,
// built from their full order-export history (tools/fog-godmode pipeline).
// The dashboard itself is a self-contained page served by /api/fog-analytics;
// this route just frames it inside the app shell. is_god only (middleware
// enforces the same; this is defense-in-depth at the page).

export const dynamic = "force-dynamic";

export default async function FogAnalyticsPage() {
  const gate = await godGate();
  if (gate !== "ok") redirect(gate === "signed_out" ? "/login" : "/house");

  return (
    <iframe
      src="/api/fog-analytics"
      title="FOG God Mode"
      style={{ display: "block", width: "100%", height: "calc(100vh - 0px)", border: 0, background: "#101109" }}
    />
  );
}
