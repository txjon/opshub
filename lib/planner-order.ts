// PLANNER → ORDER (Dec 3 2026, Jon; first product: Forward's Fantasy Hat).
// A board orders as often as it likes. Pick cards, then "Create order for
// selected" opens ONE screen. For each card you name the product, and that
// name carries through production and the web product. You tick the files
// that go to production. Create order makes a NEW intake job each time, so a
// standalone product can go now while a pre-order is still being planned.
//
// - The card records the job it went on (line_sheet_items.order_job_id,
//   mig 228). That is the one link. Ordering takes the card off the board;
//   its job is where it lives now.
// - The product name renames the card and every picked file, in Drive too:
//   "<Name> - Mockup.png", "<Name> - Art.pdf" (then "Art 2", …).
// - The card's picture goes on as the item's mockup. Other picked files go on
//   as client art (prepress comes next, on the job; nothing here is print-ready).
// - Unticked working files go to Drive's trash, but ONLY when no other card on
//   the board still uses the folder (Jon: "this is right"). A card that is
//   off the board, passed or already ordered doesn't count. While another
//   card still uses the folder, its files stay.
// - Any As is card can be ordered, published or not: ordering is HPD's call
//   and the client approves the quote (Fantasy Hat was an unpublished As is).
// - A card on a release orders AS THAT RELEASE'S LINE (Dec 10 2026, Jon: "I
//   spec'd sizes in the planner, I spec'd prices in the release. neither
//   carried over to the order"). The job joins the release (jobs.release_id),
//   each item points home (items.release_slot_id) with the line's sizes
//   (zero-quantity buy-sheet rows: the run is sized on the job) and its
//   retail (client_retail_per_unit). The line takes the item (slot.item_id:
//   the release now reads it as in production, and later buys copy it) and
//   the product name (slot.format: the name sales match on). The card stays
//   in its release section, marked Ordered (lib/line-sheets boardReleases).
import { renameFile } from "@/lib/google-drive";
import { removeBriefFile } from "@/lib/brief-files-server";
import { logJobActivityServer } from "@/lib/notify-server";
import { suggestName, cleanName, extOf, productFileNames } from "@/lib/planner-order-names";

export type DraftFile = { driveId: string; thumbId: string; name: string; face: boolean };
// the release line a card orders as: what the order takes from it
export type DraftLine = { slotId: string; releaseId: string; release: string; sizes: string[] | null; retail: number | null };
export type DraftCard = {
  id: string; itemNo: number | null; name: string; picture: string | null;
  line: DraftLine | null;            // the release line it orders as, or null (a standalone product)
  blocked: string | null;            // why it can't be ordered, or null
  folderId: string | null;
  files: DraftFile[];                // the card's picture first, then the folder's working files
  othersUsingFolder: number;         // live cards outside this pick that share the folder
};
export type OrderPick = { id: string; name: string; files: string[] };   // files = driveIds

const mimeOf = (name: string) => ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".pdf": "application/pdf" } as Record<string, string>)[extOf(name)] || null;

function blockedWhy(c: any): string | null {
  const who = c.item_no != null ? `#${String(c.item_no).padStart(2, "0")}` : (c.name || "This card");
  if (c.order_job_id) return `${who} is already on an order`;
  if (c.dropped) return `${who} is off the board`;
  if (c.client_verdict !== "asis") return `${who} isn't As is yet`;
  return null;
}

// Live cards outside `exclude` that still use the folder: on the board, not
// passed, not ordered. Any of them keeps the folder's files.
async function othersUsing(db: any, briefId: string, exclude: Set<string>): Promise<number> {
  const { data, error } = await db.from("line_sheet_items").select("id, client_verdict")
    .eq("brief_id", briefId).eq("dropped", false).is("order_job_id", null).range(0, 999);
  if (error) return 1;   // a lookup we couldn't run keeps the files
  return ((data || []) as any[]).filter(c => !exclude.has(c.id) && c.client_verdict !== "pass").length;
}

