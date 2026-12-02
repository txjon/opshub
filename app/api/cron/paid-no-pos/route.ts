import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { paidWithoutPOs } from "@/lib/paid-no-pos";
import { sendInternalMail } from "@/lib/internal-mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Every morning: one email to production listing paid jobs whose POs aren't
// out (lib/paid-no-pos). Nothing waiting, no email. ?dry=1 lists without sending.
export async function GET(req: NextRequest) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  try {
    const jobs = await paidWithoutPOs(db);
    const dry = req.nextUrl.searchParams.get("dry") === "1";
    const sent = jobs.length > 0 && !dry ? await sendInternalMail({ kind: "paid_no_pos", jobs }) : false;
    return NextResponse.json({ sent, jobs: jobs.map(j => `${j.jobNumber} ${j.days}d`) }, { status: jobs.length && !dry && !sent ? 502 : 200 });
  } catch (e: any) {
    // a failed read must never look like "nothing waiting"
    return NextResponse.json({ error: e?.message || "Check failed" }, { status: 500 });
  }
}
