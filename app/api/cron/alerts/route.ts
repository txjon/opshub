import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { collectActions, renderActionEmail, forEmail, listKeys, onlyNew } from "@/lib/action-list";
import { todayPacific } from "@/lib/dates";
import { getActiveCompany } from "@/lib/company";
import { DEPT } from "@/lib/internal-mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// THE ACTION LIST (lib/action-list) by email to production, Monday to
// Friday, Pacific time (Jon, Dec 1):
//   9am           the full list
//   12, 3 and 6   an update with only what's new since today's earlier
//                 sends, and the morning's score; nothing new, no email
// Vercel crons run in UTC, so this runs hourly and the Pacific day and hour
// decide (6pm Friday is already Saturday in UTC). Every send logs the flags
// it carried (mail_log meta.keys) for the next update to diff against.
// ?dry=1 returns what would send without sending; with dry, ?at=12 acts as
// that hour. Protected by CRON_SECRET.
const FOLLOW_UPS: Record<number, string> = { 12: "12pm", 15: "3pm", 18: "6pm" };
const SINCE: Record<number, string> = { 12: "9am", 15: "noon", 18: "3pm" };

export async function GET(req: NextRequest) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const dry = req.nextUrl.searchParams.get("dry") === "1";
  const now = new Date();
  const pacific = (o: Intl.DateTimeFormatOptions) => now.toLocaleString("en-US", { ...o, timeZone: "America/Los_Angeles" });
  const hour = dry && req.nextUrl.searchParams.get("at") ? Number(req.nextUrl.searchParams.get("at")) : Number(pacific({ hour: "numeric", hour12: false }));
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(pacific({ weekday: "short" }));
  const followUp = FOLLOW_UPS[hour];
  if (!dry && (!weekday || (hour !== 9 && !followUp))) return NextResponse.json({ sent: false, skipped: `${pacific({ weekday: "short" })} ${hour}:00 Pacific` });
  if (hour !== 9 && !followUp) return NextResponse.json({ sent: false, skipped: `nothing sends at ${hour}:00` });
  try {
    // a failed read throws (lib/all-rows): never "nothing to flag"
    const company = await getActiveCompany();
    const full = forEmail(await collectActions(db, { companyId: company.id, companySlug: company.slug }));
    const keys = listKeys(full);
    const to = [DEPT.labs];
    let digest = full, kind = "daily_digest", render: Parameters<typeof renderActionEmail>[2] = {};

    if (followUp) {
      // today's earlier sends (Pacific day): what they carried, and the 9am list for the score
      const { data: sent, error: logErr } = await db.from("mail_log").select("kind, meta, created_at").in("kind", ["daily_digest", "action_followup"]).gte("created_at", new Date(Date.now() - 16 * 3600_000).toISOString()).order("created_at");
      if (logErr) throw new Error(logErr.message);
      const pacificDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
      const today = ((sent || []) as any[]).filter(m => Array.isArray(m.meta?.keys) && pacificDay(m.created_at) === todayPacific());
      // a clean 9am (nothing flagged, no email) still gets updates: with no
      // earlier send everything is new, and there's no morning score
      const morning = today.find(m => m.kind === "daily_digest");
      const seen = new Set<string>(today.flatMap(m => m.meta.keys as string[]));
      digest = onlyNew(full, seen);
      const nowKeys = new Set(keys), morningKeys = (morning?.meta.keys || []) as string[];
      render = { followUp: { at: followUp, since: SINCE[hour], handled: morningKeys.filter(k => !nowKeys.has(k)).length, of: morningKeys.length } };
      kind = "action_followup";
    }

    const rows = digest.rows;
    const summary = { kind, jobs: rows.length, today: rows.filter(r => r.rank === 0).length, rows: rows.map(r => `${r.jobNumber || r.client}: ${r.flags.map(f => f.tag).join(", ")}`), ...(render.followUp ? { score: render.followUp } : {}) };
    if (!rows.length || dry) return NextResponse.json({ sent: false, ...summary });
    if (!followUp) {
      // the first one explains itself (lib/action-list INTRO)
      const { count: before, error: introErr } = await db.from("mail_log").select("id", { count: "exact", head: true }).eq("kind", "daily_digest");
      render = { intro: !introErr && !before };
    }
    const { subject, html, text } = renderActionEmail(digest, undefined, render);
    const { error } = await new Resend(process.env.RESEND_API_KEY!).emails.send({ from: "OpsHub <production@housepartydistro.com>", to, subject, html, text });
    if (error) return NextResponse.json({ sent: false, error: error.message || String(error), ...summary }, { status: 502 });
    // every flag on the list now, so the next update only carries what's new
    await db.from("mail_log").insert({ kind, to_addrs: to, subject, job_id: null, meta: { jobs: rows.length, keys } } as never);
    return NextResponse.json({ sent: true, to, ...summary });
  } catch (e: any) {
    console.error("[action list]", e?.message || e);
    return NextResponse.json({ error: e?.message || "Digest failed" }, { status: 500 });
  }
}
