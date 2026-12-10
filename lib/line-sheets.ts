// THE LINE SHEET — shared, client-safe model (mig 190, design map artifact
// 4931e236). One list of named concepts per sheet (shelves retired Nov 26
// 2026: sort, numbers and names are enough), published versions, and a
// verdict per item (mig 215) that the client OR HPD sets:
//   asis   = good to go: the only verdict Create order takes
//   change = likes it, wants something changed; the note says what
//   pass   = no
//   liked  = an old thumbs-up nobody has sorted: he's asked "As is, or change?"
// New art on an item clears its verdict: he's asked again about the new
// picture. The note stays, read as "you asked" (noteIsStale).
// replaces = the published picture this unpublished one swapped out (Replace);
// the client keeps seeing that until the next publish.
// fromClient = the client shared this picture from their hub (Share
// something): he has seen it, so it never waits for a publish.
export type SheetImage = { id: string; driveId: string; name?: string | null; size?: number; replaces?: { driveId: string; name?: string | null; fromClient?: boolean }; fromClient?: boolean };
export type Verdict = "asis" | "change" | "pass" | "liked";
// what the client and HPD can set (liked only comes from the mig 215 backfill)
export const SETTABLE_VERDICTS = ["asis", "change", "pass"] as const;
export type SheetItem = {
  id: string; sheet_id: string; name: string | null; sort: number;
  images: SheetImage[];
  added_in: number | null; updated_in: number | null;
  dropped: boolean; dropped_in: number | null;
  client_verdict: Verdict | null;
  client_verdict_at: string | null;      // last change, a clear included (mig 216 re-sync relies on it)
  client_verdict_version: number | null; // published version it was set on
  client_verdict_by: "client" | "hpd" | null;
  client_note: string | null;           // the client's note, any verdict or none (mig 213)
  client_note_version: number | null;   // published version it was written on
  client_seen_version: number | null;   // last version the client looked at it on (mig 214)
};
// The write that sets (or clears) a verdict. One place, so the client route
// and HPD's builder route can't drift.
export function verdictPatch(v: Verdict | null, by: "client" | "hpd", version: number) {
  return { client_verdict: v, client_verdict_at: new Date().toISOString(), client_verdict_version: v ? version : null, client_verdict_by: v ? by : null };
}
// Item numbers before the FIRST publish follow the list order: nobody outside
// has seen a number yet. The first publish stamps them for good (route.ts
// publish) and from then on they never move; later items are numbered as
// they're published.
const bySort = (a: { id: string; sort: number }, b: { id: string; sort: number }) => ((a.sort || 0) - (b.sort || 0)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export function sortItems<T extends { id: string; sort: number }>(items: T[]): T[] { return [...items].sort(bySort); }
export function layoutNumbering(items: { id: string; sort: number; dropped?: boolean }[]): Record<string, number> {
  const out: Record<string, number> = {};
  sortItems(items.filter(i => !i.dropped)).forEach((it, k) => { out[it.id] = k + 1; });
  return out;
}

export type LineSheet = {
  id: string; client_id: string; title: string;
  status: "working" | "final"; current_version: number;
  created_by: string | null; created_at: string; updated_at: string;
};

// NEW / UPDATED badges on the published view: they last until the client has
// looked (mig 214: gave a verdict, noted or opened it full screen on that
// version or later), however many versions get published in between. v1
// pieces are never NEW: the whole sheet was new then.
export function badgeFor(item: Pick<SheetItem, "added_in" | "updated_in" | "client_seen_version">): "new" | "updated" | null {
  const seen = item.client_seen_version ?? 0;
  if (item.added_in != null && item.added_in > 1 && seen < item.added_in) return "new";
  if (item.updated_in != null && item.updated_in !== item.added_in && seen < item.updated_in) return "updated";
  return null;
}

// A comment written before the item's latest new art is about the old picture.
export function noteIsStale(it: { client_note?: string | null; client_note_version?: number | null; updated_in?: number | null }): boolean {
  return !!it.client_note && it.updated_in != null && it.client_note_version != null && it.updated_in > it.client_note_version;
}

// He wrote on a card, HPD published new art since (which clears his verdict,
// route.ts publish), and he hasn't answered the new version: it stays up top
// as a question ("good now?") even after he's looked, until he answers.
export function askedAgain(it: { client_verdict?: string | null; client_note?: string | null; client_note_version?: number | null; updated_in?: number | null }): boolean {
  return !it.client_verdict && noteIsStale(it);
}

export const newImageId = () => Math.random().toString(36).slice(2, 9);

// ART LOCKS (Jon, Nov 29 2026). An As is card takes no new art: the picture
// he approved is the one that ships; the reopen is HPD marking it Change,
// saying what's changing. A card on an order (order_job_id, lib/planner-order) takes no new art
// whatever its answer: production has its art, and the order never takes a
// card twice, so a change happens on the order. The items route PATCH
// refuses both; screens ask first so nothing uploads to be refused.
// onOrder = the order's job number when the card is on it.
export function artLocked(it: { client_verdict?: string | null; item_no?: number | null }, onOrder?: string | null): string | null {
  const who = it.item_no != null ? `#${String(it.item_no).padStart(2, "0")}` : "This card";
  if (onOrder) return `${who} is on ${onOrder}. Change its art on the order.`;
  if (it.client_verdict !== "asis") return null;
  return `${who} is As is, so its art is locked. To change it, mark it Change and say what's changing. The new art comes back Updated for him to mark again.`;
}

// ── THE CLIENT VIEW (Jon, Oct 1 2026: "publishing should only be for new
// uploads, not organizing") ────────────────────────────────────────────────
// Organizing is LIVE: names, order, grouping, drops and verdicts show the moment
// they're saved. Only NEW ART waits for a publish: an item is visible once it
// has been published (added_in set), and an image only once it appeared in a
// published snapshot, so a new upload grouped onto a live item stays hidden
// until the next publish. One function, read by the hub sheet AND the
// Releases hero, so the two can never disagree.
type Db = any;
// Every picture the client has seen: in a published snapshot, or one he
// shared himself (fromClient). THE baseline for "new art" and for what his
// view shows.
export async function publishedImageIds(db: Db, sheetId: string): Promise<Set<string>> {
  const [{ data }, { data: rows }] = await Promise.all([
    db.from("line_sheet_versions").select("snapshot").eq("sheet_id", sheetId),
    db.from("line_sheet_items").select("images").eq("sheet_id", sheetId).range(0, 4999),
  ]);
  const ids = new Set<string>();
  for (const v of (data || []) as any[]) for (const it of v.snapshot?.items || []) for (const img of it.images || []) ids.add(img.driveId);
  for (const it of (rows || []) as any[]) for (const img of it.images || []) {
    if (img?.fromClient && img.driveId) ids.add(img.driveId);
    // went live with a release card, no publish (lib/line-sheets releaseLive)
    if (img?.live && img.driveId) ids.add(img.driveId);
    // HPD replaced his picture before a publish: it's still what he sees
    if (img?.replaces?.fromClient && img.replaces.driveId) ids.add(img.replaces.driveId);
  }
  return ids;
}

// A card's face for the CLIENT: the first image he has been shown (published
// in some version), or the published picture a pending Replace stands in
// for. null = nothing he's seen yet: the card can't go into a release.
export function publishedFace(images: SheetImage[] | null | undefined, published: Set<string>): string | null {
  for (const img of images || []) {
    if (img?.driveId && published.has(img.driveId)) return img.driveId;
    if (img?.replaces?.driveId && published.has(img.replaces.driveId)) return img.replaces.driveId;
  }
  return null;
}

// RELEASES ARE LIVE WORK (Jon, Dec 7 2026: "Releases should update without a
// publish. It's live work, while the rest of the planner is internal planning
// and gathering until a publish"). A card on a release still being planned
// (Not final / Final) shows the client new art and new blank options at
// once: its pictures carry live: true (publishedImageIds counts them), with
// the badges and the re-ask a publish would have given. Everything else on
// the board waits for the publish.
export const PLANNING_RELEASE = ["building", "ready"];
export async function inPlanningRelease(db: Db, cardId: string): Promise<boolean> {
  const { count } = await db.from("release_slots").select("id, releases!inner(status)", { count: "exact", head: true })
    .eq("line_sheet_item_id", cardId).in("releases.status", PLANNING_RELEASE);
  return (count || 0) > 0;
}
// new art on a release card, live: UPDATED for him (he hasn't seen this
// version), asked again like a publish would (his answer clears; a Change's
// note reads as about the old picture: noteIsStale)
export function liveArtPatch(item: { client_verdict?: string | null; client_note?: string | null; client_note_version?: number | null }, version: number): Record<string, any> {
  const patch: Record<string, any> = { updated_in: version, client_seen_version: null };
  if (item.client_verdict) Object.assign(patch, verdictPatch(null, "hpd", version));
  if (item.client_note) patch.client_note_version = Math.min(item.client_note_version ?? version, version - 1);
  return patch;
}

// The client's board: his one live line sheet (mig 218 enforces one
// unarchived sheet per client), once it's been published. THE lookup for the
// hub tab, its API and the release picker's "From the board".
export async function clientBoard(db: Db, clientId: string): Promise<{ id: string; title: string; status: string; current_version: number } | null> {
  const { data } = await db.from("line_sheets").select("id, title, status, current_version").eq("client_id", clientId).gt("current_version", 0).is("archived_at", null).limit(1);
  return ((data || []) as any[])[0] || null;
}

export async function clientSheetView(db: Db, sheet: { id: string; current_version: number }) {
  const n = sheet.current_version;
  const [{ data: rows }, { data: v }, published] = await Promise.all([
    db.from("line_sheet_items").select("id, name, item_no, sort, images, added_in, updated_in, dropped, order_job_id, client_verdict, client_verdict_by, client_note, client_note_version, client_seen_version").eq("sheet_id", sheet.id),
    db.from("line_sheet_versions").select("n, note, published_at").eq("sheet_id", sheet.id).eq("n", n).maybeSingle(),
    publishedImageIds(db, sheet.id),
  ]);
  // an ordered card is off the board, but stays in its open release's
  // section, marked Ordered (Dec 10 2026: ordering emptied the 12-2026 section)
  const onRelease = await orderedOnRelease(db, ((rows || []) as any[]).filter(it => it.dropped && it.order_job_id).map(it => it.id));
  const items = sortItems(((rows || []) as any[]))
    .filter(it => (!it.dropped || onRelease.has(it.id)) && it.added_in != null)
    .map(it => ({ ...it, images: (it.images || []).map((img: SheetImage) => published.has(img.driveId) ? img
      : img.replaces && published.has(img.replaces.driveId) ? { id: img.id, driveId: img.replaces.driveId, name: img.replaces.name } : null).filter(Boolean) }))
    .filter(it => it.images.length > 0)
    .map(it => ({
      id: it.id, name: it.name, item_no: it.item_no, sort: it.sort, images: it.images,
      badge: badgeFor(it), verdict: (it.client_verdict ?? null) as Verdict | null, verdictBy: it.client_verdict_by ?? null,
      note: it.client_note ?? null, noteStale: noteIsStale(it), reworked: askedAgain(it),
      ordered: !!(it.dropped && it.order_job_id),
    }));
  return {
    version: { n, note: (v as any)?.note || null, published_at: (v as any)?.published_at || null },
    items,
  };
}

// Of these ordered cards, the ones still on an open release: they keep
// showing in its section. One lookup for both seats.
export async function orderedOnRelease(db: Db, cardIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < cardIds.length; i += 500) {
    const { data } = await db.from("release_slots").select("line_sheet_item_id, releases!inner(status)")
      .in("line_sheet_item_id", cardIds.slice(i, i + 500)).in("releases.status", OPEN_RELEASE).range(0, 4999);
    for (const r of (data || []) as any[]) out.add(r.line_sheet_item_id);
  }
  return out;
}

