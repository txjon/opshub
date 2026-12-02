import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { logCardCharge, cardChargeBlocked, ONLINE_NOTE as NOTE } from "@/lib/card-charge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ORDERED ONLINE (mig 227, Dec 1 2026). Vendors ordered at a checkout with a
// card (ap_vendors.orders_online) get no PO: the job page marks them ordered
// (the Mark sent path) and then posts the card total here, which logs the
// charge in billing so the queue line closes on its own. Billing tables are
// AP-scoped, so this runs as the server for anyone who can see the job.
// GET  → { online: string[] (vendor keys that order online), logged: { [vendor]: { amount, ref } } }
// POST { vendor, amount, ref? } → logs (or corrects) this job's charge for that vendor
const admin = () => createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const key = (v: string) => String(v || "").toUpperCase().trim();

async function ctx(jobId: string) {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  // RLS: only a job in the user's company comes back
  const { data: job } = await sb.from("jobs").select("id, job_number, type_meta").eq("id", jobId).maybeSingle();
  if (!job) return { error: NextResponse.json({ error: "Job not found" }, { status: 404 }) };
  const db = admin();
  const { data: vendors, error } = await db.from("ap_vendors").select("id, name, match_keys").eq("orders_online", true);
  if (error) return { error: NextResponse.json({ error: error.message }, { status: 500 }) };
  return { db, job: job as any, vendors: (vendors || []) as any[] };
}
const vendorFor = (vendors: any[], v: string) => vendors.find(a => ((a.match_keys || []) as string[]).map(key).includes(key(v))) || null;

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const c = await ctx(params.id);
  if ("error" in c) return c.error;
  const { db, vendors } = c;
  const online = vendors.flatMap(a => ((a.match_keys || []) as string[]).map(key));
  const { data: rows, error } = vendors.length
    ? await db.from("cost_entries").select("vendor_id, amount, vendor_invoice_number").eq("job_id", params.id).eq("notes", NOTE).in("vendor_id", vendors.map(a => a.id))
    : { data: [], error: null };
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const logged: Record<string, { amount: number; ref: string | null }> = {};
  for (const r of (rows || []) as any[]) {
    const a = vendors.find(x => x.id === r.vendor_id);
    for (const k of ((a?.match_keys || []) as string[])) logged[key(k)] = { amount: Number(r.amount) || 0, ref: r.vendor_invoice_number || null };
  }
  return NextResponse.json({ online, logged });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const c = await ctx(params.id);
  if ("error" in c) return c.error;
  const { db, job, vendors } = c;
  const b = await req.json().catch(() => ({} as any));
  const vendor = String(b.vendor || "");
  const a = vendorFor(vendors, vendor);
  if (!a) return NextResponse.json({ error: `${vendor || "That vendor"} isn't set to order online` }, { status: 400 });
  // marked ordered first (the job page does it, which also freezes the expected cost)
  if (!((job.type_meta?.po_sent_vendors || []) as string[]).includes(vendor)) return NextResponse.json({ error: "Mark it ordered first" }, { status: 409 });
  const amount = Math.round((Number(b.amount) || 0) * 100) / 100;
  if (amount <= 0) return NextResponse.json({ error: "Enter the card total" }, { status: 400 });
  const ref = String(b.ref || "").trim().slice(0, 80) || null;
  const expected = Number(job.type_meta?.po_cost_snapshots?.[vendor]?.vendorPoTotal) || null;
  // one charge per job and vendor: a second entry corrects the first
  const { data: had } = await db.from("cost_entries").select("id").eq("job_id", params.id).eq("vendor_id", a.id).eq("notes", NOTE).limit(1).maybeSingle();
  if (had) {
    // a correction: still refused if Billing logged its own charge meanwhile
    const blocked = await cardChargeBlocked(db, params.id, a.id, true);
    if (blocked) return NextResponse.json({ error: blocked }, { status: 409 });
    const { error } = await db.from("cost_entries").update({ amount, vendor_invoice_number: ref, expected_amount: expected } as never).eq("id", (had as any).id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  } else {
    const { error } = await logCardCharge(db, { jobId: params.id, apVendorId: a.id, vendorName: a.name, amount, ref, poRef: job.job_number, expected, note: NOTE });
    if (error) return NextResponse.json({ error }, { status: /already logged/.test(error) ? 409 : 500 });
  }
  return NextResponse.json({ ok: true, amount, ref, expected });
}
