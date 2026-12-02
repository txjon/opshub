import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { studioUser, lineSheetInCompany } from "@/lib/studio-access";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { removeBriefFile } from "@/lib/brief-files-server";
import { isPsdFile, generatePsdPreview } from "@/lib/psd-preview-server";
import { cardsIn } from "@/lib/planner-folders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// A CARD'S FOLDER (mig 225, Nov 29 2026: the Studio rebuild, step 1). The
// folder is the card's design (an art_brief, internal_only, source
// "planner"): working files on top (HPD's and the designer's, never the
// client's view), the cards that show it on the board below. A card with no
// design is its own folder; the design is made the first time something
// joins it (a working file, another card, a name). Addressed by the card.
// GET  ?card= → { design, files, cardIds, thread } (thread = the old Studio conversation, if it had one)
// POST { card, addFile: { driveId, name, mime, size } } a working file → { picture } what the board can show of it
//      { card, join: otherCardId }   that card becomes a variant of this design
//      { card, leave: true }         the card leaves its design (its own folder again)
//      { card, title }               names the design (made now if it has none) → { design }
//      { card, removeFile: fileId }  a working file goes (Drive trash when nothing else uses it)
// New board cards and mockup swaps go through ../items (one card path).
const admin = () => createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

async function ctx(sheetId: string, cardId: string) {
  const supabase = await createClient();
  if (!(await studioUser(supabase))) return { error: NextResponse.json({ error: "Sign in" }, { status: 401 }) };
  const db = admin();
  if (!(await lineSheetInCompany(db, sheetId))) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  const { data: card } = await db.from("line_sheet_items").select("id, name, brief_id, sheet_id, line_sheets!inner(client_id, archived_at)").eq("id", cardId || "").eq("sheet_id", sheetId).maybeSingle();
  if (!card) return { error: NextResponse.json({ error: "Card not found" }, { status: 404 }) };
  return { db, card: card as any };
}

// the card's design, made now if it has none
async function ensureDesign(db: any, card: any): Promise<string> {
  if (card.brief_id) return card.brief_id;
  const { data, error } = await db.from("art_briefs").insert({
    client_id: card.line_sheets.client_id, title: card.name || "Untitled", state: "working", source: "planner", internal_only: true,
  } as never).select("id").single();
  if (error || !data) throw new Error(error?.message || "Couldn't make the folder");
  const { error: linkErr } = await db.from("line_sheet_items").update({ brief_id: (data as any).id } as never).eq("id", card.id).is("brief_id", null);
  if (linkErr) throw new Error(linkErr.message);
  // two opens racing: whichever design the card ended up with wins
  const { data: now } = await db.from("line_sheet_items").select("brief_id").eq("id", card.id).single();
  const won = (now as any)?.brief_id || (data as any).id;
  if (won !== (data as any).id) await db.from("art_briefs").delete().eq("id", (data as any).id);
  card.brief_id = won;
  return won;
}

