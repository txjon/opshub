// Release slot operations — ONE implementation for both sides of the glass
// (Continuum Phase 1.5, Aug 20 2026). The hub route and the internal /drops
// route are thin wrappers over these; the lane rules (lib/release-lanes
// doctrine), ownership checks, and status guards live here only.
//
// Actor model — full ops parity (Jon):
//   client — lineup edits while BUILDING or FINAL (status "ready"); qtys
//            while CLOSED (their step 5). His lineup locks at Live.
//   ops    — everything, any time PRE-CUT ("we need to be able to do
//            everything our client can do")
import { hasRun } from "@/lib/run-gate";
import { publishedImageIds, publishedFace, verdictPatch } from "@/lib/line-sheets";
import { isOpenLineId, isCardLineId } from "@/lib/release-lanes";
import { canonicalSize, sortSizes } from "@/lib/theme";

type Db = any; // supabase service-role client
export type SlotActor = "client" | "ops";
export type ReleaseRow = { id: string; client_id: string; status: string; company_id?: string | null };
export type SlotOpFail = { error: string; status: number };
const fail = (error: string, status: number): SlotOpFail => ({ error, status });
export const isSlotOpFail = (r: unknown): r is SlotOpFail => !!r && typeof (r as any).error === "string";

const preCut = (r: ReleaseRow) => r.status !== "cut";
const lineupEditable = (r: ReleaseRow, actor: SlotActor) =>
  actor === "ops" ? preCut(r) : r.status === "building" || r.status === "ready";

// ── FINAL IS THE STARTING GUN, NOT A LOCK (Dec 5 2026, Jon: "if something
//    is marked final and there's an 11th hour change, we have to be
//    fluid"). Every change to a Final release is logged (release_changes,
//    mig 229): the change email batches them (api/cron/release-changes) and
//    they stay flagged until HPD's Got it says the store matches. ─────────
const isFinal = (r: ReleaseRow) => r.status === "ready";
async function lineName(db: Db, slotId: string): Promise<string | null> {
  const { data } = await db.from("release_slots").select("format, line_sheet_items(name), items!release_slots_item_id_fkey(name)").eq("id", slotId).maybeSingle();
  return (data as any)?.format || (data as any)?.line_sheet_items?.name || (data as any)?.items?.name || null;
}
async function logChange(db: Db, release: ReleaseRow, actor: SlotActor, slotId: string | null, name: string | null, what: string): Promise<void> {
  if (!isFinal(release)) return;
  // a log failure never undoes the change it describes; it says so in the log
  const { error } = await db.from("release_changes").insert({ release_id: release.id, slot_id: slotId, name, what, actor: actor === "client" ? "client" : "hpd" } as never);
  if (error) console.error("[release changes] not logged:", release.id, what, error.message);
}
// the sizes a line comes in: canonical spellings, the house order, no repeats
export function cleanSizes(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out = Array.from(new Set(raw.map(x => canonicalSize(String(x || "").trim()).slice(0, 16)).filter(Boolean))).slice(0, 30);
  return out.length ? sortSizes(out) : null;
}
const sizeText = (z: string[] | null | undefined) => (z && z.length ? z.join(" ") : "none");