// Each card's line on an open release that hasn't been ordered yet. The
// release the order was started from wins; otherwise a card on exactly one
// open release orders as that line. On two or more, and none named, it orders
// standalone (no guess).
const LINE_RELEASES = ["building", "ready", "live", "closed"];
async function releaseLines(db: any, cardIds: string[], releaseId?: string | null): Promise<Map<string, DraftLine>> {
  const out = new Map<string, DraftLine>();
  if (!cardIds.length) return out;
  const { data } = await db.from("release_slots").select("id, release_id, line_sheet_item_id, sizes, retail, releases!inner(title, status)")
    .in("line_sheet_item_id", cardIds).is("item_id", null).in("releases.status", LINE_RELEASES).range(0, 999);
  const byCard = new Map<string, any[]>();
  for (const s of (data || []) as any[]) byCard.set(s.line_sheet_item_id, [...(byCard.get(s.line_sheet_item_id) || []), s]);
  byCard.forEach((list, cardId) => {
    const s = (releaseId ? list.find(x => x.release_id === releaseId) : null) || (list.length === 1 ? list[0] : null);
    if (s) out.set(cardId, { slotId: s.id, releaseId: s.release_id, release: s.releases?.title || "the release", sizes: Array.isArray(s.sizes) && s.sizes.length ? s.sizes : null, retail: s.retail != null ? Number(s.retail) : null });
  });
  return out;
}

export async function orderDraft(db: any, sheetId: string, cardIds: string[], releaseId?: string | null): Promise<DraftCard[]> {
  const ids = Array.from(new Set(cardIds.filter(Boolean)));
  if (!ids.length) return [];
  const { data: cards } = await db.from("line_sheet_items").select("*").eq("sheet_id", sheetId).in("id", ids);
  const lines = await releaseLines(db, ids, releaseId);
  const rows = ((cards || []) as any[]).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  const picked = new Set(rows.map(c => c.id));
  const out: DraftCard[] = [];
  for (const c of rows) {
    const faces = ((c.images || []) as any[]).filter(i => i?.driveId);
    const files: DraftFile[] = faces.map(i => ({ driveId: i.driveId, thumbId: i.driveId, name: i.name || "mockup.png", face: true }));
    let others = 0;
    if (c.brief_id) {
      const { data: wf } = await db.from("art_brief_files").select("drive_file_id, preview_drive_file_id, file_name")
        .eq("brief_id", c.brief_id).order("created_at", { ascending: true }).range(0, 999);
      for (const f of (wf || []) as any[]) {
        if (!f.drive_file_id || files.some(x => x.driveId === f.drive_file_id)) continue;
        files.push({ driveId: f.drive_file_id, thumbId: f.preview_drive_file_id || f.drive_file_id, name: f.file_name || "file", face: false });
      }
      others = await othersUsing(db, c.brief_id, picked);
    }
    out.push({
      id: c.id, itemNo: c.item_no ?? null, name: suggestName(c.name), picture: faces[0]?.driveId || null, line: lines.get(c.id) || null,
      blocked: blockedWhy(c), folderId: c.brief_id || null, files, othersUsingFolder: others,
    });
  }
  return out;
}

export type OrderResult = { jobId: string; jobNumber: string; items: number; trashed: number; warnings: string[] };

