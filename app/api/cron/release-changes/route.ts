import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { sendInternalMail } from "@/lib/internal-mail";
import { plannerLink } from "@/lib/release-mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// CHANGES AFTER FINAL, ONE EMAIL PER SITTING (mig 229, Dec 5 2026). Every 10
// minutes: a release whose newest unsent change is 10+ minutes old (he's
// done for now) gets its unsent changes claimed (emailed_at stamped first, so
// two runs never send the same thing) and sent together; a failed send hands
// them back. Still changing: wait for the next run. To jon@ while it's
// proven (EMAIL_RELEASES, lib/internal-mail).
const admin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const QUIET_MS = 10 * 60 * 1000;

export async function GET(req: NextRequest) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = admin();
  const { data: unsent, error } = await db.from("release_changes").select("id, release_id, at").is("emailed_at", null).order("at").limit(500);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!unsent?.length) return NextResponse.json({ sent: false, changes: 0 });
  const newest: Record<string, number> = {};
  for (const c of unsent as any[]) newest[c.release_id] = Math.max(newest[c.release_id] || 0, Date.parse(c.at));
  const quiet = Object.keys(newest).filter(id => Date.now() - newest[id] >= QUIET_MS);
  if (!quiet.length) return NextResponse.json({ sent: false, waiting: Object.keys(newest).length });
  const stamp = new Date().toISOString();
  const { data: claimed, error: cErr } = await db.from("release_changes").update({ emailed_at: stamp } as never)
    .in("id", (unsent as any[]).filter(c => quiet.includes(c.release_id)).map(c => c.id)).is("emailed_at", null)
    .select("id, release_id, name, what, actor, at");
  if (cErr) return NextResponse.json({ error: cErr.message }, { status: 500 });
  if (!claimed?.length) return NextResponse.json({ sent: false, changes: 0 });
  const giveBack = () => db.from("release_changes").update({ emailed_at: null } as never).in("id", (claimed as any[]).map(c => c.id)).eq("emailed_at", stamp);
  try {
    const relIds = Array.from(new Set((claimed as any[]).map(c => c.release_id)));
    const { data: rels, error: rErr } = await db.from("releases").select("id, title, client_id, clients(name)").in("id", relIds);
    if (rErr) throw new Error(rErr.message);
    const releases = [];
    for (const r of (rels || []) as any[]) {
      releases.push({
        client: r.clients?.name || "A client", title: r.title, link: await plannerLink(db, r.client_id),
        changes: (claimed as any[]).filter(c => c.release_id === r.id).sort((a, b) => a.at.localeCompare(b.at)).map(c => ({ name: c.name, what: c.what, actor: c.actor })),
      });
    }
    if (!(await sendInternalMail({ kind: "release_changes", releases }))) throw new Error("not sent");
    return NextResponse.json({ sent: true, changes: claimed.length, releases: releases.length });
  } catch (e: any) {
    await giveBack();
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}