// ── POST: add a line. { cardId } a board card (mig 217) · and the older lanes: { briefId, lineId } spec line ·
//    { briefId } direct studio pull · { itemId } pipeline · { itemId,
//    rerun: true } catalog re-run (must have actually run). ──────────────
type AddBody = { briefId?: string; lineId?: string; itemId?: string; rerun?: boolean; productId?: string; cardId?: string; name?: string };
export async function addSlot(db: Db, release: ReleaseRow, body: AddBody, actor: SlotActor): Promise<SlotOpFail | { slotId: string }> {
  const out = await addSlotRaw(db, release, body, actor);
  if (!isSlotOpFail(out)) await logChange(db, release, actor, out.slotId, await lineName(db, out.slotId), "added");
  return out;
}
async function addSlotRaw(db: Db, release: ReleaseRow, body: AddBody, actor: SlotActor): Promise<SlotOpFail | { slotId: string }> {
  if (!lineupEditable(release, actor)) return fail("This release is locked", 409);
  const { briefId, lineId, itemId, rerun, productId, cardId } = body;
  const { count } = await db.from("release_slots").select("id", { count: "exact", head: true }).eq("release_id", release.id);

  if (cardId) {
    // Card lane (mig 217): a card from the client's board. Any card that
    // isn't Passed, either side (Jon, Dec 2026: a concept goes into the
    // pre-order before it's developed; "that was linear thinking"). It has to be on
    // the board he can see: published, with art, not dropped. A card can be
    // in several releases, once each.
    const { data: card } = await db.from("line_sheet_items")
      .select("id, sheet_id, name, item_no, dropped, added_in, images, client_verdict, line_sheets!inner(client_id, archived_at)")
      .eq("id", String(cardId)).single();
    if (!card || (card as any).line_sheets?.client_id !== release.client_id || (card as any).line_sheets?.archived_at) return fail("Card not found", 404);
    // he must have SEEN its art: a published picture (an unpaired draft half
    // carries added_in but nothing he's been shown)
    if ((card as any).dropped) return fail("That card is off the board. Put it back on first.", 409);
    if ((card as any).added_in == null || !publishedFace((card as any).images, await publishedImageIds(db, (card as any).sheet_id))) return fail("The client hasn't seen that card yet. Publish it first.", 409);
    if ((card as any).client_verdict === "pass") return fail("A passed card doesn't go into a release", 409);
    const { data, error } = await db.from("release_slots").insert({
      company_id: release.company_id || null,
      release_id: release.id,
      brief_id: null,
      line_id: `card:${(card as any).id}`,
      line_sheet_item_id: (card as any).id,
      format: (card as any).name || ((card as any).item_no != null ? `#${String((card as any).item_no).padStart(2, "0")}` : null),
      retail: null, model: null,
      added_by: actor === "client" ? "client" : "hpd",
      sort_order: (count || 0),
    }).select("id").single();
    if (error) {
      if (/duplicate|unique/i.test(error.message)) return fail("Already on this release", 409);
      return fail(error.message, 500);
    }
    return { slotId: (data as any).id };
  }

  let insert: Record<string, any>;
  if (productId) {
    // Product lane (Phase 5): an un-produced catalog mockup — its first run
    // is born at cut/buy. One committed lane per product: an open slot on
    // any non-cut release, or a born item, blocks a second add.
    const { data: prod } = await db.from("products")
      .select("id, client_id, brief_id, title, format, retail").eq("id", String(productId)).single();
    if (!prod || (prod as any).client_id !== release.client_id) return fail("Product not found", 404);
    if (!(prod as any).brief_id) return fail("That product has no design attached", 400);
    const pLine = `product:${(prod as any).id}`;
    const { data: openSlots } = await db.from("release_slots")
      .select("id, releases!inner(status)").eq("line_id", pLine).neq("releases.status", "cut");
    if ((openSlots || []).length) return fail("Already on a release", 409);
    const { count: born } = await db.from("items")
      .select("id", { count: "exact", head: true }).eq("product_id", (prod as any).id);
    if (born) return fail("Already in production — add it from the pipeline instead", 409);
    insert = {
      company_id: release.company_id || null,
      release_id: release.id,
      brief_id: (prod as any).brief_id,
      line_id: pLine,
      format: (prod as any).title || (prod as any).format || null,
      retail: (prod as any).retail ?? null,
      model: null,
      sort_order: (count || 0),
    };
    const { data, error } = await db.from("release_slots").insert(insert).select("id").single();
    if (error) {
      if (/duplicate|unique/i.test(error.message)) return fail("Already on this release", 409);
      return fail(error.message, 500);
    }
    return { slotId: (data as any).id };
  }
  if (itemId) {
    // Item-sourced line — pipeline item riding along, or a catalog RE-RUN.
    const { data: item } = await db.from("items")
      .select("id, name, client_retail_per_unit, pipeline_stage, jobs!inner(client_id, phase), buy_sheet_lines(size, qty_ordered)")
      .eq("id", String(itemId)).single();
    if (!item || (item as any).jobs?.client_id !== release.client_id) return fail("Item not found", 404);
    if (rerun && !hasRun((item as any).jobs?.phase, (item as any).pipeline_stage)) {
      return fail("That piece hasn't been produced yet", 400);
    }
    const qtys: Record<string, number> = {};
    for (const l of ((item as any).buy_sheet_lines || [])) {
      const n = Number(l.qty_ordered) || 0;
      if (n > 0) qtys[l.size] = n;
    }
    insert = {
      company_id: release.company_id || null,
      release_id: release.id,
      brief_id: null,
      line_id: rerun ? `rerun:${(item as any).id}` : `item:${(item as any).id}`,
      item_id: (item as any).id,
      // a re-run can sell under a new name ("Team Jersey - 69" from the samples)
      format: (rerun && String(body.name || "").trim().slice(0, 120)) || (item as any).name,
      retail: (item as any).client_retail_per_unit ?? null,
      model: null,
      // pipeline: the run's real numbers ride along; re-run: last run
      // prefills, closing numbers overwrite
      qtys,
      sort_order: (count || 0),
    };
  } else if (briefId && !lineId) {
    // Direct studio pull — a design needs no product spec to be planned.
    // Guarded against double-birth: one committed lane per design.
    const { data: brief } = await db.from("art_briefs")
      .select("id, client_id, state, internal_only").eq("id", String(briefId)).single();
    if (!brief || (brief as any).client_id !== release.client_id || (brief as any).internal_only) {
      return fail("Design not found", 404);
    }
    if (!["working", "with_client", "approved"].includes((brief as any).state)) {
      return fail("That design left the studio", 409);
    }
    const { data: openSlots } = await db.from("release_slots")
      .select("id, releases!inner(status)").eq("brief_id", (brief as any).id).neq("releases.status", "cut");
    if ((openSlots || []).length) return fail("Already on a release", 409);
    const { data: openReq } = await db.from("lab_order_requests")
      .select("id").eq("brief_id", (brief as any).id).is("handled_at", null).limit(1);
    if ((openReq || []).length) return fail("Already ordered from the studio", 409);
    const { count: born } = await db.from("items")
      .select("id", { count: "exact", head: true }).eq("design_id", (brief as any).id);
    if (born) return fail("Already in production", 409);
    insert = {
      company_id: release.company_id || null,
      release_id: release.id,
      brief_id: (brief as any).id,
      line_id: `design:${(brief as any).id}`,
      format: null, retail: null, model: null,
      sort_order: (count || 0),
    };
  } else {
    const { data: brief } = await db.from("art_briefs")
      .select("id, client_id, product_spec, internal_only").eq("id", String(briefId || "")).single();
    if (!brief || (brief as any).client_id !== release.client_id || (brief as any).internal_only) return fail("Idea not found", 404);
    const line = (Array.isArray((brief as any).product_spec?.products) ? (brief as any).product_spec.products : []).find((x: any) => x.id === lineId);
    if (!line) return fail("Line not found on that idea", 404);
    insert = {
      company_id: release.company_id || null,
      release_id: release.id,
      brief_id: (brief as any).id,
      line_id: String(lineId),
      format: line.format || null,
      retail: line.retail ?? null,
      model: line.model || null,
      line_notes: line.notes || null,
      sort_order: (count || 0),
    };
  }
  const { data, error } = await db.from("release_slots").insert(insert).select("id").single();
  if (error) {
    if (/duplicate|unique/i.test(error.message)) return fail("Already on this release", 409);
    return fail(error.message, 500);
  }
  return { slotId: (data as any).id };
}