export async function createPlannerOrder(db: any, sheetId: string, picks: OrderPick[], releaseId?: string | null): Promise<OrderResult | { error: string; status: number }> {
  if (!picks.length) return { error: "Pick a card to order", status: 400 };
  for (const p of picks) if (!cleanName(p.name || "")) return { error: "Every product needs a name", status: 400 };
  const draft = await orderDraft(db, sheetId, picks.map(p => p.id), releaseId);
  if (draft.length !== picks.length) return { error: "A card wasn't found on this board", status: 404 };
  const blocked = draft.find(d => d.blocked);
  if (blocked) return { error: blocked.blocked!, status: 409 };
  const byId = new Map(draft.map(d => [d.id, d]));
  for (const p of picks) {
    const known = new Set(byId.get(p.id)!.files.map(f => f.driveId));
    if (p.files.some(f => !known.has(f))) return { error: "A picked file isn't in that card's folder any more. Reopen and try again.", status: 409 };
  }

  const { data: sheet } = await db.from("line_sheets").select("id, title, client_id, clients(name, company_id, default_terms)").eq("id", sheetId).single();
  if (!sheet) return { error: "Not found", status: 404 };
  const s: any = sheet;
  const names = picks.map(p => cleanName(p.name));

  // Terms/route/type ride from the client's latest job, like the release cut.
  const { data: last } = await db.from("jobs").select("id, job_type, payment_terms, shipping_route")
    .eq("client_id", s.client_id).order("created_at", { ascending: false }).limit(1);
  const lastJob = ((last || []) as any[])[0];
  // every picked card a line of ONE release: the order is that release's
  // (its title, jobs.release_id). Mixed or standalone: no release on the job;
  // each item still points at its own line.
  const relIds = Array.from(new Set(draft.map(d => d.line?.releaseId || "")));
  const release = relIds.length === 1 && relIds[0] ? draft[0].line! : null;
  const { data: job, error: jErr } = await db.from("jobs").insert({
    title: release ? release.release : names.length === 1 ? names[0] : `${names[0]} + ${names.length - 1} more`,
    job_type: lastJob?.job_type || "corporate", phase: "intake",
    payment_terms: lastJob?.payment_terms || s.clients?.default_terms || null,
    shipping_route: lastJob?.shipping_route || null,
    client_id: s.client_id, company_id: s.clients?.company_id || null, release_id: release?.releaseId || null,
    job_number: "", quote_approved: false,
    type_meta: { source: "line_sheet", line_sheet_id: s.id, ...(release ? { release_id: release.releaseId, release_title: release.release } : {}) },
  } as never).select("id, job_number").single();
  if (jErr || !job) return { error: jErr?.message || "Couldn't create the order", status: 500 };
  const jobId = (job as any).id as string, jobNumber = (job as any).job_number as string;

  // Claim the cards. Two presses at once: only one job gets each card; the
  // loser undoes its claim and its empty job.
  // Ordered = off the board (Jon, Dec 3: "the intake made it a product that
  // no longer needs to be on this board"). It lives on the job now, and in the
  // client's catalog once it runs (lib/run-gate). The board's off-the-board
  // list links it to its order.
  const { data: claimed } = await db.from("line_sheet_items").update({ order_job_id: jobId, dropped: true } as never)
    .in("id", picks.map(p => p.id)).is("order_job_id", null).select("id");
  if (((claimed || []) as any[]).length !== picks.length) {
    await db.from("line_sheet_items").update({ order_job_id: null, dropped: false } as never).eq("order_job_id", jobId);
    await db.from("jobs").delete().eq("id", jobId);
    return { error: "Someone just ordered one of these cards. Reload the board.", status: 409 };
  }

  if (lastJob?.id) {
    const { data: cs } = await db.from("job_contacts").select("contact_id, role_on_job").eq("job_id", lastJob.id);
    if ((cs || []).length) await db.from("job_contacts").insert((cs as any[]).map(c => ({ job_id: jobId, contact_id: c.contact_id, role_on_job: c.role_on_job })) as never);
  }

  const warnings: string[] = [];
  const keptByFolder = new Map<string, Set<string>>();   // folder → driveIds going to production
  let sort = 0, made = 0;
  for (const [n, p] of picks.entries()) {
    const d = byId.get(p.id)!;
    const name = names[n];
    const { data: card } = await db.from("line_sheet_items").select("item_no, images").eq("id", p.id).single();
    const no = (card as any)?.item_no != null ? `#${String((card as any).item_no).padStart(2, "0")}` : "";
    const line = d.line;
    const { data: item, error: iErr } = await db.from("items").insert({
      job_id: jobId, company_id: s.clients?.company_id || undefined, name, status: "tbd", sort_order: sort++, pipeline_stage: null,
      notes: `From the Planner${no ? ` ${no}` : ""}`,
      ...(line ? { release_slot_id: line.slotId, client_retail_per_unit: line.retail } : {}),
    } as never).select("id").single();
    if (iErr || !item) { warnings.push(`${name}: the item didn't save. Add it on ${jobNumber}.`); continue; }
    made++;
    if (line) {
      const w = await joinLine(db, (item as any).id, line, name);
      if (w) warnings.push(`${name}: ${w}`);
    }

    // rename: "<Name> - Mockup.png", "<Name> - Art.pdf", then numbered
    const files = p.files.map(driveId => d.files.find(x => x.driveId === driveId)!);
    const newNames = productFileNames(name, files);
    const renamed = new Map<string, string>();
    for (const [k, f] of files.entries()) {
      const driveId = f.driveId, fileName = newNames[k];
      renamed.set(driveId, fileName);
      try { await renameFile(driveId, fileName); } catch { warnings.push(`${fileName}: Drive kept its old name`); }
      const { error: fErr } = await db.from("item_files").insert({
        item_id: (item as any).id, file_name: fileName, stage: f.face ? "mockup" : "client_art",
        drive_file_id: driveId, drive_link: `https://drive.google.com/file/d/${driveId}/view`,
        mime_type: mimeOf(f.name), approval: "none",
      } as never);
      if (fErr) warnings.push(`${fileName} didn't attach. Add it on ${jobNumber}.`);
    }
    // the card and its folder take the product's name too
    const images = (((card as any)?.images || []) as any[]).map(i => renamed.has(i?.driveId) ? { ...i, name: renamed.get(i.driveId) } : i);
    await db.from("line_sheet_items").update({ name, images } as never).eq("id", p.id);
    if (d.folderId) {
      for (const [driveId, fileName] of Array.from(renamed)) await db.from("art_brief_files").update({ file_name: fileName } as never).eq("brief_id", d.folderId).eq("drive_file_id", driveId);
      const kept = keptByFolder.get(d.folderId) || new Set<string>();
      p.files.forEach(f => kept.add(f));
      keptByFolder.set(d.folderId, kept);
    }
  }

  // Leftovers: trash a folder's unticked files only once no card outside this
  // order still uses it. removeBriefFile reference-counts every Drive file
  // (items, cards, designer orders), so a file in use anywhere else survives.
  let trashed = 0;
  const picked = new Set(picks.map(p => p.id));
  for (const d of draft) {
    if (!d.folderId) continue;
    if (!keptByFolder.has(d.folderId)) keptByFolder.set(d.folderId, new Set());
  }
  for (const [folderId, kept] of Array.from(keptByFolder)) {
    if (await othersUsing(db, folderId, picked) > 0) continue;
    const { data: wf } = await db.from("art_brief_files").select("id, drive_file_id").eq("brief_id", folderId).range(0, 999);
    for (const f of (wf || []) as any[]) {
      if (kept.has(f.drive_file_id)) continue;
      const err = await removeBriefFile(db, f.id, { trash: true });
      if (err) warnings.push(`A leftover file wasn't removed: ${err}`); else trashed++;
    }
  }

  try {
    await logJobActivityServer(jobId, `Job created from ${s.clients?.name ? `${s.clients.name}'s ` : "the "}Planner: ${names.join(", ")}.${trashed ? ` ${trashed} leftover working file${trashed === 1 ? "" : "s"} trashed.` : ""}`);
  } catch {}
  return { jobId, jobNumber, items: made, trashed, warnings };
}

// An ordered item takes its release line: the line's sizes go on the item's
// buy sheet at zero (the run is sized on the job), and the line takes the
// item and the product name. Also the repair path for an order made before
// this existed (scripts). Returns a warning, or null.
export async function joinLine(db: any, itemId: string, line: DraftLine, name: string): Promise<string | null> {
  if (line.sizes?.length) {
    const { error } = await db.from("buy_sheet_lines").upsert(line.sizes.map(size => ({
      item_id: itemId, size, qty_ordered: 0, qty_shipped_from_vendor: 0, qty_received_at_hpd: 0, qty_shipped_to_customer: 0,
    })) as never, { onConflict: "item_id,size", ignoreDuplicates: true });
    if (error) return "its sizes didn't carry over. Add them on the order.";
  }
  const { error } = await db.from("release_slots").update({ item_id: itemId, format: name } as never).eq("id", line.slotId);
  if (error) return `it didn't link to ${line.release}.`;
  return null;
}

// The job number each ordered card went on, for the board's labels and locks.
export async function orderNumbers(db: any, jobIds: string[]): Promise<Record<string, string>> {
  const ids = Array.from(new Set(jobIds.filter(Boolean)));
  if (!ids.length) return {};
  const { data } = await db.from("jobs").select("id, job_number").in("id", ids);
  return Object.fromEntries(((data || []) as any[]).map(j => [j.id, j.job_number]));
}
