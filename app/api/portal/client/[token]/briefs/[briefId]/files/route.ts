import { NextRequest, NextResponse } from "next/server";
import { createClient as createAdmin } from "@supabase/supabase-js";
import { getDriveToken, getReceivingFolderId } from "@/lib/drive-token";
import { notifyTeamServer, logJobActivityServer } from "@/lib/notify-server";
import { hubClientLookup, oldStudioClosed } from "@/lib/hub-client";
import { deleteDriveFileIfUnreferenced } from "@/lib/google-drive-refs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

function admin() {
  return createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

async function verifyAccess(token: string, briefId: string) {
  const db = admin();
  const { data: client } = await hubClientLookup(db, token, "id, name");
  if (!client) return null;
  const { data: brief } = await db.from("art_briefs")
    .select("id, title, client_id, job_id")
    .eq("id", briefId)
    .single();
  if (!brief || brief.client_id !== client.id) return null;
  return { db, client, brief };
}

// POST — client uploads a reference image or supporting file.
// Always kind='reference', uploader_role='client'. No state changes — this is
// informational input to HPD + designer, not a state-advancing event.
export async function POST(req: NextRequest, { params }: { params: { token: string; briefId: string } }) {
  const closed = await oldStudioClosed(params.token);
  if (closed) return closed;
  const ctx = await verifyAccess(params.token, params.briefId);
  if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const formData = await req.formData();
  const file = formData.get("file") as File;
  // Optional caption from the client — saves as client_annotation on the
  // new reference so designer + HPD see it alongside the image.
  const note = ((formData.get("note") as string) || "").trim() || null;
  if (!file) return NextResponse.json({ error: "No file" }, { status: 400 });

  // Upload to Drive
  const token = await getDriveToken();
  const folderId = await getReceivingFolderId(token, `Art Brief Work/${ctx.brief.title || ctx.brief.id}`);

  const buffer = Buffer.from(await file.arrayBuffer());
  const boundary = "client_" + Date.now();
  const metadata = JSON.stringify({ name: file.name, parents: [folderId] });
  const metaPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`;
  const filePart = `--${boundary}\r\nContent-Type: ${file.type || "application/octet-stream"}\r\n\r\n`;
  const closing = `\r\n--${boundary}--`;
  const body = Buffer.concat([Buffer.from(metaPart + filePart), buffer, Buffer.from(closing)]);

  const uploadRes = await fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body,
  });
  const driveFile = await uploadRes.json();
  if (!driveFile.id) return NextResponse.json({ error: "Drive upload failed" }, { status: 500 });

  // No public sharing: OpsHub serves this file through its own routes, which
  // judge the viewer. A grant here re-opens the archive one upload at a time.

  const { data, error } = await ctx.db.from("art_brief_files").insert({
    brief_id: ctx.brief.id,
    file_name: file.name,
    drive_file_id: driveFile.id,
    drive_link: driveFile.webViewLink,
    mime_type: file.type,
    file_size: file.size,
    kind: "reference",
    version: 1,
    uploader_role: "client",
    client_annotation: note,
  }).select("*").single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Notify HPD + log
  try {
    await notifyTeamServer(`Client added reference to "${ctx.brief.title || 'brief'}"`, "mention", ctx.brief.id, "art_brief");
    if (ctx.brief.job_id) await logJobActivityServer(ctx.brief.job_id, `Client uploaded reference on ${ctx.brief.title || "brief"}`);
  } catch {}

  return NextResponse.json({ file: data });
}

// PATCH — client updates their per-reference annotation (what they like/want
// the designer to notice about this image).
export async function PATCH(req: NextRequest, { params }: { params: { token: string; briefId: string } }) {
  const closed = await oldStudioClosed(params.token);
  if (closed) return closed;
  const ctx = await verifyAccess(params.token, params.briefId);
  if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { fileId, client_annotation } = await req.json();
  if (!fileId) return NextResponse.json({ error: "fileId required" }, { status: 400 });

  // Confirm the file actually belongs to this brief
  const { data: file } = await ctx.db.from("art_brief_files").select("id, brief_id").eq("id", fileId).single();
  if (!file || file.brief_id !== ctx.brief.id) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { error } = await ctx.db.from("art_brief_files")
    .update({
      client_annotation: client_annotation?.trim() || null,
      annotation_updated_at: new Date().toISOString(),
    })
    .eq("id", fileId);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true });
}

// DELETE — client removes one of their own reference uploads on this brief.
// Restricted to uploader_role='client' so the client can't nuke designer or
// HPD files from the portal. Drive deletion is best-effort; DB row goes
// either way (ON DELETE CASCADE on art_brief_file_comments cleans chatter).
export async function DELETE(req: NextRequest, { params }: { params: { token: string; briefId: string } }) {
  const closed = await oldStudioClosed(params.token);
  if (closed) return closed;
  const ctx = await verifyAccess(params.token, params.briefId);
  if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const fileId = req.nextUrl.searchParams.get("fileId");
  if (!fileId) return NextResponse.json({ error: "fileId required" }, { status: 400 });

  const { data: file } = await ctx.db.from("art_brief_files")
    .select("id, brief_id, uploader_role, drive_file_id")
    .eq("id", fileId).single();
  if (!file || file.brief_id !== ctx.brief.id || file.uploader_role !== "client") {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }

  // Trash (recoverable), never a permanent delete, and only when nothing
  // else still uses the file: a brief file can already have become a
  // product's mockup or an item's print file (Phase 0, Sep 2026).
  if (file.drive_file_id) {
    await ctx.db.from("art_brief_files").delete().eq("id", fileId);
    await deleteDriveFileIfUnreferenced(file.drive_file_id);
  }

  await ctx.db.from("art_brief_files").delete().eq("id", fileId);
  return NextResponse.json({ success: true });
}
