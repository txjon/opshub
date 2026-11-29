import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { studioUser } from "@/lib/studio-access";
import { dbNoStore } from "@/lib/db-nostore";
import { getActiveCompany } from "@/lib/company";
import { todayPacific } from "@/lib/dates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// THE STUDIO's feed (Phase 2 — the Lab's UX on the real tables).
// GET  → every active brief: client, five-state, latest client-visible art,
//        bridged job if the ask became one. Company-scoped, auth-gated.
// POST → start a design on a REAL client: { clientId, title, concept? }.
const admin = dbNoStore;
async function requireUser() {
  const supabase = await createClient();
  const user = await studioUser(supabase);
  return user;
}

export async function GET(req: NextRequest) {
  if (!(await requireUser())) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const db = admin();
  const company = await getActiveCompany();
  // The "Deleted" fold (mig 167): soft-deleted designs, restorable.
  if (req.nextUrl.searchParams.get("deleted") === "1") {
    const { data } = await db.from("art_briefs").select("id, title, state, deleted_at, clients!inner(id, name, company_id)").eq("clients.company_id", company.id).not("deleted_at", "is", null).order("deleted_at", { ascending: false }).limit(50);
    return NextResponse.json({ briefs: ((data || []) as any[]).map(b => ({ id: b.id, title: b.title, state: b.state, deleted_at: b.deleted_at, client_name: b.clients?.name || null })) });
  }
  const { data: briefs } = await db.from("art_briefs")
    .select("id, title, state, source, internal_only, client_aborted_at, approved_file_id, updated_at, created_at, clients!inner(id, name, company_id)")
    .eq("clients.company_id", company.id)
    .is("client_aborted_at", null)
    .is("deleted_at", null)
    .or("source.is.null,source.neq.planner")   // a Planner card's folder (mig 225) isn't a Studio request
    .order("updated_at", { ascending: false });
  const list = (briefs || []) as any[];
  const ids = list.map(b => b.id);

  // THE LATEST file fronts the internal card — our side sees everything, so
  // no client-visibility preference here (that's the portal's rule). Only
  // passed-on versions defer; if every version is passed, newest shows anyway.
  const artByBrief: Record<string, string> = {};
  if (ids.length) {
    const { data: files } = await db.from("art_brief_files")
      .select("brief_id, drive_file_id, preview_drive_file_id, reaction, created_at")
      .in("brief_id", ids).not("drive_file_id", "is", null)
      .order("created_at", { ascending: false });
    for (const f of (files || []) as any[]) {
      if (artByBrief[f.brief_id]) continue;
      if (f.reaction === "down") continue;
      artByBrief[f.brief_id] = f.preview_drive_file_id || f.drive_file_id;
    }
    for (const f of (files || []) as any[]) {
      if (!artByBrief[f.brief_id]) artByBrief[f.brief_id] = f.preview_drive_file_id || f.drive_file_id;
    }
  }

  // Release linkage — a slotted design reads as committed in the studio
  // (non-cut release wins the label; a cut release means it's in production).
  const releaseByBrief: Record<string, { title: string; status: string }> = {};
  if (ids.length) {
    const { data: rslots } = await db.from("release_slots").select("brief_id, releases!inner(title, status)").in("brief_id", ids);
    for (const r of (rslots || []) as any[]) {
      if (!r.brief_id) continue;
      const rel = { title: (r as any).releases?.title || "Release", status: (r as any).releases?.status || "" };
      const cur = releaseByBrief[r.brief_id];
      if (!cur || (cur.status === "cut" && rel.status !== "cut")) releaseByBrief[r.brief_id] = rel;
    }
  }

  // Open rounds get the collage: _lineup carries option thumbs + count.
  const lineupMeta: Record<string, { count: number; thumbs: string[] }> = {};
  if (ids.length) {
    const { data: lus } = await db.from("lineups").select("id, brief_id").in("brief_id", ids).is("closed_at", null);
    for (const lu of (lus || []) as any[]) {
      const { data: opts } = await db.from("lineup_options").select("preview_drive_file_id, drive_file_id, position").eq("lineup_id", lu.id).order("position");
      if (!(opts || []).length) continue;
      lineupMeta[lu.brief_id] = { count: (opts || []).length, thumbs: (opts || []).slice(0, 4).map((o: any) => o.preview_drive_file_id || o.drive_file_id) };
      if (!artByBrief[lu.brief_id]) artByBrief[lu.brief_id] = lineupMeta[lu.brief_id].thumbs[0];
    }
  }

  // Bridged asks: brief → job via order requests.
  const jobByBrief: Record<string, any> = {};
  if (ids.length) {
    const { data: reqs } = await db.from("lab_order_requests")
      .select("brief_id, job_id, jobs(job_number)").in("brief_id", ids).not("job_id", "is", null);
    for (const r of (reqs || []) as any[]) jobByBrief[r.brief_id] = { id: r.job_id, number: r.jobs?.job_number || null };
  }

  // THE DESIGNER DOOR (mig 165): an open work order tags the card — and an
  // unread designer move lights it, so the board itself is the desk.
  const woByBrief: Record<string, { state: string; unread: boolean; late: boolean }> = {};
  if (ids.length) {
    const today = todayPacific();
    const { data: wos } = await db.from("design_work_orders").select("brief_id, state, last_designer_at, hpd_seen_at, due_by, updated_at")
      .in("brief_id", ids).in("state", ["out", "delivered", "in_revision"]).order("updated_at", { ascending: false });
    for (const w of (wos || []) as any[]) {
      const unread = !!w.last_designer_at && (!w.hpd_seen_at || w.last_designer_at > w.hpd_seen_at);
      const late = !!w.due_by && w.due_by < today;
      const cur = woByBrief[w.brief_id];
      if (!cur || (unread && !cur.unread)) woByBrief[w.brief_id] = { state: w.state, unread, late };
    }
  }

  return NextResponse.json({
    briefs: list.map(b => ({
      id: b.id, title: b.title, state: b.state, source: b.source,
      client_name: b.clients?.name || null, updated_at: b.updated_at,
      _art: artByBrief[b.id] || null, _job: jobByBrief[b.id] || null, _lineup: lineupMeta[b.id] || null, _release: releaseByBrief[b.id] || null, _wo: woByBrief[b.id] || null,
    })),
  });
}

export async function POST(req: NextRequest) {
  if (!(await requireUser())) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const b = await req.json().catch(() => ({}));
  if (!b.clientId || !String(b.title || "").trim()) {
    return NextResponse.json({ error: "A client and a title are required" }, { status: 400 });
  }
  const db = admin();
  const { data: brief, error } = await db.from("art_briefs").insert({
    client_id: b.clientId,
    title: String(b.title).trim().slice(0, 140),
    concept: String(b.concept || "").trim() || null,
    state: "working",
    source: "hpd",
  }).select("id").single();
  if (error || !brief) return NextResponse.json({ error: error?.message || "Failed" }, { status: 500 });
  return NextResponse.json({ brief });
}
