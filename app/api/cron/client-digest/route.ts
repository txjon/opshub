import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { buildSections, renderDigest, type EventRow } from "@/lib/planner-digest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// THE CLIENT DIGEST (lib/planner-digest), every 10 minutes. Claims the
// Planner events no digest has carried (stamping emailed_at first, so two
// runs never send the same thing), sends one email, and hands the events
// back if the send fails. Nothing new, no email. Goes to jon@ only while
// it's being proven (CLIENT_DIGEST_TO overrides).
const admin = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const TO = (process.env.CLIENT_DIGEST_TO || "jon@housepartydistro.com").split(",").map(s => s.trim()).filter(Boolean);

export async function GET(req: NextRequest) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = admin();
  const stamp = new Date().toISOString();
  // a bounded batch (100: the ids ride in the URL), oldest first (the rest
  // roll to the next run), then
  // claimed only if still unclaimed
  const { data: next, error: pickErr } = await db.from("planner_events").select("id").is("emailed_at", null).order("at").limit(100);
  if (pickErr) return NextResponse.json({ error: pickErr.message }, { status: 500 });
  if (!next?.length) return NextResponse.json({ sent: false, events: 0 });
  const { data, error } = await db.from("planner_events").update({ emailed_at: stamp } as never)
    .in("id", (next as any[]).map(r => r.id)).is("emailed_at", null).select("id, sheet_id, item_id, kind, from_verdict, to_verdict, note, release_id, release_title, at");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const events = (data || []) as EventRow[];
  if (!events.length) return NextResponse.json({ sent: false, events: 0 });
  const giveBack = () => db.from("planner_events").update({ emailed_at: null } as never).in("id", events.map(e => e.id)).eq("emailed_at", stamp);
  try {
    const sections = await buildSections(db, events);
    if (!sections.length) return NextResponse.json({ sent: false, events: events.length, note: "nothing worth a line" });
    const { subject, html, text } = renderDigest(sections);
    const resend = new Resend(process.env.RESEND_API_KEY!);
    const { error: sendErr } = await resend.emails.send({ from: "OpsHub <production@housepartydistro.com>", to: TO, subject, html, text });
    if (sendErr) throw new Error(sendErr.message);
    try { await db.from("mail_log").insert({ kind: "client_digest", to_addrs: TO, subject, job_id: null, meta: { events: events.length, clients: sections.map(s => s.client) } } as never); } catch {}
    return NextResponse.json({ sent: true, events: events.length, clients: sections.length });
  } catch (e: any) {
    await giveBack();
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}
