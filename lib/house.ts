// THE HOUSE's data (Dec 1 2026): the Action list (lib/action-list) for one
// company, cached a minute (the sidebar asks every 60s for every signed-in
// user and the list takes ~3s), plus the at-a-glance numbers. Read by
// /api/house (the page) and /api/inbox (the sidebar counts).
import { allRows } from "@/lib/all-rows";
import { collectActions, forViewer, DEPTS, OWNERS, type ActionList, type Owner } from "@/lib/action-list";
import { canAccessPath, type AccessUser } from "@/lib/access";

type Db = any;
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; value: Promise<{ list: ActionList; kpis: HouseKpis }> }>();

export type HouseKpis = { activeJobs: number; unitsWaiting: number; unitsInProduction: number; unitsProduced: number };
// at a glance (Jon, Dec 1): jobs on the go, and units by where they stand.
// Units are buy-sheet quantities (the single source). Waiting = on a live job
// and not at the presses yet; produced = shipped, all time.
const LIVE = ["intake", "pending", "ready", "production", "receiving", "fulfillment"];
async function houseKpis(db: Db, companyId: string): Promise<HouseKpis> {
  const items = await allRows<any>((f, t) => db.from("items")
    .select("id, pipeline_stage, buy_sheet_lines(qty_ordered), jobs!inner(phase, is_test, company_id)")
    .eq("jobs.company_id", companyId).neq("jobs.phase", "cancelled").eq("jobs.is_test", false).is("archived_at", null)
    .order("id").range(f, t));
  const units = (i: any) => ((i.buy_sheet_lines || []) as any[]).reduce((a, l) => a + (Number(l.qty_ordered) || 0), 0);
  const k: HouseKpis = { activeJobs: 0, unitsWaiting: 0, unitsInProduction: 0, unitsProduced: 0 };
  for (const i of items) {
    if (i.pipeline_stage === "shipped") k.unitsProduced += units(i);
    else if (i.pipeline_stage === "in_production") k.unitsInProduction += units(i);
    else if (LIVE.includes(i.jobs?.phase)) k.unitsWaiting += units(i);
  }
  const { count, error } = await db.from("jobs").select("id", { count: "exact", head: true }).eq("company_id", companyId).eq("is_test", false).in("phase", LIVE);
  if (error) throw new Error(error.message);
  k.activeJobs = count || 0;
  return k;
}

export function loadHouse(db: Db, company: { id: string; slug: string }, fresh = false): Promise<{ list: ActionList; kpis: HouseKpis }> {
  const hit = cache.get(company.id);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = Promise.all([
    collectActions(db, { weekly: true, companyId: company.id, companySlug: company.slug }),
    houseKpis(db, company.id),
  ]).then(([list, kpis]) => ({ list, kpis }));
  cache.set(company.id, { at: Date.now(), value });
  value.catch(() => cache.delete(company.id));   // a failure isn't cached
  return value;
}

// What one person sees: flags for pages they can open, counted by department.
export function houseFor(list: ActionList, user: AccessUser) {
  const mine = forViewer(list, path => canAccessPath(path, user));
  const counts: Record<string, number> = {};
  for (const r of mine.rows) for (const f of r.flags) counts[f.dept] = (counts[f.dept] || 0) + 1;
  const depts = DEPTS.filter(d => canAccessPath(d.href, user)).map(d => ({ ...d, count: counts[d.key] || 0 }));
  return { list: mine, depts, total: depts.reduce((a, d) => a + d.count, 0) };
}

// which owner a signed-in person is, by first name (Drake, Taylor, ...)
export const ownerOf = (fullName: string | null | undefined): Owner | null =>
  OWNERS.find(o => (fullName || "").trim().split(/\s+/)[0]?.toLowerCase() === o.toLowerCase()) || null;