// THE PLANNER'S RELEASES (Jon, Nov 27 2026: releases are part of planning).
// One lookup for both seats: the client's open releases (not cut, done or
// shelved), newest first, each with the board cards already on it. They're
// the board's release filters and the "Add to release" list. lineup = its
// cards and open spots in order: the release sections at the top of the
// board (Dec 2026).
export const OPEN_RELEASE = ["building", "ready", "live", "closed"];
export type BoardRelease = {
  id: string; title: string; status: string; target_live_date: string | null; window_close_date: string | null;
  cardIds: string[]; lineup: BoardLine[];
  // a Final release's changes the store doesn't match yet (mig 229): HPD's eyes only
  changes?: ReleaseChange[];
};
export type ReleaseChange = { id: string; name: string | null; what: string; actor: "client" | "hpd"; at: string };
// one place on a release's lineup, as the board shows it: a card, or an open
// spot. slotId + sizes: the line itself (the sizes it comes in, mig 229).
// design = the card's folder (art_briefs): two or more cards of one design in a
// release are its blank options (Dec 7 2026), shown together
export type BoardLine = { cardId: string; slotId: string; sizes: string[] | null; design: string | null } | { open: { id: string; format: string; note: string | null } }
  | { line: ReleaseLine };
// any other line on the release (Dec 2026): a catalog re-run, a
// piece already in production, a Studio idea. Shown on the board, managed on
// the release (the Schedule / /drops).
export type ReleaseLine = { id: string; name: string; kind: "rerun" | "made" | "idea"; note: string | null; thumb: string | null; sizes: string[] | null };
export async function boardReleases(db: Db, clientId: string): Promise<BoardRelease[]> {
  const { data: rels } = await db.from("releases").select("id, title, status, target_live_date, window_close_date, created_at")
    .eq("client_id", clientId).in("status", OPEN_RELEASE).order("created_at", { ascending: false });
  const ids = ((rels || []) as any[]).map(r => r.id);
  const onIt: Record<string, string[]> = {};
  const lineup: Record<string, BoardLine[]> = {};
  const changes: Record<string, ReleaseChange[]> = {};
  if (ids.length) {
    const { data: ch } = await db.from("release_changes").select("id, release_id, name, what, actor, at").in("release_id", ids).is("acked_at", null).order("at").range(0, 999);
    for (const c of (ch || []) as any[]) (changes[c.release_id] ||= []).push({ id: c.id, name: c.name, what: c.what, actor: c.actor, at: c.at });
    // every line, in lineup order: board cards, open spots, and the rest
    const { data: slots } = await db.from("release_slots").select("id, release_id, line_id, item_id, brief_id, line_sheet_item_id, format, line_notes, sizes, sort_order, items!release_slots_item_id_fkey(name)")
      .in("release_id", ids).order("sort_order").range(0, 4999);
    const all = (slots || []) as any[];
    // a made line's face: its item's newest mockup / proof / print file
    const srcOf = (x: any): string | null => x.item_id || null;
    const itemIds = Array.from(new Set(all.filter(x => !x.line_sheet_item_id).map(srcOf).filter(Boolean))) as string[];
    const face: Record<string, string> = {};
    const srcName: Record<string, string> = {};
    if (itemIds.length) {
      const [{ data: files }, { data: named }] = await Promise.all([
        db.from("item_files").select("item_id, stage, drive_file_id").in("item_id", itemIds).in("stage", ["mockup", "proof", "print_ready"])
          .is("superseded_at", null).not("drive_file_id", "is", null).order("created_at", { ascending: false }).range(0, 4999),
        db.from("items").select("id, name").in("id", itemIds),
      ]);
      const rank: Record<string, number> = { mockup: 3, proof: 2, print_ready: 1 }, best: Record<string, number> = {};
      for (const f of (files || []) as any[]) if ((rank[f.stage] || 0) > (best[f.item_id] || 0)) { best[f.item_id] = rank[f.stage]; face[f.item_id] = f.drive_file_id; }
      for (const it of (named || []) as any[]) srcName[it.id] = it.name;
    }
    const cardIds = Array.from(new Set(all.map(x => x.line_sheet_item_id).filter(Boolean))) as string[];
    const designOf: Record<string, string | null> = {};
    for (let i = 0; i < cardIds.length; i += 500) {
      const { data: cs } = await db.from("line_sheet_items").select("id, brief_id").in("id", cardIds.slice(i, i + 500));
      for (const c of (cs || []) as any[]) designOf[c.id] = c.brief_id || null;
    }
    for (const x of all) {
      const l = String(x.line_id || "");
      if (x.line_sheet_item_id) { (onIt[x.release_id] ||= []).push(x.line_sheet_item_id); (lineup[x.release_id] ||= []).push({ cardId: x.line_sheet_item_id, slotId: x.id, sizes: x.sizes || null, design: designOf[x.line_sheet_item_id] || null }); continue; }
      if (l.startsWith("open:")) { (lineup[x.release_id] ||= []).push({ open: { id: x.id, format: x.format || "Open", note: x.line_notes || null } }); continue; }
      const kind: ReleaseLine["kind"] = l.startsWith("rerun:") ? "rerun" : x.item_id ? "made" : "idea";
      const src = srcOf(x);
      (lineup[x.release_id] ||= []).push({ line: {
        id: x.id, name: x.format || x.items?.name || (src && srcName[src]) || "Item", kind,
        note: x.line_notes || null,
        thumb: src ? face[src] || null : null,
        sizes: x.sizes || null,
      } });
    }
  }
  return ((rels || []) as any[]).map(r => ({ id: r.id, title: r.title, status: r.status, target_live_date: r.target_live_date || null, window_close_date: r.window_close_date || null, cardIds: onIt[r.id] || [], lineup: lineup[r.id] || [], changes: changes[r.id] || [] }));
}
