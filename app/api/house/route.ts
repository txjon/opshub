import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { getActiveCompany } from "@/lib/company";
import { loadHouse, houseFor, ownerOf } from "@/lib/house";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// THE HOUSE (lib/house): GET → { rows, onHold, depts, total, kpis, me }.
// ?fresh=1 skips the minute cache (the page's refresh).
export async function GET(req: NextRequest) {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const { data: prof } = await sb.from("profiles").select("full_name, role, is_god, page_access").eq("id", user.id).maybeSingle();
  const company = await getActiveCompany();
  const db = createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  try {
    const { list, kpis } = await loadHouse(db, company, req.nextUrl.searchParams.get("fresh") === "1");
    const p = prof as any;
    const view = houseFor(list, { role: p?.role, isGod: p?.is_god === true, pageAccess: p?.page_access });
    return NextResponse.json({ rows: view.list.rows, onHold: view.list.onHold, depts: view.depts, total: view.total, kpis, me: ownerOf(p?.full_name) });
  } catch (e: any) {
    console.error("[house]", e?.message || e);
    return NextResponse.json({ error: e?.message || "The House couldn't load" }, { status: 500 });
  }
}
