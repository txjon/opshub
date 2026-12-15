import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { deleteDriveFileIfUnreferenced } from "@/lib/google-drive-refs";
import { supersedeSameNameFiles } from "@/lib/production-files";

// Re-tag an uploaded art file (Jon, Dec 14 2026: drop files, the type is
// guessed, fix it after). Moving a file to a stage applies the SAME rules an
// upload to that stage would (app/api/drive/register):
//   mockup      → one per item: the item's other mockups are removed
//   print_ready / vector / client_art → same name = new version: the older
//                 same-named file in that stage is retired
// Proofs carry approval and an approved proof is frozen, so nothing moves
// into or out of "proof" here.
const RETAGGABLE = new Set(["client_art", "vector", "mockup", "print_ready"]);

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { fileId, stage } = await req.json().catch(() => ({}));
  if (!fileId || !RETAGGABLE.has(stage)) return NextResponse.json({ error: "Pick client art, vector, mockup or print-ready" }, { status: 400 });

  const { data: f, error: fe } = await (supabase.from("item_files") as any)
    .select("id, item_id, stage, file_name, superseded_at").eq("id", fileId).maybeSingle();
  if (fe || !f) return NextResponse.json({ error: "File not found" }, { status: 404 });
  if (f.superseded_at) return NextResponse.json({ error: "That file was replaced by a newer version" }, { status: 409 });
  if (!RETAGGABLE.has(f.stage)) return NextResponse.json({ error: "Proofs keep their stage" }, { status: 400 });
  if (f.stage === stage) return NextResponse.json({ success: true });

  try {
    if (stage === "mockup") {
      const { data: others } = await (supabase.from("item_files") as any)
        .select("id, drive_file_id").eq("item_id", f.item_id).eq("stage", "mockup").neq("id", f.id);
      for (const old of (others || []) as any[]) {
        if (old.drive_file_id) await deleteDriveFileIfUnreferenced(old.drive_file_id, old.id);
        await (supabase.from("item_files") as any).delete().eq("id", old.id);
      }
    } else {
      await supersedeSameNameFiles(supabase, f.item_id, stage, f.file_name, { excludeId: f.id });
    }
    const { error } = await (supabase.from("item_files") as any).update({ stage }).eq("id", f.id);
    if (error) throw new Error(error.message);
    return NextResponse.json({ success: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Not saved" }, { status: 500 });
  }
}
