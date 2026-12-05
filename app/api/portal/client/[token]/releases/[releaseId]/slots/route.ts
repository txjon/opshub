import { NextRequest, NextResponse } from "next/server";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { hubClientLookup } from "@/lib/hub-client";
import { addSlot, removeSlot, patchSlot, isSlotOpFail } from "@/lib/release-slot-ops";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { logPlannerEvent } from "@/lib/planner-events";
import { releaseItemCandidates } from "@/lib/release-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Client-hub slot ops — thin wrapper over lib/release-slot-ops (the ONE
// implementation, shared with the internal /api/drops slots route).
// GET    → his catalog for this release's picker: { rerunItems } (lib/release-catalog)
// POST   → add a line ({ briefId, lineId } | { briefId } | { itemId } |
//          { itemId, rerun: true } | { variantOf, name, note }); building only for clients.
// DELETE → ?slotId= remove while building.
// PATCH  → { slotId, qtys } after close (Corey's step 5), or
//          { slotId, format, retail } while building.
// A Planner card in or out is logged for the client digest
// (lib/planner-events), unless it's HPD on the client's link.

function admin() {
  return createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

async function owned(token: string, releaseId: string) {
  const db = admin();
  const { data: client } = await hubClientLookup(db, token, "id, portal_features");
  if (!client) return null;
  if (!Array.isArray((client as any).portal_features) || !(client as any).portal_features.includes("releases")) return null;
  const { data: release } = await db.from("releases").select("id, client_id, status, company_id, title").eq("id", releaseId).single();
  if (!release || (release as any).client_id !== client.id) return null;
  return { db, release: release as any };
}

export async function GET(_req: NextRequest, { params }: { params: { token: string; releaseId: string } }) {
  try {
    const ctx = await owned(params.token, params.releaseId);
    if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const { data: mine } = await ctx.db.from("release_slots").select("item_id").eq("release_id", ctx.release.id);
    const { rerunItems } = await releaseItemCandidates(ctx.db, ctx.release.client_id, new Set(((mine || []) as any[]).map(s => s.item_id).filter(Boolean)));
    return NextResponse.json({ rerunItems });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}

async function isStaff() {
  try { const { data: { user } } = await (await createServerClient()).auth.getUser(); return !!user; } catch { return false; }
}
// the Planner card a slot holds (null = not a card lane)
async function cardOf(db: any, releaseId: string, slotId: string): Promise<{ id: string; sheet_id: string } | null> {
  const { data } = await db.from("release_slots").select("line_sheet_items(id, sheet_id)").eq("id", slotId).eq("release_id", releaseId).maybeSingle();
  return (data as any)?.line_sheet_items || null;
}

export async function POST(req: NextRequest, { params }: { params: { token: string; releaseId: string } }) {
  try {
    const ctx = await owned(params.token, params.releaseId);
    if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const body = await req.json().catch(() => ({}));
    const out = await addSlot(ctx.db, ctx.release, body, "client");
    if (isSlotOpFail(out)) return NextResponse.json({ error: out.error }, { status: out.status });
    if (body.cardId && !(await isStaff())) {
      const card = await cardOf(ctx.db, ctx.release.id, out.slotId);
      if (card) await logPlannerEvent(ctx.db, { sheet_id: card.sheet_id, item_id: card.id, kind: "release_add", release_id: ctx.release.id, release_title: ctx.release.title || null });
    }
    return NextResponse.json({ success: true, slotId: out.slotId });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { token: string; releaseId: string } }) {
  try {
    const ctx = await owned(params.token, params.releaseId);
    if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const slotId = req.nextUrl.searchParams.get("slotId") || "";
    const card = await cardOf(ctx.db, ctx.release.id, slotId);   // read before it's gone
    const out = await removeSlot(ctx.db, ctx.release, slotId, "client");
    if (isSlotOpFail(out)) return NextResponse.json({ error: out.error }, { status: out.status });
    if (card && !(await isStaff())) await logPlannerEvent(ctx.db, { sheet_id: card.sheet_id, item_id: card.id, kind: "release_remove", release_id: ctx.release.id, release_title: ctx.release.title || null });
    return NextResponse.json({ success: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: { token: string; releaseId: string } }) {
  try {
    const ctx = await owned(params.token, params.releaseId);
    if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const body = await req.json().catch(() => ({}));
    const out = await patchSlot(ctx.db, ctx.release, body, "client");
    if (isSlotOpFail(out)) return NextResponse.json({ error: out.error }, { status: out.status });
    return NextResponse.json({ success: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}
