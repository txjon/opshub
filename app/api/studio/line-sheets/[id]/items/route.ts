import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { studioUser, lineSheetInCompany } from "@/lib/studio-access";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { newImageId, publishedImageIds, verdictPatch, SETTABLE_VERDICTS, artLocked, inPlanningRelease, liveArtPatch } from "@/lib/line-sheets";
import { addOptionLines, passOutOfReleases } from "@/lib/release-slot-ops";
import { orderNumbers } from "@/lib/planner-order";
import { cardsIn, folderHolds, foldFolder, dropEmptyFolder } from "@/lib/planner-folders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Items on a sheet: one list of concepts, ordered by sort (shelves retired
// Nov 26 2026).
// POST  → { images: [{driveId, name}], briefId? } register uploads: one new item per
//         image (grouping happens after, like sorting the desktop folder).
//         Before the first publish they join the end of the list (the sheet
//         is being laid out in order); after it, the top, where HPD sees them.
//         briefId = the design folder they come from (mig 225: a working
//         file dragged onto the board becomes a card of that design).
// PATCH → { id, name?, sort?, images?, drop?, restore?, mergeFrom?,
//           replaceImage?, verdict?, note? } note alone = reword the note.
//         mergeFrom = another item id
//         whose images fold into this one (front+back become one product; the
//         donor item is removed if it was never published, else dropped).
//         verdict = HPD sets the client's verdict (mig 215): "asis" | "change"
//         | "pass", or null = back to Concepts. "change" takes a note (what
//         should change), saved as the item's note. Jon, Nov 26: "Both
//         internal and client should have control of moving things between
//         as is, change, and pass." An item already on an order stays there.
//         replaceImage = { at, driveId, name, size } swaps one mockup in place
//         (Jon, Nov 25): the item keeps its number and name, and its verdict
//         until the next publish asks again. Not on an As is card: its art
//         is locked (below). Until then the client keeps
//         seeing the picture it replaced (image.replaces, read by
//         lib/line-sheets clientSheetView).
// DELETE → { id } hard-remove a never-published item
const admin = () => createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
// Signed-in studio user AND this sheet is the request's company's.
async function authed(sheetId?: string) {
  const supabase = await createClient();
  const user = await studioUser(supabase);
  if (!user) return false;
  return sheetId ? lineSheetInCompany(admin(), sheetId) : true;
}

