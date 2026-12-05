// A client's pieces for a release picker (one read for both seats: /drops'
// /api/drops/[id]/slots and the hub's release slots GET, Dec 2026).
//   pipeItems  — items on active jobs (ride along for launch timing)
//   rerunItems — the CATALOG: pieces that have actually run (lib/run-gate),
//                one per name|blank SKU, newest instance wins (the hub
//                catalog rule), with their face (mockup > proof > print file).
//                A piece already run back on THIS release stays listed
//                (onRelease): it can still have variants made of it.
// Paged: Supabase silently stops un-ranged selects at 1000 rows.
import { hasRun } from "@/lib/run-gate";

const ACTIVE_HIDDEN = ["complete", "archived", "cancelled", "on_hold"];
export type PickerItem = { id: string; name: string; qty: number; thumbId: string | null; onRelease?: boolean };

async function paged(q: (from: number, to: number) => any): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

export async function releaseItemCandidates(db: any, clientId: string, slottedItems: Set<string>): Promise<{ pipeItems: PickerItem[]; rerunItems: PickerItem[] }> {
  const itemRows = await paged((f, t) => db.from("items")
    .select("id, name, blank_sku, pipeline_stage, created_at, jobs!inner(client_id, phase), buy_sheet_lines(size, qty_ordered)")
    .eq("jobs.client_id", clientId).order("created_at", { ascending: false }).range(f, t));
  const qtyOf = (it: any) => (it.buy_sheet_lines || []).reduce((a: number, l: any) => a + (Number(l.qty_ordered) || 0), 0);
  const pipeItems: PickerItem[] = itemRows
    .filter((it: any) => !ACTIVE_HIDDEN.includes(String(it.jobs?.phase || "")) && !slottedItems.has(it.id))
    .map((it: any) => ({ id: it.id, name: it.name, qty: qtyOf(it), thumbId: null }));
  const activeIds = new Set(pipeItems.map(it => it.id));
  const thumbs: Record<string, string> = {};
  const rank: Record<string, number> = { mockup: 3, proof: 2, print_ready: 1 };
  const best: Record<string, number> = {};
  const ids = itemRows.map((it: any) => it.id);
  for (let i = 0; i < ids.length; i += 150) {
    const files = await paged((f, t) => db.from("item_files").select("item_id, stage, drive_file_id")
      .in("item_id", ids.slice(i, i + 150)).in("stage", ["mockup", "proof", "print_ready"])
      .is("superseded_at", null).not("drive_file_id", "is", null).order("created_at", { ascending: false }).range(f, t));
    for (const fl of files) if ((rank[fl.stage] || 0) > (best[fl.item_id] || 0)) { best[fl.item_id] = rank[fl.stage]; thumbs[fl.item_id] = fl.drive_file_id; }
  }
  for (const it of pipeItems) it.thumbId = thumbs[it.id] || null;
  const byKey = new Map<string, PickerItem>();
  for (const it of itemRows) {   // newest first
    if (activeIds.has(it.id)) continue;
    if (!hasRun(it.jobs?.phase, it.pipeline_stage)) continue;
    const key = `${(it.name || "").trim().toLowerCase()}|${(it.blank_sku || "").trim().toLowerCase()}`;
    if (!byKey.has(key)) byKey.set(key, { id: it.id, name: it.name, qty: qtyOf(it), thumbId: thumbs[it.id] || null, ...(slottedItems.has(it.id) ? { onRelease: true } : {}) });
  }
  return { pipeItems, rerunItems: Array.from(byKey.values()) };
}