// ── OPEN SPOTS (Dec 2026): holes in the lineup, HPD's to set and fill. The
//    client sees them, read-only. ───────────────────────────────────────
const isOpenRow = async (db: Db, release: ReleaseRow, slotId: string): Promise<boolean> => {
  const { data } = await db.from("release_slots").select("line_id").eq("id", String(slotId || "")).eq("release_id", release.id).maybeSingle();
  return isOpenLineId((data as any)?.line_id);
};

// n open spots of one kind ("Hoodie"), with an optional note, at the end
export async function addOpenSlots(
  db: Db, release: ReleaseRow, body: { format?: unknown; note?: unknown; count?: unknown }, actor: SlotActor,
): Promise<SlotOpFail | { added: number }> {
  if (actor !== "ops") return fail("Open spots are HPD's", 403);
  if (!lineupEditable(release, actor)) return fail("This release is locked", 409);
  const format = String(body.format || "").trim().slice(0, 60);
  if (!format) return fail("Say what goes there (T-shirt, Hoodie…)", 400);
  const note = String(body.note || "").trim().slice(0, 500) || null;
  const n = Math.max(1, Math.min(24, Math.round(Number(body.count) || 1)));
  const { data: last } = await db.from("release_slots").select("sort_order").eq("release_id", release.id).order("sort_order", { ascending: false }).limit(1);
  const base = (((last || []) as any[])[0]?.sort_order ?? -1) + 1;
  const rows = Array.from({ length: n }, (_, i) => ({
    company_id: release.company_id || null, release_id: release.id, brief_id: null,
    line_id: `open:${crypto.randomUUID()}`, line_sheet_item_id: null,
    format, line_notes: note, retail: null, model: null, added_by: "hpd", sort_order: base + i,
  }));
  const { error } = await db.from("release_slots").insert(rows);
  if (error) return fail(error.message, 500);
  await logChange(db, release, actor, null, format, n === 1 ? "open spot added" : `${n} open spots added`);
  return { added: n };
}

