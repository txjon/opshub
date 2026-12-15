import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { psdPrintInfo } from "@/lib/psd-print-info";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// GET ?id=<driveFileId> → the proof editor's per-location print info
// (lib/psd-print-info): any color mode / bit depth, read from the head of the
// file only. Staff only.
export async function GET(req: NextRequest) {
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  try {
    return NextResponse.json({ info: await psdPrintInfo(id, { keepHiddenLocations: true }) });
  } catch (e: any) {
    console.error("[psd-print-info]", id, e?.message || e);
    return NextResponse.json({ error: e?.message || "Couldn't read the PSD" }, { status: 422 });
  }
}
