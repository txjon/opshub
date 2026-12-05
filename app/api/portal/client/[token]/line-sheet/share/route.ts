import { NextRequest, NextResponse } from "next/server";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { hubClientLookup } from "@/lib/hub-client";
import { clientBoard, newImageId, verdictPatch } from "@/lib/line-sheets";
import { createResumableUploadSession } from "@/lib/drive-resumable";
import { getDriveToken, getOrCreateNestedFolder } from "@/lib/drive-token";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { logPlannerEvent } from "@/lib/planner-events";
import { ensureCardFolder } from "@/lib/planner-folders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// SHARE SOMETHING → THE PLANNER (Jon, Nov 28 2026). A client's shared
// pictures land on his planner as ONE card, live at once (fromClient: he
// has seen it, lib/line-sheets publishedImageIds): no note → Concepts, a
// note → Changes asked (a Change with his words).
// POST { upload: { file_name, mime_type } } → { uploadUrl } a Drive upload
//      into the client's planner folder; the browser PUTs the bytes there
// POST { title?, note?, files: [{ driveId, name }] } → { cardId }
// Every file he shares is also a file in the card's folder (Dec 5 2026: five
// jersey mockups showed as one tile there, the card's face), the same way
// HPD's uploads are: the folder holds the files, the card shows them.
const admin = () => createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
// keyed by the client id too: two clients with the same name never share a folder
const folder = (c: { id: string; name: string }) => ["Planner", `${c.name || "Client"} ${String(c.id).slice(0, 8)}`, "Shared"];
// pictures and PDFs; never SVG (it can carry script and is served inline)
const OK_TYPE = (raw: string) => { const m = String(raw || "").split(";")[0].trim().toLowerCase(); return (m.startsWith("image/") && m !== "image/svg+xml") || m === "application/pdf"; };

export async function POST(req: NextRequest, { params }: { params: { token: string } }) {
  try {
    const db = admin();
    const { data: client } = await hubClientLookup(db, params.token, "id, name, portal_features");
    if (!client) return NextResponse.json({ error: "Invalid link" }, { status: 404 });
    if (!Array.isArray((client as any).portal_features) || !(client as any).portal_features.includes("releases")) return NextResponse.json({ error: "Not available" }, { status: 403 });
    const sheet = await clientBoard(db, (client as any).id);
    if (!sheet) return NextResponse.json({ error: "Your planner isn't open yet" }, { status: 404 });
    const name = String((client as any).name || "");
    const b = await req.json().catch(() => ({} as any));

    if (b.upload) {
      const fileName = String(b.upload.file_name || "").slice(0, 200);
      const mime = String(b.upload.mime_type || "");
      if (!fileName) return NextResponse.json({ error: "file_name required" }, { status: 400 });
      if (!OK_TYPE(mime)) return NextResponse.json({ error: "Pictures or PDFs only" }, { status: 400 });
      const { uploadUrl } = await createResumableUploadSession({ folderSegments: folder({ id: (client as any).id, name }), fileName, mimeType: mime });
      return NextResponse.json({ uploadUrl });
    }

    const files: { driveId: string; name: string | null; mime?: string; size?: number }[] = (Array.isArray(b.files) ? b.files : [])
      .filter((f: any) => f?.driveId).slice(0, 12).map((f: any) => ({ driveId: String(f.driveId), name: f.name ? String(f.name).slice(0, 200) : null }));
    if (!files.length) return NextResponse.json({ error: "Add a picture" }, { status: 400 });
    // the caller names Drive ids the server never saw: each must sit in THIS
    // client's planner folder (the upload above), or it's refused
    const token = await getDriveToken();
    const home = await getOrCreateNestedFolder(token, folder({ id: (client as any).id, name }));
    for (const f of files) {
      const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.driveId)}?fields=parents,mimeType,size`, { headers: { Authorization: `Bearer ${token}` } });
      const meta = r.ok ? await r.json().catch(() => null) : null;
      if (!meta || !(meta.parents || []).includes(home) || !OK_TYPE(String(meta.mimeType || ""))) return NextResponse.json({ error: "A picture didn't upload. Try again." }, { status: 400 });
      f.mime = String(meta.mimeType); f.size = Number(meta.size) || 0;
    }
    // staff on the client's link: it saves, but as HPD (like an answer)
    let staff = false;
    try { const { data: { user } } = await (await createServerClient()).auth.getUser(); staff = !!user; } catch { staff = false; }
    const v = sheet.current_version;
    const title = String(b.title || "").trim().slice(0, 140) || (files[0].name || "").replace(/\.[a-z0-9]{2,5}$/i, "").trim().slice(0, 140) || null;
    const note = String(b.note || "").replace(/\s*\n\s*/g, " ").trim().slice(0, 500) || null;
    const { data: top } = await db.from("line_sheet_items").select("sort").eq("sheet_id", sheet.id).order("sort", { ascending: true }).limit(1).maybeSingle();
    const row: Record<string, any> = {
      sheet_id: sheet.id, name: title, sort: (Number((top as any)?.sort) || 0) - 1,
      images: files.map(f => ({ id: newImageId(), driveId: f.driveId, name: f.name, fromClient: true })),
      // live now: on the sheet since this version; his own share is already
      // seen (no NEW badge). HPD on his link never counts as him looking.
      added_in: v, ...(staff ? {} : { client_seen_version: v }),
      ...(note ? { ...verdictPatch("change", staff ? "hpd" : "client", v), client_note: note, client_note_version: v } : {}),
    };
    // its permanent number, the next free one (retry once if two land together)
    let card: any = null, lastErr = "";
    for (let tries = 0; tries < 2 && !card; tries++) {
      const { data: maxNo } = await db.from("line_sheet_items").select("item_no").eq("sheet_id", sheet.id).not("item_no", "is", null).order("item_no", { ascending: false }).limit(1).maybeSingle();
      const { data, error } = await db.from("line_sheet_items").insert({ ...row, item_no: ((maxNo as any)?.item_no || 0) + 1 } as never).select("id").single();
      if (data) card = data; else lastErr = error?.message || "Couldn't add it";
    }
    if (!card) return NextResponse.json({ error: lastErr }, { status: 500 });
    // his files in the card's folder (the card is already up: a failure here
    // leaves it as it was and says so in the log, never undoes his share)
    try {
      const folderId = await ensureCardFolder(db, { id: card.id, name: title, brief_id: null }, (client as any).id);
      const { error } = await db.from("art_brief_files").insert(files.map(f => ({
        brief_id: folderId, file_name: f.name || "Shared file", drive_file_id: f.driveId,
        mime_type: f.mime || null, file_size: f.size || null, kind: "client_intake", uploader_role: staff ? "hpd" : "client",
      })) as never);
      if (error) throw new Error(error.message);
    } catch (e: any) { console.error("[planner share] folder files:", card.id, e?.message); }
    await db.from("line_sheets").update({ updated_at: new Date().toISOString(), ...(staff ? {} : { client_updated_at: new Date().toISOString() }) } as never).eq("id", sheet.id);
    // the team hears through the client digest (lib/planner-events)
    if (!staff) await logPlannerEvent(db, { sheet_id: sheet.id, item_id: card.id, kind: "share", note });
    return NextResponse.json({ ok: true, cardId: card.id, landed: note ? "change" : "concepts" });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}
