import { NextRequest, NextResponse } from "next/server";
import { createClient as createAdmin } from "@supabase/supabase-js";
// @ts-ignore — plain-JS lib, no declarations
import archiver from "archiver";
import { Readable } from "stream";
import { createClient } from "@/lib/supabase/server";
import { identify, isAllowed } from "@/lib/file-access";
import { loadProductionFiles, loadProofVersions, RFQ_STAGES } from "@/lib/production-files";
import { renderVersionPdf } from "@/lib/proof-versions";
import { driveFileStream } from "@/lib/drive-proxy";
import { safeName } from "@/lib/design-work-orders-packet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 300;

// GET ?items=<id,id,…>&t=<vendor token> → every art file on a quote request's
// items as ONE zip (Jon, Dec 10 2026: "Download all files" on the RFQ PDF, so
// a printer doesn't click 24 links). One folder per item, lettered like the
// PDF ("A - Fear the Darkness Heavy Weight Tee/"). The same per-file rule as
// the PDF's single links (lib/file-access): a file the caller may not see is
// left out, never served. Streams Drive → archive → browser, STORE not
// DEFLATE (art is already compressed), like the line sheet download.
export async function GET(req: NextRequest, { params }: { params: { jobId: string } }) {
  const db = createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const token = req.nextUrl.searchParams.get("t");
  let userId: string | null = null;
  try { const { data: { user } } = await (await createClient()).auth.getUser(); userId = user?.id || null; } catch { /* vendor, no session */ }
  const whos = await identify(db, token ? [token] : [], userId);
  if (!whos.some(w => w.kind === "staff" || w.kind === "vendor")) return new NextResponse("Not found", { status: 404 });

  const { data: job } = await db.from("jobs").select("id, job_number, title").eq("id", params.jobId).maybeSingle();
  if (!job) return new NextResponse("Not found", { status: 404 });
  const { data: rows } = await db.from("items").select("id, name, sort_order").eq("job_id", job.id).order("sort_order");
  const all = (rows || []) as any[];
  // Letters match the PDF: position in the job's full sort order.
  const letter = new Map(all.map((it, i) => [it.id, String.fromCharCode(65 + i)]));
  const want = (req.nextUrl.searchParams.get("items") || "").split(",").map(s => s.trim()).filter(Boolean);
  const items = want.length ? all.filter(it => want.includes(it.id)) : all;
  const filesByItem = await loadProductionFiles(db, items.map(it => it.id), { stages: RFQ_STAGES });
  // The proof that counts (approved, else latest sent; drafts never leave)
  // renders on demand, so it rides in as a rendered PDF, not a Drive file.
  const proofs = await loadProofVersions(db, items.map(it => it.id));

  const picks: ({ driveId: string; name: string } | { proofId: string; name: string })[] = [];
  const used = new Set<string>();
  const uniq = (n: string) => { let k = n, i = 2; while (used.has(k.toLowerCase())) { const dot = n.lastIndexOf("."); k = dot > n.lastIndexOf("/") ? `${n.slice(0, dot)} (${i})${n.slice(dot)}` : `${n} (${i})`; i++; } used.add(k.toLowerCase()); return k; };
  for (const it of items) {
    const folder = `${letter.get(it.id)} - ${safeName(it.name, "item")}`;
    for (const f of filesByItem[it.id] || []) {
      const v = await isAllowed(db, whos, [{ kind: "item_file", id: f.id, itemId: f.itemId, stage: f.stage, superseded: false }]);
      if (!v.ok) continue;
      picks.push({ driveId: f.driveFileId, name: uniq(`${folder}/${f.name.replace(/[\\/]/g, "_")}`) });
    }
    const pv = proofs[it.id];
    if (pv) {
      const v = await isAllowed(db, whos, [{ kind: "item_file", id: pv.id, itemId: it.id, stage: "proof", superseded: false }]);
      if (v.ok) picks.push({ proofId: pv.id, name: uniq(`${folder}/Proof v${pv.version}${pv.state === "approved" ? " (approved)" : ""}.pdf`) });
    }
  }
  if (!picks.length) return new NextResponse("No files to download", { status: 404 });

  const archive = archiver("zip", { store: true });
  (async () => {
    const missing: string[] = [];
    try {
      for (const p of picks) {
        if ("proofId" in p) {
          const out = await renderVersionPdf(p.proofId).catch(() => null);
          if (out && out.ok) archive.append(out.pdf, { name: p.name }); else missing.push(p.name);
          continue;
        }
        // one Drive hiccup = one MISSING.txt line, not a dead zip
        const body = await driveFileStream(p.driveId).catch(() => null);
        if (!body) { missing.push(p.name); continue; }
        await new Promise<void>((resolve, reject) => {
          const src = Readable.fromWeb(body as any);
          src.on("end", resolve); src.on("error", reject);
          archive.append(src, { name: p.name });
        });
      }
      if (missing.length) archive.append(Buffer.from(`These files couldn't be pulled. Use the single links on the quote request PDF:\n\n${missing.join("\n")}\n`, "utf8"), { name: "MISSING.txt" });
      await archive.finalize();
    } catch (e) { archive.abort(); console.error("[rfq-files] zip failed", (e as any)?.message || e); }
  })();

  const name = `${safeName(`${(job as any).job_number || "RFQ"} ${(job as any).title || ""}`.trim(), "RFQ")} - art files.zip`;
  const star = encodeURIComponent(name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return new Response(Readable.toWeb(archive as any) as ReadableStream<Uint8Array>, { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${star}`,
    "Cache-Control": "no-store",
  } });
}
