// Release slot operations — ONE implementation for both sides of the glass
// (Continuum Phase 1.5, Aug 20 2026). The hub route and the internal /drops
// route are thin wrappers over these; the lane rules (lib/release-lanes
// doctrine), ownership checks, and status guards live here only.
//
// Actor model — full ops parity (Jon):
//   client — lineup edits while BUILDING; qtys while CLOSED (their step 5)
//   ops    — everything, any time PRE-CUT ("we need to be able to do
//            everything our client can do")
import { hasRun } from "@/lib/run-gate";
import { publishedImageIds, publishedFace } from "@/lib/line-sheets";
import { isOpenLineId } from "@/lib/release-lanes";

type Db = any; // supabase service-role client
export type SlotActor = "client" | "ops";
export type ReleaseRow = { id: string; client_id: string; status: string; company_id?: string | null };
export type SlotOpFail = { error: string; status: number };
const fail = (error: string, status: number): SlotOpFail => ({ error, status });
export const isSlotOpFail = (r: unknown): r is SlotOpFail => !!r && typeof (r as any).error === "string";

const preCut = (r: ReleaseRow) => r.status !== "cut";
const lineupEditable = (r: ReleaseRow, actor: SlotActor) =>
  actor === "ops" ? preCut(r) : r.status === "building";

// ── POST: add a line. { cardId } a board card (mig 217) · and the older lanes: { briefId, lineId } spec line ·
//    { briefId } direct studio pull · { itemId } pipeline · { itemId,
//    rerun: true } catalog re-run (must have actually run). ──────────────
export async function addSlot(
  db: Db, release: ReleaseRow,
  body: { briefId?: string; lineId?: string; itemId?: string; rerun?: boolean; productId?: string; cardId?: string; variantOf?: string; name?: string; note?: string },
  actor: SlotActor,
): Promise<SlotOpFail | { slotId: string }> {
  if (!lineupEditable(release, actor)) return fail("This release is locked", 409);
  const { briefId, lineId, itemId, rerun, productId, cardId, variantOf } = body;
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
    if ((card as any).dropped || (card as any).added_in == null || !publishedFace((card as any).images, await publishedImageIds(db, (card as any).sheet_id))) return fail("That piece isn't on the planner yet.", 409);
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

  if (variantOf) {
    // A VARIANT of a catalog piece (lib/release-lanes isVariantSlot): its own
    // name and note, many per piece. It has to be his and actually made.
    const name = String(body.name || "").trim().slice(0, 120);
    if (!name) return fail("Name the variant", 400);
    const { data: item } = await db.from("items")
      .select("id, name, client_retail_per_unit, pipeline_stage, jobs!inner(client_id, phase)")
      .eq("id", String(variantOf)).single();
    if (!item || (item as any).jobs?.client_id !== release.client_id) return fail("Item not found", 404);
    if (!hasRun((item as any).jobs?.phase, (item as any).pipeline_stage)) return fail("That piece hasn't been produced yet", 400);
    const { data: same } = await db.from("release_slots").select("id").eq("release_id", release.id).ilike("format", name).limit(1);
    if ((same || []).length) return fail(`${name} is already on this release`, 409);
    const { data, error } = await db.from("release_slots").insert({
      company_id: release.company_id || null, release_id: release.id, brief_id: null,
      line_id: `variant:${(item as any).id}:${crypto.randomUUID()}`, item_id: null,
      format: name, line_notes: String(body.note || "").trim().slice(0, 500) || null,
      retail: (item as any).client_retail_per_unit ?? null, model: null,
      added_by: actor === "client" ? "client" : "hpd", sort_order: (count || 0),
    }).select("id").single();
    if (error) return fail(error.message, 500);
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
  db: Db, release: ReleaseRow, slotId: string, actor: SlotActor,
): Promise<SlotOpFail | { ok: true }> {
  if (!lineupEditable(release, actor)) return fail("This release is locked", 409);
  if (actor === "client" && await isOpenRow(db, release, slotId)) return fail("Open spots are HPD's", 403);
  await db.from("release_slots").delete().eq("id", String(slotId || "")).eq("release_id", release.id);
  return { ok: true };
}

// ── PATCH: spec (format/retail) or per-size qtys ───────────────────────
export async function patchSlot(
  db: Db, release: ReleaseRow,
  body: { slotId?: string; qtys?: Record<string, unknown>; format?: unknown; retail?: unknown },
  actor: SlotActor,
): Promise<SlotOpFail | { ok: true }> {
  const { slotId, qtys, format, retail } = body;
  if (!slotId) return fail("Missing slot", 400);
  if (actor === "client" && await isOpenRow(db, release, slotId)) return fail("Open spots are HPD's", 403);
  if (format !== undefined || retail !== undefined) {
    if (!lineupEditable(release, actor)) return fail("This release is locked", 409);
    const patch: Record<string, any> = {};
    if (format !== undefined) {
      patch.format = String(format || "").trim().slice(0, 120) || null;
      // a variant IS its name: never blank, never a twin on the release
      const { data: row } = await db.from("release_slots").select("line_id").eq("id", String(slotId)).eq("release_id", release.id).maybeSingle();
      if (String((row as any)?.line_id || "").startsWith("variant:")) {
        if (!patch.format) return fail("Name the variant", 400);
        const { data: twin } = await db.from("release_slots").select("id").eq("release_id", release.id).ilike("format", patch.format).neq("id", String(slotId)).limit(1);
        if ((twin || []).length) return fail(`${patch.format} is already on this release`, 409);
      }
    }
    if (retail !== undefined) patch.retail = retail === null || retail === "" ? null : Math.max(0, Math.round(Number(retail) * 100) / 100 || 0);
    const { error } = await db.from("release_slots").update(patch)
      .eq("id", String(slotId)).eq("release_id", release.id);
    if (error) return fail(error.message, 500);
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