// A card into an open spot: the card's line takes the spot's place and the
// spot goes. A card already elsewhere on the lineup moves into the spot (one
// line per card per release, never two).
export async function fillOpenSlot(
  db: Db, release: ReleaseRow, body: { slotId?: unknown; cardId?: unknown }, actor: SlotActor,
): Promise<SlotOpFail | { slotId: string }> {
  if (actor !== "ops") return fail("Open spots are HPD's", 403);
  if (!lineupEditable(release, actor)) return fail("This release is locked", 409);
  const { data: spot } = await db.from("release_slots").select("id, line_id, sort_order").eq("id", String(body.slotId || "")).eq("release_id", release.id).maybeSingle();
  if (!spot || !isOpenLineId((spot as any).line_id)) return fail("That spot is already filled", 409);
  const cardId = String(body.cardId || "");
  let { data: line } = await db.from("release_slots").select("id").eq("release_id", release.id).eq("line_sheet_item_id", cardId).maybeSingle();
  if (!line) {
    const out = await addSlot(db, release, { cardId }, actor);
    if (isSlotOpFail(out)) return out;
    line = { id: out.slotId };
  }
  const { error } = await db.from("release_slots").update({ sort_order: (spot as any).sort_order }).eq("id", (line as any).id);
  if (error) return fail(error.message, 500);
  await db.from("release_slots").delete().eq("id", (spot as any).id);
  return { slotId: (line as any).id };
}

// ── DELETE: remove a line ─────────────────────────────────────────────
export async function removeSlot(
  db: Db, release: ReleaseRow, slotId: string, actor: SlotActor, what = "taken off",
): Promise<SlotOpFail | { ok: true }> {
  if (!lineupEditable(release, actor)) return fail("This release is locked", 409);
  if (actor === "client" && await isOpenRow(db, release, slotId)) return fail("Open spots are HPD's", 403);
  const name = isFinal(release) ? await lineName(db, String(slotId || "")) : null;
  const { data: gone } = await db.from("release_slots").delete().eq("id", String(slotId || "")).eq("release_id", release.id).select("id");
  if ((gone || []).length) await logChange(db, release, actor, null, name, what);
  return { ok: true };
}