const who = (role: string | null) => role === "designer" ? "designer" : role === "client" ? "client" : "hpd";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const c = await ctx(params.id, req.nextUrl.searchParams.get("card") || "");
  if ("error" in c) return c.error;
  const { db, card } = c;
  if (!card.brief_id) return NextResponse.json({ design: null, files: [], cardIds: [card.id] });
  const [{ data: design }, { data: files, error: fErr }, { data: cards, error: cErr }, { data: thread, error: tErr }] = await Promise.all([
    db.from("art_briefs").select("id, title").eq("id", card.brief_id).maybeSingle(),
    db.from("art_brief_files").select("id, file_name, mime_type, drive_file_id, preview_drive_file_id, uploader_role, created_at").eq("brief_id", card.brief_id).order("created_at", { ascending: true }).range(0, 999),
    db.from("line_sheet_items").select("id").eq("sheet_id", params.id).eq("brief_id", card.brief_id).eq("dropped", false).range(0, 999),
    // the conversation it carried from the old Studio (kept for HPD when a
    // client moved to the Planner, Dec 2 2026): read-only here
    db.from("art_brief_messages").select("id, sender_role, sender_name, message, created_at").eq("brief_id", card.brief_id).order("created_at", { ascending: true }).range(0, 999),
  ]);
  if (fErr || cErr || tErr) return NextResponse.json({ error: (fErr || cErr || tErr)!.message }, { status: 500 });
  return NextResponse.json({
    design,
    files: ((files || []) as any[]).map(f => ({
      id: f.id, name: f.file_name, mime: f.mime_type, driveId: f.drive_file_id,
      // what a thumbnail and the board can show: a PSD's flat preview, once it's made
      picture: f.preview_drive_file_id || (!isPsdFile(f.file_name, f.mime_type) && String(f.mime_type || "").startsWith("image/") && !["image/svg+xml", "image/tiff"].includes(String(f.mime_type)) ? f.drive_file_id : null),
      who: who(f.uploader_role), at: f.created_at,
    })),
    cardIds: ((cards || []) as any[]).map(x => x.id),
    thread: ((thread || []) as any[]).map(m => ({ id: m.id, who: who(m.sender_role), name: m.sender_name || null, text: m.message || "", at: m.created_at })),
  });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const b = await req.json().catch(() => ({} as any));
  const c = await ctx(params.id, String(b.card || ""));
  if ("error" in c) return c.error;
  const { db, card } = c;
  if (card.line_sheets.archived_at) return NextResponse.json({ error: "Unarchive the planner first" }, { status: 409 });
  try {
    if (b.addFile) {
      const f = b.addFile;
      if (!f.driveId || !f.name) return NextResponse.json({ error: "No file" }, { status: 400 });
      const designId = await ensureDesign(db, card);
      const { data: row, error } = await db.from("art_brief_files").insert({
        brief_id: designId, file_name: String(f.name).slice(0, 200), drive_file_id: String(f.driveId),
        mime_type: f.mime ? String(f.mime) : null, file_size: Number(f.size) > 0 ? Number(f.size) : null,
        kind: "wip", uploader_role: "hpd",
      } as never).select("id").single();
      if (error || !row) return NextResponse.json({ error: error?.message || "Couldn't add it" }, { status: 500 });
      // a PSD can't thumbnail raw: render its flat preview
      const psd = isPsdFile(f.name, f.mime);
      let previewId: string | null = null;
      if (psd) {
        try {
          previewId = await generatePsdPreview(String(f.driveId), String(f.name));
          if (previewId) await db.from("art_brief_files").update({ preview_drive_file_id: previewId } as never).eq("id", (row as any).id);
        } catch {}
      }
      // what the board can show of it (the GET's rule): a PSD's preview, a flat picture, or nothing
      const m = String(f.mime || "").toLowerCase();
      const picture = previewId || (!psd && m.startsWith("image/") && m !== "image/svg+xml" && m !== "image/tiff" ? String(f.driveId) : null);
      return NextResponse.json({ ok: true, design: designId, fileId: (row as any).id, picture });
    }
    if (b.join) {
      const { data: other } = await db.from("line_sheet_items").select("id").eq("id", String(b.join)).eq("sheet_id", params.id).maybeSingle();
      if (!other) return NextResponse.json({ error: "That card isn't on this planner" }, { status: 404 });
      if (String(b.join) === card.id) return NextResponse.json({ ok: true });
      const designId = await ensureDesign(db, card);
      const { error } = await db.from("line_sheet_items").update({ brief_id: designId } as never).eq("id", String(b.join));
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, design: designId });
    }
    if (b.leave) {
      // a folder's last card has nothing to leave: its files would have no way in (lib/planner-folders)
      if (!card.brief_id) return NextResponse.json({ ok: true });
      if ((await cardsIn(db, card.brief_id)) <= 1) return NextResponse.json({ error: "It's the only card in this folder, so there's nothing to leave." }, { status: 409 });
      const { error } = await db.from("line_sheet_items").update({ brief_id: null } as never).eq("id", card.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }
    if (b.title !== undefined) {
      const title = String(b.title || "").replace(/\s+/g, " ").trim().slice(0, 140);
      if (!title) return NextResponse.json({ error: "Name it" }, { status: 400 });
      const designId = await ensureDesign(db, card);
      const { error } = await db.from("art_briefs").update({ title, updated_at: new Date().toISOString() } as never).eq("id", designId);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, design: designId });
    }
    if (b.removeFile) {
      const { data: f } = await db.from("art_brief_files").select("id, brief_id").eq("id", String(b.removeFile)).maybeSingle();
      if (!f || !card.brief_id || (f as any).brief_id !== card.brief_id) return NextResponse.json({ error: "Not in this folder" }, { status: 404 });
      const err = await removeBriefFile(db, (f as any).id, { trash: true });
      if (err) return NextResponse.json({ error: err }, { status: 500 });
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "Nothing to do" }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}
