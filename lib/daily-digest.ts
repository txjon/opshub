// THE ACTION LIST (the daily digest, rebuilt Dec 1 2026 in the Planner digest's look). 9am
// Pacific, Monday to Friday, api/cron/alerts sends ONE email to production: a row per
// job that needs something, with its picture, what's wrong in words, and a
// button straight to it. Most urgent first:
//   needs you today → delivered on net terms with no invoice sent (first),
//                     paid with POs not out, payment overdue, ship date passed
//   coming up       → ships within 3 days
//   in the queue    → proofs waiting, blanks to order, POs to send
//   what's up       → jobs that don't add up: a quote gone quiet in intake,
//                     a total far past anything the client has bought; plus
//                     one line counting what's on hold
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
export type Flag = { rank: 0 | 1 | 2 | 3; tag: string; line: string };
export type Digest = { rows: DigestRow[]; onHold: { count: number; oldestDays: number } };
export type DigestRow = { jobId: string; jobNumber: string; client: string; title: string; flags: Flag[]; rank: number; thumb: string | null };

// tags are written in capitals (not CSS uppercase), so "POs" stays readable
const PAID_TAG = "PAID · POs NOT OUT";
const INVOICE_TAG = "DELIVERED · INVOICE NOT SENT";
// Some net-terms clients are invoiced once the order has shipped; the
// history (Dec 1 2026) showed that send drifting 2 to 5 weeks past the last
// ship, and one large invoice never sent at all. A job counts as
// invoiced the way the hub does: invoice_sent_at, or any payment row that
// isn't a draft or void. Complete jobs stay in for this check only, back as
// far as LOOKBACK_DAYS of shipping (older ones were sent from QuickBooks
// before OpsHub tracked it).
const NET = ["net_15", "net_30"];
// flagged from the 9am email the day after the last item ships (Jon, Dec 1)
const INVOICE_GRACE_DAYS = 0, LOOKBACK_DAYS = 90;
export const SECTIONS = ["Needs you today", "Coming up", "In the queue", "What's up with these?"];
// a quote quiet this long in intake / pending, or a total this many times
// the client's biggest finished job, gets asked about
const QUIET_DAYS = 30, TOTAL_RATIO = 3;
const ACTIVE = ["intake", "pending", "ready", "production", "receiving", "fulfillment", "on_hold"];

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b.slice(0, 10)}T12:00:00Z`) - Date.parse(`${a.slice(0, 10)}T12:00:00Z`)) / 86_400_000);
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const money = (n: number) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
// Resolved = has an order total (0 = free/client-supplied), OR order # is
// "NA"/"N/A" (no blank purchased). Patches, flags and other non-garments
// have no blank to buy.
const blanksResolved = (i: any) => NON_GARMENT.includes(i.garment_type || "") || i.blanks_order_cost != null || /^n\/?a$/i.test(String(i.blanks_order_number || "").trim());

export async function collectDigest(db: Db): Promise<Digest> {
  const today = todayPacific();
  const jobs = (await allRows<any>((f, t) => db.from("jobs")
    .select("id, title, job_number, phase, payment_terms, shipping_route, target_ship_date, is_test, qb_invoice_number, client_id, created_at, updated_at, phase_timestamps, type_meta, costing_summary, clients(name)")
    .or(`phase.in.(${ACTIVE.join(",")}),and(phase.eq.complete,payment_terms.in.(${NET.join(",")}))`)
    .order("id").range(f, t))).filter(j => !j.is_test);
  const onHold = jobs.filter(j => j.phase === "on_hold");
  const holdSummary = { count: onHold.length, oldestDays: Math.max(0, ...onHold.map(j => daysBetween(String(j.phase_timestamps?.on_hold || j.updated_at), today))) };
  if (!jobs.length) return { rows: [], onHold: holdSummary };
  const ids = jobs.map(j => j.id);
  const [payments, items, paid] = await Promise.all([
    allRowsIn<any>(ids, (c, f, t) => db.from("payment_records").select("id, job_id, amount, status, due_date").in("job_id", c).order("id").range(f, t)),
    allRowsIn<any>(ids, (c, f, t) => db.from("items").select("id, job_id, name, sort_order, garment_type, shipping_route, pipeline_stage, pipeline_timestamps, forwarded_at, webstore_entered_at, blanks_order_number, blanks_order_cost, artwork_status").in("job_id", c).is("archived_at", null).order("id").range(f, t)),
    paidWithoutPOs(db),
  ]);
  const itemIds = items.map(i => i.id);
  const [proofs, mockups] = await Promise.all([
    allRowsIn<any>(itemIds, (c, f, t) => db.from("item_files").select("id, item_id, created_at").in("item_id", c).eq("stage", "proof").eq("approval", "pending").is("superseded_at", null).order("id").range(f, t)),
    allRowsIn<any>(itemIds, (c, f, t) => db.from("item_files").select("id, item_id, drive_file_id, mime_type, created_at").in("item_id", c).eq("stage", "mockup").is("superseded_at", null).order("id").range(f, t)),
  ]);
  const paidBy = new Map(paid.map(p => [p.jobId, p]));
  // each client's biggest finished job, for "does this total make sense"
  const totalOf = (j: any) => Number(j.type_meta?.qb_total_with_tax ?? j.qb_total) || Number(j.costing_summary?.grossRev ?? j.gross) || 0;
  const finished = await allRows<any>((f, t) => db.from("jobs").select("id, client_id, is_test, qb_total:type_meta->>qb_total_with_tax, gross:costing_summary->>grossRev").eq("phase", "complete").order("id").range(f, t));
  const biggest = new Map<string, { max: number; n: number }>();
  for (const j of finished) {
    if (j.is_test) continue;
    const v = totalOf(j); if (v <= 0) continue;
    const b = biggest.get(j.client_id) || { max: 0, n: 0 };
    biggest.set(j.client_id, { max: Math.max(b.max, v), n: b.n + 1 });
  }

  const out: DigestRow[] = [];
  for (const job of jobs) {
    const flags: Flag[] = [];
    const mine = items.filter(i => i.job_id === job.id).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    const p = paidBy.get(job.id);
    const done = job.phase === "complete";   // here only for the invoice check
    const pays = payments.filter(x => x.job_id === job.id);

    // ── DELIVERED, INVOICE NOT SENT ── net terms, every item where it's going
    // (Jon, Dec 1: invoice when the client has it, by route). Drop ship: the
    // vendor shipped. Ship through: we forwarded it. Stage: it's received and
    // in stock in our warehouse.
    if (NET.includes(job.payment_terms) && mine.length) {
      const doneAt = (it: any): string | null => {
        const route = it.shipping_route || job.shipping_route;
        if (route === "stage") return it.webstore_entered_at || null;
        if (route === "ship_through") return it.forwarded_at || null;
        return it.pipeline_stage === "shipped" ? it.pipeline_timestamps?.shipped || null : null;
      };
      const dates = mine.map(doneAt);
      if (dates.every(Boolean)) {
        const last = (dates as string[]).sort().pop()!;
        const since = daysBetween(last, today);
        const sent = !!job.type_meta?.invoice_sent_at || pays.some(x => x.status && !["draft", "void"].includes(x.status));
        const total = Number(job.type_meta?.qb_total_with_tax) || Number(job.costing_summary?.grossRev) || 0;
        if (!sent && total > 0 && since > INVOICE_GRACE_DAYS && since <= LOOKBACK_DAYS) {
          const inv = job.qb_invoice_number ? `Invoice #${job.qb_invoice_number}` : "No invoice made yet";
          const how = mine.every(it => (it.shipping_route || job.shipping_route) === "stage") ? "Everything was in stock" : "The last item reached the client";
          flags.push({ rank: 0, tag: INVOICE_TAG, line: `${how} ${day(last)}, ${plural(since, "day")} ago. ${inv} (${money(total)}) hasn't gone out` });
        }
      }
    }

    // ── PAID, POs NOT OUT ── (lib/paid-no-pos; on hold is already excluded there)
    if (p && !done) flags.push({ rank: 0, tag: PAID_TAG, line: `Paid ${day(p.paidOn)}, ${plural(p.days, "day")} ago (${money(p.amount)}). ${p.unsent.length ? `Send: ${p.unsent.join(", ")}` : "No vendors set up yet"}` });

    // ── PAYMENT OVERDUE ──
    for (const pay of done ? [] : pays) {
      if (pay.due_date && pay.status !== "paid" && pay.status !== "void" && pay.due_date < today) {
        flags.push({ rank: 0, tag: "PAYMENT OVERDUE", line: `${money(pay.amount)} was due ${day(pay.due_date)}, ${plural(daysBetween(pay.due_date, today), "day")} ago` });
      }
    }

    // ── SHIP DATE ── On hold = deliberately parked. A passed date is quiet once
    // every item has shipped (what's left is internal admin).
    if (job.target_ship_date && job.phase !== "on_hold" && !done) {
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

    // ── WHAT'S UP WITH THESE ── jobs that don't add up
    if (job.phase === "intake" || job.phase === "pending") {
      const quiet = daysBetween(String(job.phase_timestamps?.[job.phase] || job.created_at), today);
      if (quiet > QUIET_DAYS) flags.push({ rank: 3, tag: "QUOTE GONE QUIET", line: `In ${job.phase} ${plural(quiet, "day")}, last touched ${plural(daysBetween(String(job.updated_at), today), "day")} ago. Chase it or cancel it` });
    }
    const b = biggest.get(job.client_id), total = totalOf(job);
    if (!done && b && b.n >= 2 && total > TOTAL_RATIO * b.max) {
      flags.push({ rank: 3, tag: "TOTAL LOOKS OFF", line: `${money(total)}, and their biggest finished job was ${money(b.max)}. Check the quantities` });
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
  // most urgent first; unsent invoices lead (Jon: "at the top"), then the
  // longest-waiting paid job, then by job number
  const invoiceFirst = (r: DigestRow) => r.flags.some(f => f.tag === INVOICE_TAG) ? 0 : 1;
  const waitOf = (r: DigestRow) => paidBy.get(r.jobId)?.days || 0;
  const rows = out.sort((a, b) => a.rank - b.rank || invoiceFirst(a) - invoiceFirst(b) || waitOf(b) - waitOf(a) || a.jobNumber.localeCompare(b.jobNumber));
  return { rows, onHold: holdSummary };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// a row as an instruction, from its most urgent flag
const whose = (c: string) => /s$/i.test(c) ? `${c}'` : `${c}'s`;
const ACTIONS: Record<string, (c: string) => string> = {
  [INVOICE_TAG]: c => `Send ${whose(c)} invoice`,
  [PAID_TAG]: c => `Send ${whose(c)} POs`,
  "PAYMENT OVERDUE": c => `Chase ${whose(c)} payment`,
  "SHIP DATE PASSED": c => `Get ${whose(c)} order out`,
  "SHIPS SOON": c => `Get ${whose(c)} order ready to ship`,
  "PROOF WAITING": c => `Chase ${whose(c)} proof`,
  "BLANKS TO ORDER": c => `Order blanks for ${c}`,
  "POs TO SEND": c => `Send ${whose(c)} POs`,
  "QUOTE GONE QUIET": c => `Chase or cancel ${whose(c)} quote`,
  "TOTAL LOOKS OFF": c => `Check ${whose(c)} quantities`,
};
export const actionFor = (r: DigestRow) => (ACTIONS[r.flags[0]?.tag] || (c => `Look at ${whose(c)} job`))(r.client);

export function renderDigest(d: Digest, todayIso = todayPacific()): { subject: string; html: string; text: string } {
  const rows = d.rows;
  const holdLine = d.onHold.count ? `${plural(d.onHold.count, "job")} on hold, the oldest for ${plural(d.onHold.oldestDays, "day")}. Cancel the dead ones so they stop counting.` : "";
  const now = rows.filter(r => r.rank === 0).length;
  const date = new Date(`${todayIso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  // the subject is the one thing to do first (Jon: a call to action, not KPIs)
  const top = rows[0];
  const subject = top ? `${actionFor(top)}${rows.length > 1 ? `, then ${rows.length - 1} more` : ""}` : "Action list: nothing waiting";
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
    const hold = rank === 3 && holdLine ? `<div style="font-size:13px;color:#555;margin:10px 0 0;">${esc(holdLine)}</div>` : "";
    if (!mine.length) return hold ? `<div style="margin:0 0 26px;"><div style="font-size:12px;font-weight:800;color:#111;text-transform:uppercase;letter-spacing:0.12em;">${title}</div>${hold}</div>` : "";
    return `
    <div style="margin:0 0 26px;">
      <div style="font-size:12px;font-weight:800;color:#111;text-transform:uppercase;letter-spacing:0.12em;margin:0 0 2px;">${title} <span style="color:#999;">&middot; ${mine.length}</span></div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${mine.map(rowHtml).join("")}</table>${hold}
    </div>`;
  }).join("");
  const html = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;max-width:560px;margin:0;padding:24px 20px;color:#111;">
  <div style="font-size:11px;color:#888;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:6px;">OpsHub &middot; Action list &middot; ${esc(date)}</div>
  <div style="font-size:24px;font-weight:800;margin:0 0 22px;line-height:1.2;">${headline}</div>
  ${sections}
  <div style="font-size:12px;color:#999;line-height:1.5;">Weekday mornings at 9: jobs that need something, most urgent first. A job leaves the list once it's handled. Put a job On hold to park it.</div>
</div>`.trim();
  const text = [`${headline} (${date})`, ...SECTIONS.map((title, rank) => {
    const mine = rows.filter(r => r.rank === rank);
    const hold = rank === 3 && holdLine ? `\n${holdLine}` : "";
    return mine.length || hold ? `${title.toUpperCase()}\n${mine.map(r => `- ${r.client}, ${r.jobNumber}${r.title ? ` ${r.title}` : ""}\n${r.flags.map(f => `  ${f.tag}: ${f.line}`).join("\n")}\n  ${APP}/jobs/${r.jobId}`).join("\n")}${hold}` : "";
  }).filter(Boolean)].join("\n\n");
  return { subject, html, text };
}
