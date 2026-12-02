// THE DAILY DIGEST (rebuilt Dec 1 2026 in the Planner digest's look). 9am
// Pacific, Monday to Friday, api/cron/alerts sends ONE email to production: a row per
// job that needs something, with its picture, what's wrong in words, and a
// button straight to it. Most urgent first:
//   needs you today → paid with POs not out, payment overdue, ship date passed
//   coming up       → ships within 3 days
//   in the queue    → proofs waiting, blanks to order, POs to send
// Every flag is a word (Dante is red-green colorblind: never color alone).
// Paid-with-POs-not-out (lib/paid-no-pos) replaced the old "POs not sent"
// line, which only fired once every blank was ordered and missed
// HPD-2610-004 for two months.
import { allRows, allRowsIn } from "@/lib/all-rows";
import { needsProof } from "@/lib/proof-gate";
import { todayPacific } from "@/lib/dates";
import { NON_GARMENT } from "@/lib/pricing";
import { paidWithoutPOs } from "@/lib/paid-no-pos";
import { signFile } from "@/lib/file-sign";

type Db = any;
const APP = "https://app.housepartydistro.com";
export type Flag = { rank: 0 | 1 | 2; tag: string; line: string };
export type DigestRow = { jobId: string; jobNumber: string; client: string; title: string; flags: Flag[]; rank: number; thumb: string | null };

