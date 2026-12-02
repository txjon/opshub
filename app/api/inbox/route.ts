import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getActiveCompany } from "@/lib/company";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { loadHouse, houseFor } from "@/lib/house";

export const dynamic = "force-dynamic";

// GET  /api/inbox → { count, sections } for the sidebar: count = the House
//      badge (every flag on the viewer's Action list), sections = flags per
//      department (Intake, Projects, The Studio, Production, Releases,
//      Billing). ONE source with The House and the 9am email
//      (lib/action-list, cached a minute in lib/house).
// POST /api/inbox { key, note } → clears one item as handled (proof revisions;
//      vendor flags resolve on the assignment, briefs on hpd_last_seen_at)
export async function GET() {
  try {
    const sb = await createClient();
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return NextResponse.json({ count: 0, sections: null });
    const { data: prof } = await sb.from("profiles").select("role, is_god, page_access").eq("id", user.id).maybeSingle();
    const company = await getActiveCompany();
    const db = createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
    const { list } = await loadHouse(db, company);
    const p = prof as any;
    const view = houseFor(list, { role: p?.role, isGod: p?.is_god === true, pageAccess: p?.page_access });
    return NextResponse.json({ count: view.total, sections: Object.fromEntries(view.depts.map(d => [d.key, d.count])) });
  } catch (e: any) {
    console.error("[inbox]", e?.message || e);
    return NextResponse.json({ count: 0, sections: null });
  }
}

export async function POST(req: NextRequest) {
  try {
    const sb = await createClient();
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const body = await req.json().catch(() => ({}));
    const key = String(body.key || "");
    if (!/^proof:[0-9a-f-]{36}$/.test(key)) return NextResponse.json({ error: "Only proof revisions clear here" }, { status: 400 });
    const company = await getActiveCompany();
    const { error } = await sb.from("inbox_cleared").upsert(
      { company_id: company.id, key, cleared_by: user.email || null, note: body.note ? String(body.note).slice(0, 500) : null, cleared_at: new Date().toISOString() },
      { onConflict: "company_id,key" },
    );
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}