// Pairing "Smiley Tee Front" + "Smiley Tee Back" → "Smiley Tee": the words the
// two names share from the start, trailing separators trimmed. Nothing shared
// → the first name stands.
function pairName(a: string | null, b: string | null): string | null {
  if (!a || !b) return a || b || null;
  const wa = a.trim().split(/\s+/), wb = b.trim().split(/\s+/);
  const common: string[] = [];
  for (let i = 0; i < Math.min(wa.length, wb.length) && wa[i].toLowerCase() === wb[i].toLowerCase(); i++) common.push(wa[i]);
  const joined = common.join(" ").replace(/[\s\-–—·_|,:/]+$/, "").trim();
  // two shared words at least: "The Front" + "The Back" must not become "The"
  return joined && common.length >= 2 && common.length < Math.max(wa.length, wb.length) ? joined : a;
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await authed(params.id))) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const b = await req.json().catch(() => ({} as any));
  const db = admin();
  // splitFrom = unpair, ONE call: the source keeps its first picture and the
  // rest become cards here. Splitting is organizing (live, Oct 1 2026): the new
  // singles inherit the source's published state and folder, sit right after
  // it and get their own numbers, so they stay on the client's sheet instead
  // of vanishing until the next publish. Plain uploads stay drafts (added_in null).
  let from: any = null;
  // optionOf = another blank for a card (lib/release-slot-ops addOptionLines):
  // a draft in its folder, right after it, in its releases
  let optionOf: any = null;
  if (b.optionOf) {
    const { data } = await db.from("line_sheet_items").select("id, sort, brief_id, dropped, added_in").eq("id", String(b.optionOf)).eq("sheet_id", params.id).maybeSingle();
    if (!data || (data as any).dropped) return NextResponse.json({ error: "That card isn't on the board" }, { status: 404 });
    optionOf = data;
  }
  if (b.splitFrom) {
    const { data } = await db.from("line_sheet_items").select("id, added_in, sort, images, brief_id, item_no, order_job_id").eq("id", b.splitFrom).eq("sheet_id", params.id).maybeSingle();
    if (!data) return NextResponse.json({ error: "Card not found" }, { status: 404 });
    from = data;
    // an ordered card stays whole: the order makes it as it was ordered
    if (from.order_job_id) return NextResponse.json({ error: artLocked(from, (await orderNumbers(db, [from.order_job_id]))[from.order_job_id] || "the order") }, { status: 409 });
  }
  const imgs = from ? ((from.images || []) as any[]).slice(1) : Array.isArray(b.images) ? b.images.filter((i: any) => i?.driveId) : [];
  if (!imgs.length) return NextResponse.json({ error: from ? "Nothing to split" : "No images" }, { status: 400 });
  const { data: sheetRow } = await db.from("line_sheets").select("current_version, client_id").eq("id", params.id).maybeSingle();
  // a card's design must be this client's
  let briefId: string | null = from?.brief_id || optionOf?.brief_id || null;
  if (!from && !optionOf && b.briefId) {
    const { data: brief } = await db.from("art_briefs").select("id, client_id").eq("id", String(b.briefId)).maybeSingle();
    if (!brief || (brief as any).client_id !== (sheetRow as any)?.client_id) return NextResponse.json({ error: "That folder isn't this client's" }, { status: 400 });
    briefId = (brief as any).id;
  }
  const live = ((sheetRow as any)?.current_version || 0) > 0;
  const { data: edge } = await db.from("line_sheet_items").select("sort").eq("sheet_id", params.id).order("sort", { ascending: !from && live }).limit(1).maybeSingle();
  const edgeSort = Number((edge as any)?.sort) || 0;
  // a split: just after its source (sorts are spaced by 10, so they fit; a
  // tie still orders by id); a fresh upload on a live sheet: above
  // everything; otherwise after everything
  const sortAt = (k: number) => from ? (Number(from.sort) || 0) + 1 + k : optionOf ? (Number(optionOf.sort) || 0) + 1 + k : live ? edgeSort - imgs.length + k : edgeSort + 1 + k;
  // an option of a card on a release goes live with it (lib/line-sheets releaseLive)
  const liveOption = !!optionOf && optionOf.added_in != null && await inPlanningRelease(db, optionOf.id);
  let nextNo = 0;
  if (from?.added_in != null || liveOption) {
    const { data: maxNo } = await db.from("line_sheet_items").select("item_no").eq("sheet_id", params.id).not("item_no", "is", null).order("item_no", { ascending: false }).limit(1).maybeSingle();
    nextNo = (((maxNo as any)?.item_no) || 0) + 1;
  }
  const rows = imgs.map((i: any, k: number) => ({
    // A plain upload is named by its file, minus the extension (Jon, Nov 2026:
    // mockups are saved with descriptive names). A split stays unnamed.
    sheet_id: params.id,
    // (a folder can name it instead: a file called by an id gets the folder's name)
    name: from ? null : (String(i.cardName || "").trim().slice(0, 140) || String(i.name || "").replace(/\.[a-z0-9]{2,5}$/i, "").trim().slice(0, 140) || null), sort: sortAt(k),
    // a split keeps a pending Replace's stand-in, so the client still sees a picture
    images: [{ id: newImageId(), driveId: String(i.driveId), name: i.name || null, ...(liveOption ? { live: true } : {}), ...(Number(i.size) > 0 ? { size: Number(i.size) } : {}), ...(from && i.replaces?.driveId ? { replaces: { driveId: String(i.replaces.driveId), name: i.replaces.name || null, ...(i.replaces.fromClient ? { fromClient: true } : {}) } } : {}), ...(from && i.fromClient ? { fromClient: true } : {}) }],
    ...(from?.added_in != null ? { added_in: from.added_in, item_no: nextNo++ } : {}),
    ...(liveOption ? { added_in: (sheetRow as any)?.current_version || 1, item_no: nextNo++ } : {}),
    ...(briefId ? { brief_id: briefId } : {}),
  }));
  const { data, error } = await db.from("line_sheet_items").insert(rows as never).select("*");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // the new cards exist: only now does the source let go of their pictures
  if (from) {
    const { error: trimErr } = await db.from("line_sheet_items").update({ images: [from.images[0]] } as never).eq("id", from.id);
    if (trimErr) {
      await db.from("line_sheet_items").delete().in("id", ((data || []) as any[]).map(r => r.id));
      return NextResponse.json({ error: trimErr.message }, { status: 500 });
    }
  }
  // an option joins its card's releases, right after it
  let releases: string[] = [];
  // each option lands right after the anchor, so add them last-first to keep their order
  if (optionOf) for (const it of [...((data || []) as any[])].sort((a, b) => b.sort - a.sort)) releases = await addOptionLines(db, optionOf.id, it.id);
  await db.from("line_sheets").update({ updated_at: new Date().toISOString() } as never).eq("id", params.id);
  return NextResponse.json({ items: data, releases, live: liveOption });
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await authed(params.id))) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const b = await req.json().catch(() => ({} as any));
  // Drag-to-reorder: { reorder: [{id, sort}] } — the list's new order.
  if (Array.isArray(b.reorder)) {
    const db = admin();
    for (const r of (b.reorder as any[]).slice(0, 500)) {
      if (!r?.id) continue;
      const { error } = await db.from("line_sheet_items").update({ sort: Number(r.sort) || 0 } as never).eq("id", r.id).eq("sheet_id", params.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    }
    await db.from("line_sheets").update({ updated_at: new Date().toISOString() } as never).eq("id", params.id);
    return NextResponse.json({ ok: true });
  }
  if (!b.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const db = admin();
  const { data: item } = await db.from("line_sheet_items").select("*").eq("id", b.id).eq("sheet_id", params.id).maybeSingle();
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Art locks (lib/line-sheets artLocked): an As is card, or any card on the
  // sheet's order, takes no art he hasn't seen. Grouping in art he's already
  // seen stays organizing.
  // the job a card was ordered on (mig 228 order_job_id), or null
  const onOrder = async (id: string): Promise<string | null> => {
    const { data } = await db.from("line_sheet_items").select("order_job_id").eq("id", id).maybeSingle();
    const jobId = (data as any)?.order_job_id;
    return jobId ? (await orderNumbers(db, [jobId]))[jobId] || "the order" : null;
  };
  // why `next` can't land on card `it`, or null: on the order, any picture
  // new to the card (production holds its own art, nothing else); As is,
  // any picture he hasn't seen
  const lockOf = async (it: any, next: any[]): Promise<string | null> => {
    const own = new Set(((it.images || []) as any[]).map(i => i.driveId));
    const job = await onOrder(it.id);
    if (job) return next.some(i => i?.driveId && !own.has(i.driveId)) ? artLocked(it, job) : null;
    return it.client_verdict === "asis" && await unseen(next, it.images || []) ? artLocked(it) : null;
  };
  const unseen = async (next: any[], have: any[]) => {
    const known = new Set(have.map((i: any) => i.driveId));
    const fresh = next.filter((i: any) => i?.driveId && !known.has(i.driveId));
    if (!fresh.length) return false;
    const published = await publishedImageIds(db, params.id);
    return fresh.some((i: any) => !published.has(i.driveId));
  };

  if (b.mergeFrom) {
    const { data: donor } = await db.from("line_sheet_items").select("*").eq("id", b.mergeFrom).eq("sheet_id", params.id).maybeSingle();
    if (!donor) return NextResponse.json({ error: "Merge source not found" }, { status: 404 });
    const merged = [ ...((item as any).images || []), ...((donor as any).images || []) ];
    // an ordered card can't be grouped away either: the order would keep a card the board dropped
    const donorJob = await onOrder((donor as any).id);
    if (donorJob) return NextResponse.json({ error: artLocked(donor as any, donorJob)! }, { status: 409 });
    for (const [it, other] of [[item, donor], [donor, item]] as any[][]) {
      const locked = await lockOf(it, other.images || []);
      if (locked) return NextResponse.json({ error: locked }, { status: 409 });
    }
    // Grouping is organizing (live): the client's verdict survives it. The
    // kept item inherits the donor's verdict, and separately its note, when
    // it has none of its own.
    const keepVerdict = (item as any).client_verdict ? {} : (donor as any).client_verdict ? {
      client_verdict: (donor as any).client_verdict, client_verdict_at: (donor as any).client_verdict_at,
      client_verdict_version: (donor as any).client_verdict_version, client_verdict_by: (donor as any).client_verdict_by,
      // the look that came with that verdict comes too (mig 214)
      client_seen_version: Math.max((item as any).client_seen_version || 0, (donor as any).client_seen_version || 0) || null,
    } : {};
    const keepNote = (item as any).client_note ? {} : (donor as any).client_note ? {
      client_note: (donor as any).client_note, client_note_version: (donor as any).client_note_version,
    } : {};
    // the donor's folder comes along: the kept card takes it when it has none,
    // or it folds into the kept card's when the donor was its last card
    // (lib/planner-folders: a folder is never stranded)
    const from = (donor as any).brief_id as string | null, into = (item as any).brief_id as string | null;
    const takeFolder = from && !into ? { brief_id: from } : {};
    if (from && into && from !== into && (await cardsIn(db, from)) <= 1) {
      try { await foldFolder(db, from, into); }
      catch (e: any) { return NextResponse.json({ error: `Couldn't bring its folder along: ${e?.message || e}` }, { status: 500 }); }
    }
    await db.from("line_sheet_items").update({ images: merged, name: pairName((item as any).name, (donor as any).name), ...keepVerdict, ...keepNote, ...takeFolder } as never).eq("id", b.id);
    if ((donor as any).added_in == null) await db.from("line_sheet_items").delete().eq("id", b.mergeFrom);
    else await db.from("line_sheet_items").update({ dropped: true } as never).eq("id", b.mergeFrom);
  }

  const patch: Record<string, any> = {};
  if (b.name !== undefined) patch.name = b.name ? String(b.name).trim().slice(0, 140) : null;
  if (b.sort !== undefined) patch.sort = Number(b.sort) || 0;
  if (b.images !== undefined && Array.isArray(b.images)) patch.images = b.images.filter((i: any) => i?.driveId).map((i: any) => ({ id: i.id || newImageId(), driveId: String(i.driveId), name: i.name || null, ...(Number(i.size) > 0 ? { size: Number(i.size) } : {}), ...(i.replaces?.driveId ? { replaces: { driveId: String(i.replaces.driveId), name: i.replaces.name || null, ...(i.replaces.fromClient ? { fromClient: true } : {}) } } : {}), ...(i.fromClient ? { fromClient: true } : {}) }));
  if (b.replaceImage) {
    const r = b.replaceImage, imgs: any[] = [...((item as any).images || [])];
    const at = Number(r.at);
    if (!Number.isInteger(at) || at < 0 || at >= imgs.length || !r.driveId) return NextResponse.json({ error: "Nothing to replace there" }, { status: 400 });
    const old = imgs[at];
    // what the client is looking at now: the old picture if it was published,
    // or whatever an unpublished earlier replacement was standing in for
    const published = await publishedImageIds(db, params.id);
    // (a picture the client shared keeps that mark as the stand-in: lib/line-sheets publishedImageIds)
    const shown = published.has(old.driveId) ? { driveId: old.driveId, name: old.name || null, ...(old.fromClient ? { fromClient: true } : {}) } : old.replaces || null;
    // on a release being planned it's live: he sees it now, asked again
    const live = (item as any).added_in != null && await inPlanningRelease(db, b.id);
    imgs[at] = { id: newImageId(), driveId: String(r.driveId), name: r.name || null, ...(Number(r.size) > 0 ? { size: Number(r.size) } : {}), ...(live ? { live: true } : shown ? { replaces: shown } : {}) };
    patch.images = imgs;
    if (live) {
      const { data: sh } = await db.from("line_sheets").select("current_version").eq("id", params.id).maybeSingle();
      Object.assign(patch, liveArtPatch(item as any, (sh as any)?.current_version || 1));
    }
  }
  if (patch.images) {
    const locked = await lockOf(item, patch.images);
    if (locked) return NextResponse.json({ error: locked }, { status: 409 });
    // nor does an ordered card lose a picture: the order still makes it
    const job = await onOrder(b.id);
    const keeps = new Set((patch.images as any[]).map(i => i.driveId));
    if (job && ((item as any).images || []).some((i: any) => !keeps.has(i.driveId))) return NextResponse.json({ error: artLocked(item as any, job) }, { status: 409 });
  }
  if (b.verdict !== undefined) {
    const v = b.verdict ?? null;
    if (v !== null && !(SETTABLE_VERDICTS as readonly string[]).includes(v)) return NextResponse.json({ error: "Bad verdict" }, { status: 400 });
    const { data: sh } = await db.from("line_sheets").select("current_version").eq("id", params.id).maybeSingle();
    const version = (sh as any)?.current_version || 0;
    const note = String(b.note || "").replace(/\s*\n\s*/g, " ").trim().slice(0, 500) || null;
    if (v === "change" && !note) return NextResponse.json({ error: "Say what should change" }, { status: 400 });
    // an As is card already on the order stays As is here: its art is with
    // production now, and a new version would never reach the order (it
    // only takes cards it doesn't have yet)
    if ((item as any).client_verdict === "asis" && v !== "asis") {
      const job = await onOrder(b.id);
      if (job) return NextResponse.json({ error: artLocked(item as any, job)! }, { status: 409 });
    }
    Object.assign(patch, verdictPatch(v, "hpd", version));
    if (note) { patch.client_note = note; patch.client_note_version = version; }
  } else if (b.note !== undefined) {
    // the note on its own, reworded by HPD (e.g. what they texted); a Change
    // can't lose its note
    const note = String(b.note || "").replace(/\s*\n\s*/g, " ").trim().slice(0, 500) || null;
    if (!note && (item as any).client_verdict === "change") return NextResponse.json({ error: "A Change needs its note" }, { status: 400 });
    const { data: sh } = await db.from("line_sheets").select("current_version").eq("id", params.id).maybeSingle();
    patch.client_note = note; patch.client_note_version = note ? ((sh as any)?.current_version || 0) : null;
  }
  if (b.drop) { patch.dropped = true; }
  if (b.restore) { patch.dropped = false; patch.dropped_in = null; }
  if (Object.keys(patch).length) {
    const { error } = await db.from("line_sheet_items").update(patch as never).eq("id", b.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }
  // a Pass takes it out of the releases being planned; the card stays (Passed)
  if (b.verdict === "pass" && (item as any).client_verdict !== "pass") await passOutOfReleases(db, b.id, "ops");
  await db.from("line_sheets").update({ updated_at: new Date().toISOString() } as never).eq("id", params.id);
  const { data: fresh } = await db.from("line_sheet_items").select("*").eq("id", b.id).maybeSingle();
  return NextResponse.json({ item: fresh || null });
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await authed(params.id))) return NextResponse.json({ error: "Sign in" }, { status: 401 });
  const b = await req.json().catch(() => ({} as any));
  const db = admin();
  const { data: item } = await db.from("line_sheet_items").select("id, added_in, brief_id").eq("id", b.id).eq("sheet_id", params.id).maybeSingle();
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if ((item as any).added_in != null) return NextResponse.json({ error: "Published items drop, they don't delete" }, { status: 409 });
  // its folder's last card, and the folder still holds files or an order: the
  // card drops instead (restorable), so they stay reachable (lib/planner-folders)
  const folder = (item as any).brief_id as string | null;
  if (folder && (await cardsIn(db, folder)) <= 1) {
    const h = await folderHolds(db, folder);
    if (h.files + h.orders + h.other) {
      const { error } = await db.from("line_sheet_items").update({ dropped: true } as never).eq("id", b.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, dropped: true });
    }
  }
  const { error } = await db.from("line_sheet_items").delete().eq("id", b.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (folder) await dropEmptyFolder(db, folder).catch(() => {});
  return NextResponse.json({ ok: true });
}