// ── BLANK OPTIONS (Dec 7 2026, Jon: an idea graduates into a release, then
//    gets developed there: art tweaks, "real mockup options with different
//    blanks"; he can pick two, like On The Side). One blank = one card (the
//    jersey rule). An option is born from a card already in a release, as a
//    draft in the same folder, and joins the same releases right after it:
//    HPD sees it at once, the client once it's published (the client payloads
//    skip unpublished cards). He answers each: As is keeps it, Pass takes it
//    out (passOutOfReleases). Only releases still being planned. ─────────
const PLANNING = ["building", "ready"];
export async function addOptionLines(db: Db, anchorCardId: string, optionCardId: string): Promise<string[]> {
  const { data: slots } = await db.from("release_slots").select("id, release_id, sort_order, releases!inner(id, client_id, status, company_id, title)")
    .eq("line_sheet_item_id", anchorCardId).in("releases.status", PLANNING);
  const joined: string[] = [];
  for (const s of (slots || []) as any[]) {
    const r = s.releases as ReleaseRow & { title: string };
    const at = Number(s.sort_order) || 0;
    // make room right after the card it's an option of
    const { data: after } = await db.from("release_slots").select("id, sort_order").eq("release_id", r.id).gt("sort_order", at);
    for (const x of (after || []) as any[]) await db.from("release_slots").update({ sort_order: Number(x.sort_order) + 1 } as never).eq("id", x.id);
    const { data: card } = await db.from("line_sheet_items").select("name").eq("id", optionCardId).single();
    const { data: row, error } = await db.from("release_slots").insert({
      company_id: r.company_id || null, release_id: r.id, brief_id: null,
      line_id: `card:${optionCardId}`, line_sheet_item_id: optionCardId,
      format: (card as any)?.name || null, retail: null, model: null, added_by: "hpd", sort_order: at + 1,
    } as never).select("id").single();
    if (error) { if (!/duplicate|unique/i.test(error.message)) throw new Error(error.message); continue; }
    await logChange(db, r, "ops", (row as any).id, (card as any)?.name || null, "option added");
    joined.push(r.title);
  }
  return joined;
}
// A Pass takes a card out of the releases still being planned. The card
// stays on the board under Passed with its folder and art (Jon: "I'd hate to
// lose this work in the event he ever wants to call it back"): answer it
// again and add it back.
export async function passOutOfReleases(db: Db, cardId: string, actor: SlotActor): Promise<string[]> {
  const { data: slots } = await db.from("release_slots").select("id, releases!inner(id, client_id, status, company_id, title)")
    .eq("line_sheet_item_id", cardId).in("releases.status", PLANNING);
  const left: string[] = [];
  for (const s of (slots || []) as any[]) {
    const out = await removeSlot(db, s.releases, s.id, actor, "passed, out of the release");
    if (!isSlotOpFail(out)) left.push(s.releases.title);
  }
  return left;
}

// ── OPTIONS AT FINAL (Dec 7 2026, Jon): a design's blank options are the
//    cards of ONE folder (brief) in one release. The client picks any number
//    (each pick is a spot). When the release goes Final, the options he never
//    answered leave it and land in Passed, marked by HPD (so "never answered"
//    reads apart from "he said no"); card and folder stay, for a later release.
//    Only a design with at least one pick: a design with none is still undecided.
const WANTED = ["asis", "change"];
export async function unansweredOptions(db: Db, releaseId: string): Promise<{ slotId: string; cardId: string; version: number }[]> {
  const { data } = await db.from("release_slots").select("id, line_sheet_item_id, line_sheet_items(id, brief_id, client_verdict, dropped, line_sheets(current_version))")
    .eq("release_id", releaseId).not("line_sheet_item_id", "is", null).range(0, 999);
  const byDesign: Record<string, any[]> = {};
  for (const s of (data || []) as any[]) {
    const c = s.line_sheet_items;
    if (c?.brief_id && !c.dropped) (byDesign[c.brief_id] ||= []).push(s);
  }
  const out: { slotId: string; cardId: string; version: number }[] = [];
  for (const group of Object.values(byDesign)) {
    if (group.length < 2 || !group.some(s => WANTED.includes(s.line_sheet_items.client_verdict))) continue;
    for (const s of group) if (!WANTED.includes(s.line_sheet_items.client_verdict))
      out.push({ slotId: s.id, cardId: s.line_sheet_item_id, version: Number(s.line_sheet_items.line_sheets?.current_version) || 1 });
  }
  return out;
}
// run AFTER the release is Final: the slots go quietly (part of going Final,
// not a change after it), the cards are Passed by HPD
export async function settleOptionsAtFinal(db: Db, releaseId: string, list?: { slotId: string; cardId: string; version: number }[]): Promise<number> {
  const todo = list || await unansweredOptions(db, releaseId);
  for (const o of todo) {
    await db.from("release_slots").delete().eq("id", o.slotId).eq("release_id", releaseId);
    // still in another release being planned (he added it there too): it just
    // leaves this one. A Pass would contradict the other release.
    const { count } = await db.from("release_slots").select("id, releases!inner(status)", { count: "exact", head: true })
      .eq("line_sheet_item_id", o.cardId).in("releases.status", PLANNING);
    if (count) continue;
    await db.from("line_sheet_items").update(verdictPatch("pass", "hpd", o.version) as never).eq("id", o.cardId);
  }
  return todo.length;
}

