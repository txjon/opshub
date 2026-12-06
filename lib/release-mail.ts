// What the release emails say (lib/internal-mail release_final /
// release_changes, Dec 5 2026): the client's Planner link and a release's
// lineup as the store gets built from it.
import { clientBoard } from "@/lib/line-sheets";
import { isOpenLineId } from "@/lib/release-lanes";

type Db = any;
const APP = "https://app.housepartydistro.com";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const mailDay = (d: string | null | undefined) => { const m = d && /^(\d{4})-(\d{2})-(\d{2})/.exec(d); return m ? `${MON[+m[2] - 1]} ${+m[3]}` : null; };

// the client's Planner in OpsHub (the releases sit on top of it)
export async function plannerLink(db: Db, clientId: string): Promise<string> {
  const sheet = await clientBoard(db, clientId);
  return sheet ? `${APP}/studio/line-sheets/${sheet.id}` : `${APP}/drops`;
}

// a release's lines, in lineup order: name, sizes, retail (open spots aren't products)
export async function releaseMailLines(db: Db, releaseId: string): Promise<{ name: string; sizes: string[] | null; retail: number | null }[]> {
  const { data, error } = await db.from("release_slots")
    .select("line_id, format, retail, sizes, sort_order, line_sheet_items(name), items!release_slots_item_id_fkey(name)")
    .eq("release_id", releaseId).order("sort_order").range(0, 999);
  if (error) throw new Error(error.message);
  return ((data || []) as any[]).filter(s => !isOpenLineId(s.line_id)).map(s => ({
    name: s.format || s.line_sheet_items?.name || s.items?.name || "Unnamed",
    sizes: s.sizes || null,
    retail: s.retail != null ? Number(s.retail) : null,
  }));
}
