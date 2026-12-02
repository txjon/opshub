import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { collectActions, renderActionEmail, forEmail } from "@/lib/action-list";
import { getActiveCompany } from "@/lib/company";
import { DEPT } from "@/lib/internal-mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// THE ACTION LIST (lib/action-list): one email to production, 9am Pacific
// Monday to Friday (Jon, Dec 1). Vercel crons run in UTC, so it's scheduled
// at both 16:00 and 17:00 UTC and only the run that lands at 9am Pacific
// sends (daylight saving moves which one). Nothing to flag, no email.
// ?dry=1 returns the rows without sending. Protected by CRON_SECRET.
export async function GET(req: NextRequest) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const hour = Number(new Date().toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: "America/Los_Angeles" }));
  if (hour !== 9 && req.nextUrl.searchParams.get("dry") !== "1") return NextResponse.json({ sent: false, skipped: `${hour}:00 Pacific, sends at 9` });
  try {
    // a failed read throws (lib/all-rows): never "nothing to flag"
    const company = await getActiveCompany();
    const digest = forEmail(await collectActions(db, { companyId: company.id, companySlug: company.slug }));
    const rows = digest.rows;
    const summary = { jobs: rows.length, today: rows.filter(r => r.rank === 0).length, rows: rows.map(r => `${r.jobNumber}: ${r.flags.map(f => f.tag).join(", ")}`) };
    if (!rows.length || req.nextUrl.searchParams.get("dry") === "1") return NextResponse.json({ sent: false, ...summary });
    const to = [DEPT.labs];
    // the first one explains itself (lib/action-list INTRO)
    const { count: before, error: logErr } = await db.from("mail_log").select("id", { count: "exact", head: true }).eq("kind", "daily_digest");
    const { subject, html, text } = renderActionEmail(digest, undefined, { intro: !logErr && !before });
    const { error } = await new Resend(process.env.RESEND_API_KEY!).emails.send({ from: "OpsHub <production@housepartydistro.com>", to, subject, html, text });
    if (error) return NextResponse.json({ sent: false, error: error.message || String(error), ...summary }, { status: 502 });
    await db.from("mail_log").insert({ kind: "daily_digest", to_addrs: to, subject, job_id: null, meta: { jobs: rows.length } } as never);
    return NextResponse.json({ sent: true, to, ...summary });
  } catch (e: any) {
    console.error("[action list]", e?.message || e);
    return NextResponse.json({ error: e?.message || "Digest failed" }, { status: 500 });
  }
}