// tags are written in capitals (not CSS uppercase), so "POs" stays readable
const PAID_TAG = "PAID · POs NOT OUT";
export const SECTIONS = ["Needs you today", "Coming up", "In the queue"];
const ACTIVE = ["intake", "pending", "ready", "production", "receiving", "fulfillment", "on_hold"];

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b.slice(0, 10)}T12:00:00Z`) - Date.parse(`${a.slice(0, 10)}T12:00:00Z`)) / 86_400_000);
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const money = (n: number) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
// Resolved = has an order total (0 = free/client-supplied), OR order # is
// "NA"/"N/A" (no blank purchased). Patches, flags and other non-garments
// have no blank to buy.
const blanksResolved = (i: any) => NON_GARMENT.includes(i.garment_type || "") || i.blanks_order_cost != null || /^n\/?a$/i.test(String(i.blanks_order_number || "").trim());

export async function collectDigest(db: Db): Promise<DigestRow[]> {
  const today = todayPacific();
  const jobs = (await allRows<any>((f, t) => db.from("jobs")
    .select("id, title, job_number, phase, target_ship_date, is_test, type_meta, clients(name)")
    .in("phase", ACTIVE).order("id").range(f, t))).filter(j => !j.is_test);
  if (!jobs.length) return [];
  const ids = jobs.map(j => j.id);
  const [payments, items, paid] = await Promise.all([
    allRowsIn<any>(ids, (c, f, t) => db.from("payment_records").select("id, job_id, amount, status, due_date").in("job_id", c).order("id").range(f, t)),
    allRowsIn<any>(ids, (c, f, t) => db.from("items").select("id, job_id, name, sort_order, garment_type, pipeline_stage, blanks_order_number, blanks_order_cost, artwork_status").in("job_id", c).is("archived_at", null).order("id").range(f, t)),
    paidWithoutPOs(db),
  ]);
  const itemIds = items.map(i => i.id);
  const [proofs, mockups] = await Promise.all([
    allRowsIn<any>(itemIds, (c, f, t) => db.from("item_files").select("id, item_id, created_at").in("item_id", c).eq("stage", "proof").eq("approval", "pending").is("superseded_at", null).order("id").range(f, t)),
    allRowsIn<any>(itemIds, (c, f, t) => db.from("item_files").select("id, item_id, drive_file_id, mime_type, created_at").in("item_id", c).eq("stage", "mockup").is("superseded_at", null).order("id").range(f, t)),
  ]);
  const paidBy = new Map(paid.map(p => [p.jobId, p]));

  const out: DigestRow[] = [];
  for (const job of jobs) {
    const flags: Flag[] = [];
    const mine = items.filter(i => i.job_id === job.id).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    const p = paidBy.get(job.id);

    // ── PAID, POs NOT OUT ── (lib/paid-no-pos; on hold is already excluded there)
    if (p) flags.push({ rank: 0, tag: PAID_TAG, line: `Paid ${day(p.paidOn)}, ${plural(p.days, "day")} ago (${money(p.amount)}). ${p.unsent.length ? `Send: ${p.unsent.join(", ")}` : "No vendors set up yet"}` });

    // ── PAYMENT OVERDUE ──
    for (const pay of payments.filter(x => x.job_id === job.id)) {
      if (pay.due_date && pay.status !== "paid" && pay.status !== "void" && pay.due_date < today) {
        flags.push({ rank: 0, tag: "PAYMENT OVERDUE", line: `${money(pay.amount)} was due ${day(pay.due_date)}, ${plural(daysBetween(pay.due_date, today), "day")} ago` });
      }
    }

    // ── SHIP DATE ── On hold = deliberately parked. A passed date is quiet once
    // every item has shipped (what's left is internal admin).
    if (job.target_ship_date && job.phase !== "on_hold") {
      const until = daysBetween(today, job.target_ship_date);
      const allShipped = mine.length > 0 && mine.every(it => it.pipeline_stage === "shipped");
      if (until < 0 && !allShipped) flags.push({ rank: 0, tag: "SHIP DATE PASSED", line: `Was due ${day(job.target_ship_date)}, ${plural(-until, "day")} ago` });
      else if (until >= 0 && until <= 3) flags.push({ rank: 1, tag: "SHIPS SOON", line: until === 0 ? "Ships today" : `Ships ${day(job.target_ship_date)}, in ${plural(until, "day")}` });
    }

    // ── PROOFS WAITING 3+ DAYS ── only while a proof can still unblock production
    if (!["production", "receiving", "fulfillment", "complete", "on_hold"].includes(job.phase)) {
      const waiting: number[] = [];
      for (const pr of proofs) {
        const it = mine.find(i => i.id === pr.item_id);
        if (!it || it.artwork_status === "approved" || !needsProof(it) || ["in_production", "shipped"].includes(it.pipeline_stage || "")) continue;
        const d = daysBetween(String(pr.created_at), today);
        if (d >= 3) waiting.push(d);
      }
      if (waiting.length) flags.push({ rank: 2, tag: "PROOF WAITING", line: `${waiting.length === 1 ? "A proof has" : `${waiting.length} proofs have`} waited ${plural(Math.max(...waiting), "day")} for the client` });
    }

    // ── BLANKS / POs ── a paid job already says it above
    if (!p) {
      if (job.phase === "ready") {
        const unordered = mine.filter(i => !blanksResolved(i));
        if (unordered.length) flags.push({ rank: 2, tag: "BLANKS TO ORDER", line: `${plural(unordered.length, "item")} still need blanks` });
      }
      if ((job.phase === "ready" || job.phase === "production") && mine.length && mine.every(blanksResolved) && !((job.type_meta?.po_sent_vendors || []) as string[]).length) {
        flags.push({ rank: 2, tag: "POs TO SEND", line: "Blanks are ordered, no PO is out" });
      }
    }

    if (!flags.length) continue;
    // its picture: the first item's newest mockup (a one-picture signed link, lib/file-sign)
    let thumb: string | null = null;
    for (const it of mine) {
      const m = mockups.filter(f => f.item_id === it.id && f.drive_file_id).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
      if (m) { thumb = `${APP}/api/files/thumbnail?id=${encodeURIComponent(m.drive_file_id)}&thumb=1&size=240&s=${signFile(m.drive_file_id)}`; break; }
    }
    flags.sort((a, b) => a.rank - b.rank);
    out.push({ jobId: job.id, jobNumber: job.job_number, client: job.clients?.name || "Client", title: job.title || "", flags, rank: flags[0].rank, thumb });
  }
  // most urgent first; within a section, the longest-waiting paid job leads, then by job number
  const waitOf = (r: DigestRow) => paidBy.get(r.jobId)?.days || 0;
  return out.sort((a, b) => a.rank - b.rank || waitOf(b) - waitOf(a) || a.jobNumber.localeCompare(b.jobNumber));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderDigest(rows: DigestRow[], todayIso = todayPacific()): { subject: string; html: string; text: string } {
  const now = rows.filter(r => r.rank === 0).length;
  const paid = rows.filter(r => r.flags.some(f => f.tag === PAID_TAG)).length;
  const date = new Date(`${todayIso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const subject = `Daily digest: ${now ? `${now} need${now === 1 ? "s" : ""} you today` : "nothing urgent"}${paid ? ` · ${plural(paid, "paid job")} waiting on POs` : ""} · ${plural(rows.length, "job")} in all`;
  const headline = now ? `${now} job${now === 1 ? " needs" : "s need"} you today` : `${plural(rows.length, "job")} to keep an eye on`;

  const rowHtml = (r: DigestRow) => `
    <tr>
      <td width="76" valign="top" style="padding:12px 12px 12px 0;">
        ${r.thumb ? `<img src="${esc(r.thumb)}" width="64" height="64" alt="" style="display:block;width:64px;height:64px;object-fit:cover;border-radius:8px;background:#f1f0ec;border:1px solid #e6e4df;" />`
          : `<div style="width:64px;height:64px;border-radius:8px;background:#f1f0ec;border:1px solid #e6e4df;"></div>`}
      </td>
      <td valign="top" style="padding:12px 0;border-bottom:1px solid #eeece8;">
        <div style="font-size:15px;font-weight:700;color:#111;line-height:1.3;">${esc(r.client)}</div>
        <div style="font-size:12px;color:#888;margin:1px 0 6px;">${esc(r.jobNumber)}${r.title ? ` &middot; ${esc(r.title)}` : ""}</div>
        ${r.flags.map(f => `<div style="margin:0 0 4px;font-size:13px;color:#333;line-height:1.4;"><span style="font-size:10px;font-weight:800;letter-spacing:0.1em;color:${f.rank === 0 ? "#b45309" : "#666"};">${f.rank === 0 ? "&#9679; " : ""}${esc(f.tag)}</span><br/>${esc(f.line)}</div>`).join("")}
        <a href="${APP}/jobs/${r.jobId}" style="display:inline-block;margin-top:6px;padding:7px 14px;background:${r.rank === 0 ? "#111" : "#fff"};color:${r.rank === 0 ? "#fff" : "#111"};border:1px solid #111;border-radius:999px;text-decoration:none;font-weight:700;font-size:12px;letter-spacing:0.04em;">Open the job &rarr;</a>
      </td>
    </tr>`;
  const sections = SECTIONS.map((title, rank) => {
    const mine = rows.filter(r => r.rank === rank);
    if (!mine.length) return "";
    return `
    <div style="margin:0 0 26px;">
      <div style="font-size:12px;font-weight:800;color:#111;text-transform:uppercase;letter-spacing:0.12em;margin:0 0 2px;">${title} <span style="color:#999;">&middot; ${mine.length}</span></div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${mine.map(rowHtml).join("")}</table>
    </div>`;
  }).join("");
  const html = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;max-width:560px;margin:0;padding:24px 20px;color:#111;">
  <div style="font-size:11px;color:#888;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:6px;">OpsHub &middot; Daily digest &middot; ${esc(date)}</div>
  <div style="font-size:24px;font-weight:800;margin:0 0 22px;line-height:1.2;">${headline}</div>
  ${sections}
  <div style="font-size:12px;color:#999;line-height:1.5;">Weekday mornings at 9: jobs that need something, most urgent first. A job leaves the list once it's handled. Put a job On hold to park it.</div>
</div>`.trim();
  const text = [`${headline} (${date})`, ...SECTIONS.map((title, rank) => {
    const mine = rows.filter(r => r.rank === rank);
    return mine.length ? `${title.toUpperCase()}\n${mine.map(r => `- ${r.client}, ${r.jobNumber}${r.title ? ` ${r.title}` : ""}\n${r.flags.map(f => `  ${f.tag}: ${f.line}`).join("\n")}\n  ${APP}/jobs/${r.jobId}`).join("\n")}` : "";
  }).filter(Boolean)].join("\n\n");
  return { subject, html, text };
}
