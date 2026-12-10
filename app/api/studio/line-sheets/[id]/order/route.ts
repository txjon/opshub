import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { studioUser, lineSheetInCompany } from "@/lib/studio-access";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { orderDraft, createPlannerOrder } from "@/lib/planner-order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PLANNER → ORDER (Dec 3 2026). The logic is lib/planner-order.
// GET  ?cards=a,b → the order screen's draft: per card, a suggested product
//                   name, its picture + folder files, and whether other cards
//                   still use the folder.
// POST { cards: [{ id, name, files: [driveId] }], release? } → a NEW intake job.
//   release = the release the order was started from: its lines win when a
//   card sits on more than one (lib/planner-order releaseLines).
const admin = () => createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

async function guard(id: string) {
  const supabase = await createClient();
  if (!(await studioUser(supabase))) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  if (!(await lineSheetInCompany(admin(), id))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return null;
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const denied = await guard(params.id); if (denied) return denied;
  const ids = (req.nextUrl.searchParams.get("cards") || "").split(",").filter(Boolean);
  return NextResponse.json({ cards: await orderDraft(admin(), params.id, ids, req.nextUrl.searchParams.get("release")) });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const denied = await guard(params.id); if (denied) return denied;
  const b = await req.json().catch(() => ({} as any));
  const picks = (Array.isArray(b.cards) ? b.cards : []).map((c: any) => ({
    id: String(c?.id || ""), name: String(c?.name || ""), files: (Array.isArray(c?.files) ? c.files : []).map(String),
  }));
  const r = await createPlannerOrder(admin(), params.id, picks, typeof b.release === "string" ? b.release : null);
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true, ...r });
}
