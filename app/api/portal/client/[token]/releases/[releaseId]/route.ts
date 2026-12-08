import { NextRequest, NextResponse } from "next/server";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { isCardSlot, isOpenSlot, briefApproved } from "@/lib/release-lanes";
import { hubClientLookup } from "@/lib/hub-client";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { logPlannerEvent } from "@/lib/planner-events";
import { unansweredOptions, settleOptionsAtFinal } from "@/lib/release-slot-ops";
import { plannerLink, releaseMailLines, mailDay } from "@/lib/release-mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PATCH → rename / redate / mark Final (building→ready, gate: every slot's
//         idea approved + at least one slot). Final emails the store build
//         (lib/internal-mail release_final); a rename or new date on a Final
//         release is logged like any change after Final (release_changes).
// DELETE → remove a still-building release.

function admin() {
  return createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}
async function owned(token: string, releaseId: string) {
  const db = admin();
  const { data: client } = await hubClientLookup(db, token, "id, name, portal_features");
  if (!client) return null;
  if (!Array.isArray((client as any).portal_features) || !(client as any).portal_features.includes("releases")) return null;
  const { data: release } = await db.from("releases").select("*").eq("id", releaseId).single();
  if (!release || (release as any).client_id !== client.id) return null;
  return { db, client, release };
}

export async function PATCH(req: NextRequest, { params }: { params: { token: string; releaseId: string } }) {
  try {
    const ctx = await owned(params.token, params.releaseId);
    if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const { db, client, release } = ctx;
    const body = await req.json().catch(() => ({}));
    const updates: Record<string, any> = {};

    if (typeof body.title === "string" && body.title.trim()) updates.title = body.title.trim().slice(0, 120);
    if (body.target_live_date !== undefined) {
      updates.target_live_date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.target_live_date || "")) ? body.target_live_date : null;
    }
    // the window closes (optional): never before it opens
    if (body.window_close_date !== undefined) {
      const v = /^\d{4}-\d{2}-\d{2}$/.test(String(body.window_close_date || "")) ? String(body.window_close_date) : null;
      const opens = updates.target_live_date !== undefined ? updates.target_live_date : (release as any).target_live_date;
      if (v && opens && v < opens) return NextResponse.json({ error: "It can't close before it opens" }, { status: 400 });
      updates.window_close_date = v;
    }
    if (["preorder", "stock"].includes(body.model)) updates.model = body.model;

    let settle: Awaited<ReturnType<typeof unansweredOptions>> = [];
    if (body.submit === true) {
      if ((release as any).status !== "building") return NextResponse.json({ error: "Already submitted" }, { status: 409 });
      const { data: slots } = await db.from("release_slots")
        .select("id, item_id, line_id, art_briefs(state), line_sheet_items(client_verdict, dropped)").eq("release_id", (release as any).id);
      if (!(slots || []).length) return NextResponse.json({ error: "Add at least one item first" }, { status: 400 });
      // a board card (mig 217) is ready when it's As is; a Change is still art in progress
      // an open spot is never ready: it has nothing in it yet
      // a design's options he never answered don't hold it back: going Final
      // passes them (lib/release-slot-ops unansweredOptions)
      settle = await unansweredOptions(db, (release as any).id);
      const settling = new Set(settle.map(o => o.slotId));
      const unready = (slots || []).filter((s: any) => !s.item_id && !settling.has(s.id) && (isOpenSlot(s) ? true : isCardSlot(s) ? s.line_sheet_items?.client_verdict !== "asis" || !!s.line_sheet_items?.dropped : !briefApproved(s.art_briefs?.state))).length;
      if (unready > 0) return NextResponse.json({ error: `${unready} line${unready === 1 ? "" : "s"} still need${unready === 1 ? "s" : ""} an approved design first` }, { status: 400 });
      updates.status = "ready";
      updates.status_timestamps = { ...((release as any).status_timestamps || {}), ready: new Date().toISOString() };
    }

    if (!Object.keys(updates).length) return NextResponse.json({ success: true, unchanged: true });
    updates.updated_at = new Date().toISOString();
    const { error } = await db.from("releases").update(updates).eq("id", (release as any).id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (updates.status === "ready" && settle.length) await settleOptionsAtFinal(db, (release as any).id, settle);

    // already Final: a new name or date is a change the store has to follow
    if ((release as any).status === "ready") {
      const r = release as any, log: string[] = [];
      if (updates.title && updates.title !== r.title) log.push(`release renamed from ${r.title}`);
      if (updates.target_live_date !== undefined && (updates.target_live_date || null) !== (r.target_live_date || null)) log.push(`opens ${mailDay(r.target_live_date) || "no date"} → ${mailDay(updates.target_live_date) || "no date"}`);
      if (updates.window_close_date !== undefined && (updates.window_close_date || null) !== (r.window_close_date || null)) log.push(`closes ${mailDay(r.window_close_date) || "no date"} → ${mailDay(updates.window_close_date) || "no date"}`);
      if (log.length) {
        const { error: lErr } = await db.from("release_changes").insert(log.map(what => ({ release_id: r.id, slot_id: null, name: null, what, actor: "client" })) as never);
        if (lErr) console.error("[release changes] not logged:", r.id, lErr.message);
      }
    }

    if (updates.status === "ready") {
      try {
        const { sendInternalMail } = await import("@/lib/internal-mail");
        await sendInternalMail({
          kind: "release_final",
          client: (client as any).name,
          title: updates.title || (release as any).title,
          opens: mailDay((release as any).target_live_date),
          closes: mailDay((release as any).window_close_date),
          link: await plannerLink(db, (client as any).id),
          lines: await releaseMailLines(db, (release as any).id),
        });
      } catch (e: any) { console.error("[release final] mail:", e?.message); }
    }
    return NextResponse.json({ success: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: { token: string; releaseId: string } }) {
  try {
    const ctx = await owned(params.token, params.releaseId);
    if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if ((ctx.release as any).status !== "building") return NextResponse.json({ error: "Only a release that's still building can be removed" }, { status: 409 });
    // its Planner cards come out with it: read them first, for the client digest
    const { data: cards } = await ctx.db.from("release_slots").select("line_sheet_items(id, sheet_id)").eq("release_id", (ctx.release as any).id).not("line_sheet_item_id", "is", null).range(0, 999);
    const { error } = await ctx.db.from("releases").delete().eq("id", (ctx.release as any).id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    let staff = false;
    try { const { data: { user } } = await (await createServerClient()).auth.getUser(); staff = !!user; } catch { staff = false; }
    if (!staff) for (const c of ((cards || []) as any[]).map(x => x.line_sheet_items).filter(Boolean))
      await logPlannerEvent(ctx.db, { sheet_id: c.sheet_id, item_id: c.id, kind: "release_remove", release_title: (ctx.release as any).title || null });
    return NextResponse.json({ success: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}
