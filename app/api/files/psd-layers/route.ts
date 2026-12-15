import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { driveFileLayerTree } from "@/lib/psd-layers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// GET ?id=<driveFileId> → the PSD's layer tree (lib/psd-layers): read from
// the head of the file only, any color mode or bit depth. Staff only; feeds
// the job's "Pull from PSDs".
export async function GET(req: NextRequest) {
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  try {
    return NextResponse.json({ tree: await driveFileLayerTree(id) });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Couldn't read the PSD" }, { status: 422 });
  }
}
