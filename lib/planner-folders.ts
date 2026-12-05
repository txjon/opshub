// A FOLDER IS NEVER STRANDED (Nov 30 2026). A card's folder (an art_brief,
// source "planner", mig 225) is reached only through the cards that point at
// it. Every path that takes a card away checks here first, so working files
// and designer orders are never left where nothing can open them:
//   - merge: the folder of the card that goes comes along (fold)
//   - leave: a folder's last card can't send itself out (nothing to leave)
//   - delete a never-published card: a folder still holding something keeps
//     its card (dropped, restorable); an empty one goes with it
//   - delete a planner: its folders go with it, files to Drive's trash; a
//     planner with designer orders archives instead
import { removeBriefFile } from "@/lib/brief-files-server";

type Db = any;

// what dies with a folder (on delete cascade): moved on a fold, counted
// before one goes
const CHILDREN = ["art_brief_files", "art_brief_messages", "art_brief_file_comments", "design_work_orders", "release_slots", "lab_order_requests", "lineups"];

const count = async (q: any): Promise<number> => {
  const { count: n, error } = await q;
  if (error) throw new Error(error.message);
  return n || 0;
};

// the card's folder, made now if it has none (the first time something joins
// it: a working file, another card, a name, or the pictures a client shares)
export async function ensureCardFolder(db: Db, card: { id: string; name: string | null; brief_id: string | null }, clientId: string): Promise<string> {
  if (card.brief_id) return card.brief_id;
  const { data, error } = await db.from("art_briefs").insert({
    client_id: clientId, title: card.name || "Untitled", state: "working", source: "planner", internal_only: true,
  } as never).select("id").single();
  if (error || !data) throw new Error(error?.message || "Couldn't make the folder");
  const { error: linkErr } = await db.from("line_sheet_items").update({ brief_id: (data as any).id } as never).eq("id", card.id).is("brief_id", null);
  if (linkErr) throw new Error(linkErr.message);
  // two opens racing: whichever folder the card ended up with wins
  const { data: now } = await db.from("line_sheet_items").select("brief_id").eq("id", card.id).single();
  const won = (now as any)?.brief_id || (data as any).id;
  if (won !== (data as any).id) await db.from("art_briefs").delete().eq("id", (data as any).id);
  card.brief_id = won;
  return won;
}

// every card pointing at it, dropped ones too (a dropped card restores)
export const cardsIn = (db: Db, briefId: string) =>
  count(db.from("line_sheet_items").select("id", { count: "exact", head: true }).eq("brief_id", briefId));

// what it holds besides cards
export async function folderHolds(db: Db, briefId: string): Promise<{ files: number; orders: number; other: number }> {
  const n = await Promise.all(CHILDREN.map(t => count(db.from(t).select("id", { count: "exact", head: true }).eq("brief_id", briefId))));
  const at = (t: string) => n[CHILDREN.indexOf(t)];
  return { files: at("art_brief_files"), orders: at("design_work_orders"), other: n.reduce((a, b) => a + b, 0) - at("art_brief_files") - at("design_work_orders") };
}

// `from` folds into `into`: its files, orders, threads and cards move over,
// then the empty folder goes
export async function foldFolder(db: Db, from: string, into: string): Promise<void> {
  if (from === into) return;
  for (const t of [...CHILDREN, "line_sheet_items"]) {
    const { error } = await db.from(t).update({ brief_id: into } as never).eq("brief_id", from);
    if (error) throw new Error(`${t}: ${error.message}`);
  }
  await dropEmptyFolder(db, from);
}

// a folder nothing points at and nothing is in goes; anything else stays
export async function dropEmptyFolder(db: Db, briefId: string): Promise<boolean> {
  if (await cardsIn(db, briefId)) return false;
  const h = await folderHolds(db, briefId);
  if (h.files + h.orders + h.other) return false;
  const { error } = await db.from("art_briefs").delete().eq("id", briefId).eq("source", "planner");
  if (error) throw new Error(error.message);
  return true;
}

// a planner's folders, as it's deleted for good: refuses (a message) when
// one holds a designer order; else hands back a cleanup to run once the
// planner is gone (files to Drive's trash, then the folders)
export async function plannerFoldersGo(db: Db, sheetId: string): Promise<{ refuse: string } | { after: () => Promise<void> }> {
  const { data, error } = await db.from("line_sheet_items").select("brief_id").eq("sheet_id", sheetId).not("brief_id", "is", null).range(0, 4999);
  if (error) throw new Error(error.message);
  const ids = Array.from(new Set(((data || []) as any[]).map(r => r.brief_id as string)));
  for (const id of ids) {
    if ((await folderHolds(db, id)).orders) return { refuse: "A folder on this planner has a designer order. Archive the planner instead." };
  }
  return {
    after: async () => {
      for (const id of ids) {
        const { data: files } = await db.from("art_brief_files").select("id").eq("brief_id", id).range(0, 999);
        for (const f of (files || []) as any[]) await removeBriefFile(db, f.id, { trash: true });
        await dropEmptyFolder(db, id);
      }
    },
  };
}