// ── PATCH: spec (format/retail) or per-size qtys ───────────────────────
export async function patchSlot(
  db: Db, release: ReleaseRow,
  body: { slotId?: string; qtys?: Record<string, unknown>; format?: unknown; retail?: unknown; sizes?: unknown },
  actor: SlotActor,
): Promise<SlotOpFail | { ok: true }> {
  const { slotId, qtys, format, retail, sizes } = body;
  if (!slotId) return fail("Missing slot", 400);
  if (actor === "client" && await isOpenRow(db, release, slotId)) return fail("Open spots are HPD's", 403);
  if (format !== undefined || retail !== undefined || sizes !== undefined) {
    if (!lineupEditable(release, actor)) return fail("This release is locked", 409);
    const patch: Record<string, any> = {};
    if (format !== undefined) patch.format = String(format || "").trim().slice(0, 120) || null;
    if (retail !== undefined) patch.retail = retail === null || retail === "" ? null : Math.max(0, Math.round(Number(retail) * 100) / 100 || 0);
    if (sizes !== undefined) patch.sizes = cleanSizes(sizes);
    const { data: was } = await db.from("release_slots").select("format, retail, sizes, line_id, item_id").eq("id", String(slotId)).eq("release_id", release.id).maybeSingle();
    if (!was) return fail("Line not found", 404);
    const { error } = await db.from("release_slots").update(patch)
      .eq("id", String(slotId)).eq("release_id", release.id);
    if (error) return fail(error.message, 500);
    // An ordered card line (lib/planner-order): its order follows the
    // release's retail and any size added. A size taken off stays on the
    // order, where its quantity may already be in.
    const ordered = isCardLineId((was as any).line_id) && (was as any).item_id ? String((was as any).item_id) : null;
    if (ordered && "retail" in patch) {
      const { error: e } = await db.from("items").update({ client_retail_per_unit: patch.retail } as never).eq("id", ordered);
      if (e) return fail(`Saved on the release, but the order's retail didn't follow: ${e.message}`, 500);
    }
    if (ordered && Array.isArray(patch.sizes) && patch.sizes.length) {
      const { error: e } = await db.from("buy_sheet_lines").upsert(patch.sizes.map((size: string) => ({
        item_id: ordered, size, qty_ordered: 0, qty_shipped_from_vendor: 0, qty_received_at_hpd: 0, qty_shipped_to_customer: 0,
      })) as never, { onConflict: "item_id,size", ignoreDuplicates: true });
      if (e) return fail(`Saved on the release, but the order's sizes didn't follow: ${e.message}`, 500);
    }
    if (isFinal(release)) {
      const w = was as any, now = await lineName(db, String(slotId));
      if ("format" in patch && (patch.format || null) !== (w.format || null)) await logChange(db, release, actor, String(slotId), now, `renamed from ${w.format || "no name"}`);
      if ("retail" in patch && (patch.retail ?? null) !== (w.retail == null ? null : Number(w.retail))) await logChange(db, release, actor, String(slotId), now, `retail ${w.retail != null ? `$${w.retail}` : "none"} → ${patch.retail != null ? `$${patch.retail}` : "none"}`);
      if ("sizes" in patch && sizeText(patch.sizes) !== sizeText(w.sizes)) await logChange(db, release, actor, String(slotId), now, `sizes ${sizeText(w.sizes)} → ${sizeText(patch.sizes)}`);
    }
    return { ok: true };
  }
  // Numbers: the client's step is after the sale closes; ops any time pre-cut.
  if (actor === "client" && release.status !== "closed") return fail("Numbers open after the sale closes", 409);
  if (actor === "ops" && !preCut(release)) return fail("This release is already cut", 409);
  const clean = Object.fromEntries(Object.entries(qtys || {})
    .map(([s, n]) => [String(s).slice(0, 20), Math.max(0, Math.min(1000000, Math.round(Number(n) || 0)))])
    .filter(([, n]) => (n as number) > 0));
  const { error } = await db.from("release_slots")
    .update({ qtys: clean, qtys_confirmed_at: null })
    .eq("id", String(slotId)).eq("release_id", release.id);
  if (error) return fail(error.message, 500);
  return { ok: true };
}
