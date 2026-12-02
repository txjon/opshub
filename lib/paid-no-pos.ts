// PAID BUT NO POs (Dec 1 2026). HPD-2610-004 was paid Oct 5 and sat until
// Dec 1 with its PO unsent: the one-time "PAID" email didn't exist yet, and
// nothing else ever raised it. A one-shot email can be missed; this can't.
// Every morning the Action list (lib/action-list) leads with every job
// that's been paid for more than GRACE_DAYS with POs still to send (the same
// rule as the PAID email: lib/payment-notify posOutstanding). A job stays on
// it every day until its POs are out.
import { allRows, allRowsIn } from "@/lib/all-rows";
import { posOutstanding } from "@/lib/payment-notify";
import { todayPacific } from "@/lib/dates";

export const GRACE_DAYS = 3;
// on_hold is a deliberate pause; complete / cancelled have nothing to send
const ACTIVE = ["intake", "pending", "ready", "quoting", "approved", "production", "receiving", "fulfillment"];

export type WaitingJob = { jobId: string; jobNumber: string; client: string; title: string; paidOn: string; days: number; amount: number; unsent: string[] };

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

export async function paidWithoutPOs(db: any, companyId?: string): Promise<WaitingJob[]> {
  const today = todayPacific();
  const jobs = await allRows<any>((f, t) => {
    let q = db.from("jobs").select("id, job_number, title, phase, is_test, type_meta, costing_data, clients(name, is_internal)").in("phase", ACTIVE);
    if (companyId) q = q.eq("company_id", companyId);
    return q.order("id").range(f, t);
  });
  const live = jobs.filter(j => !j.is_test && !j.clients?.is_internal);
  if (!live.length) return [];
  const ids = live.map(j => j.id);
  const [pays, items] = await Promise.all([
    allRowsIn<any>(ids, (c, f, t) => db.from("payment_records").select("id, job_id, amount, status, paid_date, created_at").in("job_id", c).in("status", ["paid", "partial"]).order("id").range(f, t)),
    allRowsIn<any>(ids, (c, f, t) => db.from("items").select("id, job_id").in("job_id", c).is("archived_at", null).order("id").range(f, t)),
  ]);
  const out: WaitingJob[] = [];
  for (const j of live) {
    const mine = pays.filter(p => p.job_id === j.id);
    if (!mine.length) continue;
    // when money first landed
    const paidOn = mine.map(p => p.paid_date || String(p.created_at).slice(0, 10)).sort()[0];
    const days = daysBetween(paidOn, today);
    if (days <= GRACE_DAYS) continue;
    const po = posOutstanding(j, new Set(items.filter(i => i.job_id === j.id).map(i => i.id)));
    if (!po.needs) continue;
    out.push({
      jobId: j.id, jobNumber: j.job_number, client: j.clients?.name || "Client", title: j.title || "",
      paidOn, days, amount: mine.reduce((a, p) => a + (Number(p.amount) || 0), 0), unsent: po.unsent,
    });
  }
  return out.sort((a, b) => b.days - a.days);
}
