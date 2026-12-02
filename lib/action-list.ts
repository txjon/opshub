// THE ACTION LIST (Dec 1 2026). ONE list of what needs doing, built here and
// read three ways: the 9am email to production (api/cron/alerts), The House
// (/house, live, filtered by department and person) and the sidebar counts
// (/api/inbox). A row is a job (or an intake lead, a brief, a release) that
// needs something; each flag on it says what, in words, who owns it and
// which department does it. Most urgent first:
//   needs you today → delivered on net terms with no invoice sent (first),
//                     paid with POs not out, payment overdue, ship date
//                     passed, a vendor late on its PO ship-by, a vendor flag,
//                     a client asking for a proof revision
//   coming up       → ships within 3 days, vendor ship-by to confirm, a
//                     release's sale window closing, words on a brief
//   in the queue    → proofs waiting, blanks to order, POs to send, card
//                     charges, quote requests, releases to cost or close
//   what's up       → jobs that don't add up: a total far past anything the
//                     client has bought (daily); quotes gone quiet, invoices
//                     to finalize with actuals, counts off at receiving
//                     (Mondays in the email, always on The House)
// Every flag is a word (Dante is red-green colorblind: never color alone).
// Paid-with-POs-not-out (lib/paid-no-pos) replaced the old "POs not sent"
// line, which only fired once every blank was ordered and missed a paid job
// for two months. The House's old tiles, inbox and sidebar rules
// (lib/house-counts) were folded in here and deleted.
import { allRows, allRowsIn } from "@/lib/all-rows";
import { needsProof } from "@/lib/proof-gate";
import { todayPacific, addDays } from "@/lib/dates";
import { needsBlankBuy } from "@/lib/pricing";
import { paidWithoutPOs } from "@/lib/paid-no-pos";
import { signFile } from "@/lib/file-sign";
import { loadInbox } from "@/lib/inbox";
import { vendorRiskFor } from "@/lib/house-model";
import { deriveInvoice } from "@/lib/job/invoice-derive";
import { closedReleaseMove } from "@/lib/release-lanes";

type Db = any;
const APP = "https://app.housepartydistro.com";
import { type Owner, type Dept, type Flag, type ActionRow, type ActionList, SECTIONS } from "@/lib/action-types";
export { SECTIONS, DEPTS, OWNERS } from "@/lib/action-types";
export type { Owner, Dept, Flag, ActionRow, ActionList } from "@/lib/action-types";

// tags are written in capitals (not CSS uppercase), so "POs" stays readable
const PAID_TAG = "PAID · POs NOT OUT";
const PAID_ORDER_TAG = "PAID · NOT ORDERED";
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
// a quote quiet this long in intake / pending, or a total this many times
// the client's biggest finished job, gets asked about
const QUIET_DAYS = 30, TOTAL_RATIO = 3, LEAD_FRESH_DAYS = 7;
// card charges: an online order wants its card total the next day (it's
// known at checkout); a card vendor that bills later gets a week
const ONLINE_GRACE_DAYS = 1, CARD_BILL_DAYS = 7, CARD_LOOKBACK_DAYS = 180;
const JOB_COLS = "id, title, job_number, phase, payment_terms, shipping_route, fulfillment_status, target_ship_date, is_test, qb_invoice_number, qb_invoice_id, client_id, created_at, updated_at, phase_timestamps, type_meta, costing_summary, costing_data, clients(name)";
const ACTIVE = ["intake", "pending", "ready", "production", "receiving", "fulfillment", "on_hold"];

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b.slice(0, 10)}T12:00:00Z`) - Date.parse(`${a.slice(0, 10)}T12:00:00Z`)) / 86_400_000);
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const money = (n: number) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const sumQ = (o: any) => Object.values(o || {}).reduce((a: number, b: any) => a + (Number(b) || 0), 0);
// Resolved = has an order total (0 = free/client-supplied), OR order # is
// "NA"/"N/A" (no blank purchased), or nothing to buy (lib/pricing
// needsBlankBuy: a sticker with no blank has nothing to buy).
const blanksResolved = (i: any) => !needsBlankBuy(i) || i.blanks_order_cost != null || /^n\/?a$/i.test(String(i.blanks_order_number || "").trim());
// one company's rows (an admin client sees every tenant)
const scoped = (q: any, companyId?: string) => companyId ? q.eq("company_id", companyId) : q;
const addTo = (m: Map<string, Flag[]>, id: string, f: Flag) => m.set(id, [...(m.get(id) || []), f]);

// Card charges not logged (billing's "awaiting": nothing billed, not marked
// complete) on vendors paid by card. Online vendors (ap_vendors.orders_online)
// are Drake's, entered on the job at checkout; vendors that bill later
// (an invoice, a payment link) are Abigail's, logged on Billing.
async function cardChargesDue(db: Db, today: string, companyId?: string): Promise<{ flags: Map<string, Flag[]>; online: Set<string> }> {
  const { data: aps, error } = await db.from("ap_vendors").select("id, name, match_keys, orders_online").eq("default_bill_method", "credit_card");
  if (error) throw new Error(error.message);
  const byKey = new Map<string, any>();
  for (const a of (aps || []) as any[]) for (const k of (a.match_keys || []) as string[]) byKey.set(String(k).toUpperCase().trim(), a);
  const from = addDays(today, -CARD_LOOKBACK_DAYS);
  const jobs = (await allRows<any>((f, t) => scoped(db.from("jobs").select("id, job_number, is_test, type_meta").neq("phase", "cancelled").gte("created_at", from), companyId).order("id").range(f, t))).filter(j => !j.is_test);
  const due: { job: any; vendor: string; ap: any; sentOn: string; days: number }[] = [];
  for (const j of jobs) for (const v of (j.type_meta?.po_sent_vendors || []) as string[]) {
    const ap = byKey.get(String(v).toUpperCase().trim()), sentOn = j.type_meta?.po_sent_dates?.[v];
    if (!ap || !sentOn) continue;
    const days = daysBetween(String(sentOn), today);
    if (days >= (ap.orders_online ? ONLINE_GRACE_DAYS : CARD_BILL_DAYS)) due.push({ job: j, vendor: v, ap, sentOn: String(sentOn), days });
  }
  const out = new Map<string, Flag[]>();
  const online = new Set(Array.from(byKey).filter(([, a]) => a.orders_online).map(([k]) => k));
  if (!due.length) return { flags: out, online };
  const ids = Array.from(new Set(due.map(d => d.job.id)));
  const [entries, marks] = await Promise.all([
    allRowsIn<any>(ids, (c, f, t) => db.from("cost_entries").select("id, job_id, vendor_id, amount").in("job_id", c).order("id").range(f, t)),
    allRowsIn<any>(ids, (c, f, t) => db.from("cost_vendor_status").select("job_id, vendor_id").in("job_id", c).order("job_id").range(f, t)),
  ]);
  for (const d of due) {
    const billed = entries.filter(e => e.job_id === d.job.id && e.vendor_id === d.ap.id).reduce((a, e) => a + (Number(e.amount) || 0), 0);
    if (billed > 0.01 || marks.some(m => m.job_id === d.job.id && m.vendor_id === d.ap.id)) continue;
    addTo(out, d.job.id, d.ap.orders_online
      ? { rank: 2, tag: "CARD TOTAL MISSING", owner: "Drake", dept: "projects", line: `Ordered from ${d.vendor} ${day(d.sentOn)} with no card total. Enter it on the job` }
      : { rank: 2, tag: "CARD CHARGE TO LOG", owner: "Abigail", dept: "billing", line: `${d.vendor} PO went out ${day(d.sentOn)}, ${plural(d.days, "day")} ago, and no charge is logged. Pay their invoice or link, then log it`, href: `${APP}/billing?q=${encodeURIComponent(d.job.job_number)}`, button: "Open billing" });
  }
  return { flags: out, online };
}

// Invoices to finalize (the old House's close-out): shipped and invoiced,
// the invoice not yet squared with the actuals, and money still open. Paid in
// full is done (Jon, Dec 1: the only reason to come back is the client
// reaching out, and then the client is the call to action). Weekly.
async function invoicesToFinalize(db: Db, companyId?: string): Promise<Map<string, Flag[]>> {
  const jobs = await allRows<any>((f, t) => scoped(db.from("jobs")
    .select("id, job_number, phase, shipping_route, fulfillment_status, type_meta, qb_invoice_number, qb_invoice_id, costing_summary, is_test, items(id, pipeline_stage, shipping_route, forwarded_at, webstore_entered_at, archived_at), payment_records(amount, status)")
    .not("qb_invoice_id", "is", null).is("type_meta->>qb_variance_pushed_at", null).not("phase", "in", "(cancelled,on_hold)"), companyId).order("id").range(f, t));
  const out = new Map<string, Flag[]>();
  for (const j of jobs) {
    if (j.is_test) continue;
    const paid = ((j.payment_records || []) as any[]).filter(p => p.status === "paid" || p.status === "partial").reduce((a, p) => a + (Number(p.amount) || 0), 0);
    const total = Number(j.type_meta?.qb_total_with_tax) || 0;
    if (total > 0 && paid >= total - 1) continue;   // paid in full: nothing to do
    const inv = deriveInvoice(j, (j.items || []).filter((i: any) => !i.archived_at), []);
    if (inv.isFullyShipped && !inv.variancePushedAt) addTo(out, j.id, { rank: 3, tag: "INVOICE TO FINALIZE", owner: "Drake", dept: "billing", gate: "/invoices", screenOnly: true, line: `Everything shipped. Square invoice #${j.qb_invoice_number || ""} with the actuals and push it` });
  }
  return out;
}

// Releases that need a hand (the old House's drop calls): ready to cost or
// launch, a sale window closing within 3 days or ended, a closed release with
// a move left (closedReleaseMove). Waiting on a vendor isn't a move.
async function releaseRows(db: Db, today: string, companyId?: string): Promise<ActionRow[]> {
  const soon = addDays(today, 3);
  const rel = await allRows<any>((f, t) => scoped(db.from("releases").select("id, title, status, model, window_close_date, target_live_date, clients(name), release_slots(id, line_id, item_id, sold_qtys, qtys, items!release_slots_item_id_fkey(id, name, received_qtys, buy_sheet_lines(size, qty_ordered)))").not("status", "in", "(cut,shelved,done)"), companyId).order("id").range(f, t));
  const slotIds = rel.flatMap(r => (r.release_slots || []).map((s: any) => s.id));
  const buys = slotIds.length ? await allRowsIn<any>(slotIds, (c, f, t) => db.from("items").select("id, name, release_slot_id, received_qtys, buy_sheet_lines(size, qty_ordered)").in("release_slot_id", c).order("id").range(f, t)) : [];
  const out: ActionRow[] = [];
  for (const r of rel) {
    const slots = (r.release_slots || []).map((s: any) => ({ ...s, _buys: buys.filter(b => b.release_slot_id === s.id) }));
    let flag: Flag | null = null;
    const base = { owner: "Drake" as Owner, dept: "releases" as Dept, href: `${APP}/drops`, button: "Open releases" };
    if (r.status === "live" && r.window_close_date && r.window_close_date <= soon) {
      flag = r.window_close_date <= today
        ? { ...base, rank: 0, tag: "SALE WINDOW ENDED", line: `The window closed ${day(r.window_close_date)}. Close the sale and order it` }
        : { ...base, rank: 1, tag: "SALE CLOSES SOON", line: `The window closes ${day(r.window_close_date)}` };
    } else if (r.status === "ready") {
      flag = { ...base, rank: 2, tag: r.model === "stock" ? "RELEASE TO LAUNCH" : "RELEASE TO COST", line: r.model === "stock" ? "Build the listings and mark it launched" : "Price each line and quote it back" };
    } else if (r.status === "closed") {
      const m = closedReleaseMove(slots);
      const MOVES: Record<string, [string, string]> = { mark_done: ["RELEASE TO MARK DONE", "Everything landed. Mark it done"], buy_more: ["RELEASE: BUY MORE", "Sales passed what was bought. Buy the rest"], nudge_numbers: ["RELEASE: NUMBERS MISSING", "The sold numbers aren't in. Get them"] };
      if (!["waiting_vendor", "board_order"].includes(m.move)) {
        const [tag, line] = MOVES[m.move] || ["RELEASE CLOSED", "Closed with work left. Open it"];
        flag = { ...base, rank: 2, tag, line };
      }
    }
    if (flag) out.push({ key: `release:${r.id}`, jobId: null, jobNumber: "", client: r.clients?.name || "Release", title: r.title || "", flags: [flag], rank: flag.rank, thumb: null, href: flag.href! });
  }
  return out;
}

// weekly: the What's up cleanup (quiet quotes, invoices to finalize, counts
// off, the on-hold line) shows on Mondays in the email; The House passes
// true. companyId: one tenant (The House); the email passes HPD's.
export async function collectActions(db: Db, opts: { weekly?: boolean; companyId?: string; companySlug?: string } = {}): Promise<ActionList> {
  const today = todayPacific();
  const weekly = opts.weekly ?? new Date(`${today}T12:00:00Z`).getUTCDay() === 1;
  const { companyId } = opts;
  const [{ flags: cards, online }, finalize, releases, inbox] = await Promise.all([
    cardChargesDue(db, today, companyId),
    weekly ? invoicesToFinalize(db, companyId) : Promise.resolve(new Map<string, Flag[]>()),
    releaseRows(db, today, companyId),
    companyId ? loadInbox(db, companyId) : Promise.resolve([]),
  ]);
  const jobs = (await allRows<any>((f, t) => scoped(db.from("jobs")
    .select(JOB_COLS)
    .or(`phase.in.(${ACTIVE.join(",")}),and(phase.eq.complete,payment_terms.in.(${NET.join(",")}))`), companyId)
    .order("id").range(f, t))).filter(j => !j.is_test);
  // a card charge or an invoice to finalize can be on a job the list above
  // doesn't carry (a finished one): it comes in for those flags only
  const missing = Array.from(new Set([...cards.keys(), ...finalize.keys()])).filter(id => !jobs.some(j => j.id === id));
  if (missing.length) jobs.push(...(await allRowsIn<any>(missing, (c, f, t) => db.from("jobs").select(JOB_COLS).in("id", c).order("id").range(f, t))).map(j => ({ ...j, extraOnly: true })));
  const onHold = weekly ? jobs.filter(j => j.phase === "on_hold") : [];
  const holdSummary = { count: onHold.length, oldestDays: Math.max(0, ...onHold.map(j => daysBetween(String(j.phase_timestamps?.on_hold || j.updated_at), today))) };
  const ids = jobs.map(j => j.id);
  const [payments, items, paid] = await Promise.all([
    allRowsIn<any>(ids, (c, f, t) => db.from("payment_records").select("id, job_id, amount, status, due_date").in("job_id", c).order("id").range(f, t)),
    allRowsIn<any>(ids, (c, f, t) => db.from("items").select("id, job_id, name, sort_order, garment_type, blank_vendor, blank_sku, shipping_route, pipeline_stage, pipeline_timestamps, forwarded_at, webstore_entered_at, received_at_hpd, ship_qtys, received_qtys, variance_resolved, blanks_order_number, blanks_order_cost, artwork_status, decorator_assignments(decorators(name, short_code))").in("job_id", c).is("archived_at", null).order("id").range(f, t)),
    paidWithoutPOs(db, companyId),
  ]);
  const itemIds = items.map(i => i.id);
  const [proofs, mockups] = await Promise.all([
    allRowsIn<any>(itemIds, (c, f, t) => db.from("item_files").select("id, item_id, created_at").in("item_id", c).eq("stage", "proof").eq("approval", "pending").is("superseded_at", null).order("id").range(f, t)),
    allRowsIn<any>(itemIds, (c, f, t) => db.from("item_files").select("id, item_id, drive_file_id, mime_type, created_at").in("item_id", c).eq("stage", "mockup").is("superseded_at", null).order("id").range(f, t)),
  ]);
  const paidBy = new Map(paid.map(p => [p.jobId, p]));
  // each client's biggest finished job, for "does this total make sense"
  const totalOf = (j: any) => Number(j.type_meta?.qb_total_with_tax ?? j.qb_total) || Number(j.costing_summary?.grossRev ?? j.gross) || 0;
  const finished = await allRows<any>((f, t) => scoped(db.from("jobs").select("id, client_id, is_test, qb_total:type_meta->>qb_total_with_tax, gross:costing_summary->>grossRev").eq("phase", "complete"), companyId).order("id").range(f, t));
  const biggest = new Map<string, { max: number; n: number }>();
  for (const j of finished) {
    if (j.is_test) continue;
    const v = totalOf(j); if (v <= 0) continue;
    const b = biggest.get(j.client_id) || { max: 0, n: 0 };
    biggest.set(j.client_id, { max: Math.max(b.max, v), n: b.n + 1 });
  }
  // the inbox's job items (lib/inbox): a client asking for a proof revision,
  // a vendor flagging a problem. Briefs become their own rows below.
  const inboxByJob = new Map<string, Flag[]>();
  for (const i of inbox) {
    if (!i.jobId) continue;
    if (i.kind === "proof") addTo(inboxByJob, i.jobId, { rank: 0, tag: "REVISION ASKED", owner: "Taylor", dept: "projects", line: `${i.subject}${i.note ? `: "${i.note}"` : ": the client asked for changes"}`, clearKey: i.key });
    if (i.kind === "vendor") addTo(inboxByJob, i.jobId, { rank: 0, tag: "VENDOR FLAGGED", owner: "Drake", dept: "production", line: `${i.subject}${i.note ? `: "${i.note}"` : ""}` });
  }

  const out: ActionRow[] = [];
  for (const job of jobs) {
    const flags: Flag[] = [];
    const mine = items.filter(i => i.job_id === job.id).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    const p = paidBy.get(job.id);
    // a finished job is here only for the invoice checks or a card charge
    const done = job.phase === "complete" || !!job.extraOnly;
    const pays = payments.filter(x => x.job_id === job.id);
    const total = totalOf(job);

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
        if (!sent && total > 0 && since > INVOICE_GRACE_DAYS && since <= LOOKBACK_DAYS) {
          const inv = job.qb_invoice_number ? `Invoice #${job.qb_invoice_number}` : "No invoice made yet";
          const how = mine.every(it => (it.shipping_route || job.shipping_route) === "stage") ? "Everything was in stock" : "The last item reached the client";
          flags.push({ rank: 0, tag: INVOICE_TAG, owner: "Drake", dept: "projects", line: `${how} ${day(last)}, ${plural(since, "day")} ago. ${inv} (${money(total)}) hasn't gone out` });
        }
      }
    }

    // ── PAID, POs NOT OUT ── (lib/paid-no-pos; on hold is already excluded there)
    if (p && !done) {
      // an online vendor (Sticker Mule) is ordered at its checkout, not sent a PO
      const toOrder = p.unsent.filter(v => online.has(v.toUpperCase().trim())), toSend = p.unsent.filter(v => !online.has(v.toUpperCase().trim()));
      const what = [toSend.length ? `Send POs: ${toSend.join(", ")}` : "", toOrder.length ? `Order online: ${toOrder.join(", ")}` : ""].filter(Boolean).join(". ");
      flags.push({ rank: 0, tag: toSend.length || !toOrder.length ? PAID_TAG : PAID_ORDER_TAG, owner: "Drake", dept: "projects", line: `Paid ${day(p.paidOn)}, ${plural(p.days, "day")} ago (${money(p.amount)}). ${what || "No vendors set up yet"}` });
    }

    // ── PAYMENT OVERDUE ──
    for (const pay of done ? [] : pays) {
      if (pay.due_date && pay.status !== "paid" && pay.status !== "void" && pay.due_date < today) {
        flags.push({ rank: 0, tag: "PAYMENT OVERDUE", owner: "Drake", dept: "billing", gate: "/invoices", line: `${money(pay.amount)} was due ${day(pay.due_date)}, ${plural(daysBetween(pay.due_date, today), "day")} ago` });
      }
    }

    // ── SHIP DATE ── On hold = deliberately parked. A passed date is quiet once
    // every item has shipped (what's left is internal admin).
    if (job.target_ship_date && job.phase !== "on_hold" && !done) {
      const until = daysBetween(today, job.target_ship_date);
      const allShipped = mine.length > 0 && mine.every(it => it.pipeline_stage === "shipped");
      if (until < 0 && !allShipped) flags.push({ rank: 0, tag: "SHIP DATE PASSED", owner: "Drake", dept: "production", line: `Was due ${day(job.target_ship_date)}, ${plural(-until, "day")} ago` });
      else if (until >= 0 && until <= 3) flags.push({ rank: 1, tag: "SHIPS SOON", owner: "Drake", dept: "production", line: until === 0 ? "Ships today" : `Ships ${day(job.target_ship_date)}, in ${plural(until, "day")}` });
    }

    // ── VENDOR SHIP-BY ── the PO's promised ship date (lib/house-model): passed
    // is late, within 3 days still on press wants a confirm
    if (!done) {
      const risk = vendorRiskFor({ ...job, items: mine }, today, addDays(today, 3));
      if (risk) flags.push(risk.level === "late"
        ? { rank: 0, tag: "VENDOR LATE", owner: "Drake", dept: "production", line: `${risk.vendorKey || "The vendor"} was due to ship ${day(risk.due)}${risk.promised ? "" : " (no PO date, from the ship date)"}. Get a new date` }
        : { rank: 1, tag: "CONFIRM SHIP DATE", owner: "Drake", dept: "production", line: `${risk.vendorKey || "The vendor"} ships ${day(risk.due)}. Confirm they're on track` });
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
      if (waiting.length) flags.push({ rank: 2, tag: "PROOF WAITING", owner: "Taylor", dept: "projects", line: `${waiting.length === 1 ? "A proof has" : `${waiting.length} proofs have`} waited ${plural(Math.max(...waiting), "day")} for the client` });
    }

    // ── BLANKS / POs ── a paid job already says it above
    if (!p && !done) {
      if (job.phase === "ready") {
        const unordered = mine.filter(i => !blanksResolved(i));
        if (unordered.length) flags.push({ rank: 2, tag: "BLANKS TO ORDER", owner: "Drake", dept: "projects", line: `${plural(unordered.length, "item")} still need blanks` });
      }
      if ((job.phase === "ready" || job.phase === "production") && mine.length && mine.every(blanksResolved) && !((job.type_meta?.po_sent_vendors || []) as string[]).length) {
        flags.push({ rank: 2, tag: "POs TO SEND", owner: "Drake", dept: "projects", line: "Blanks are ordered, no PO is out" });
      }
    }

    // ── CARD CHARGES ── (cardChargesDue) and the inbox's job items
    flags.push(...(cards.get(job.id) || []), ...(finalize.get(job.id) || []), ...(inboxByJob.get(job.id) || []));

    // ── WHAT'S UP WITH THESE ── jobs that don't add up: a total far past
    // anything they've bought (daily, it's rare and expensive); the cleanup
    // (weekly): quotes gone quiet, counts off at receiving (invoices to
    // finalize come from invoicesToFinalize)
    const b = biggest.get(job.client_id);
    if (!done && b && b.n >= 2 && total > TOTAL_RATIO * b.max) {
      flags.push({ rank: 3, tag: "TOTAL LOOKS OFF", owner: "Taylor", dept: "projects", line: `${money(total)}, and their biggest finished job was ${money(b.max)}. Check the quantities` });
    }
    if (weekly) {
      if (job.phase === "intake" || job.phase === "pending") {
        const quiet = daysBetween(String(job.phase_timestamps?.[job.phase] || job.created_at), today);
        if (quiet > QUIET_DAYS) flags.push({ rank: 3, tag: "QUOTE GONE QUIET", owner: "Taylor", dept: "intake", line: `In ${job.phase} ${plural(quiet, "day")}, last touched ${plural(daysBetween(String(job.updated_at), today), "day")} ago. Chase it or cancel it` });
      }
      const off = mine.filter(it => {
        if (!it.received_at_hpd || done) return false;
        const s = sumQ(it.ship_qtys), r = sumQ(it.received_qtys);
        if (!(s > 0 && r > 0 && r !== s)) return false;
        const vr = it.variance_resolved;
        return !(vr && Number(vr.ship_total) === s && Number(vr.recv_total) === r);
      });
      if (off.length) flags.push({ rank: 3, tag: "COUNTS OFF", owner: "Goose", dept: "production", line: `${plural(off.length, "item")} received a different count than shipped. Resolve it on the job` });
    }

    if (!flags.length) continue;
    // its picture: the first item's newest mockup (a one-picture signed link, lib/file-sign)
    let thumb: string | null = null;
    for (const it of mine) {
      const m = mockups.filter(f => f.item_id === it.id && f.drive_file_id).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
      if (m) { thumb = `${APP}/api/files/thumbnail?id=${encodeURIComponent(m.drive_file_id)}&thumb=1&size=240&s=${signFile(m.drive_file_id)}`; break; }
    }
    flags.sort((a, b) => a.rank - b.rank);
    out.push({ key: `job:${job.id}`, jobId: job.id, jobNumber: job.job_number, client: job.clients?.name || "Client", title: job.title || "", flags, rank: flags[0].rank, thumb, href: `${APP}/jobs/${job.id}` });
  }

  // ── STUDIO ── words waiting on a brief, or a new idea from the hub (lib/inbox)
  for (const i of inbox) {
    if (i.kind !== "brief") continue;
    const f: Flag = { rank: 1, tag: i.subject.startsWith("new idea") ? "NEW IDEA" : i.who === "designer" ? "DESIGNER WROTE" : "CLIENT WROTE", owner: "Corey", dept: "studio", line: i.subject.startsWith("new idea") ? "A new idea came in from their hub. Look at it" : `Their words are waiting on the brief. Reply or open it`, button: "Open the brief" };
    out.push({ key: i.key, jobId: null, jobNumber: "", client: i.client || "Client", title: i.title, flags: [f], rank: f.rank, thumb: null, href: `${APP}${i.href}` });
  }
  // ── INTAKE ── new intake forms and menu leads asking for a quote
  if (opts.companySlug) {
    const subs = await allRows<any>((f, t) => db.from("intake_submissions").select("id, company, project_name, contact_name, created_at").eq("company_slug", opts.companySlug).eq("status", "new").order("id").range(f, t));
    for (const s of subs) {
      const fl: Flag = { rank: 2, tag: "NEW INTAKE", owner: "Taylor", dept: "intake", line: `${s.contact_name || "Someone"} sent a project in ${day(String(s.created_at))}. Review it`, button: "Open intake" };
      out.push({ key: `intake:${s.id}`, jobId: null, jobNumber: "", client: s.company || "New client", title: s.project_name || "", flags: [fl], rank: fl.rank, thumb: null, href: `${APP}/intake` });
    }
  }
  if (companyId) {
    const leads = await allRows<any>((f, t) => db.from("menu_leads").select("id, email, status, contact, quote_requested_at, accepted_at, created_at").eq("company_id", companyId).in("status", ["quote_requested", "accepted"]).is("job_id", null).order("id").range(f, t));
    for (const l of leads) {
      const who = l.contact?.company || l.contact?.name || l.email || "A lead";
      // a fresh request is today's work; one left a week is Monday's cleanup
      const asked = String(l.quote_requested_at || l.created_at), age = daysBetween(asked, today);
      const fl: Flag | null = l.status === "accepted"
        ? { rank: 1, tag: "QUOTE ACCEPTED", owner: "Taylor", dept: "intake", line: `They accepted ${day(String(l.accepted_at || l.created_at))}. Turn it into a project`, button: "Open intake" }
        : age <= LEAD_FRESH_DAYS ? { rank: 2, tag: "QUOTE REQUESTED", owner: "Taylor", dept: "intake", line: `Asked for a quote ${day(asked)}. Send it`, button: "Open intake" }
        : weekly ? { rank: 3, tag: "QUOTE REQUEST WAITING", owner: "Taylor", dept: "intake", line: `Asked for a quote ${day(asked)}, ${plural(age, "day")} ago, and never got one. Quote it or close it`, button: "Open intake" }
        : null;
      if (fl) out.push({ key: `lead:${l.id}`, jobId: null, jobNumber: "", client: who, title: "Menu lead", flags: [fl], rank: fl.rank, thumb: null, href: `${APP}/intake` });
    }
  }
  out.push(...releases);

  // most urgent first; unsent invoices lead (Jon: "at the top"), then the
  // longest-waiting paid job, then by job number
  const invoiceFirst = (r: ActionRow) => r.flags.some(f => f.tag === INVOICE_TAG) ? 0 : 1;
  const waitOf = (r: ActionRow) => (r.jobId && paidBy.get(r.jobId)?.days) || 0;
  const rows = out.sort((a, b) => a.rank - b.rank || invoiceFirst(a) - invoiceFirst(b) || waitOf(b) - waitOf(a) || (a.jobNumber || a.client).localeCompare(b.jobNumber || b.client));
  return { rows, onHold: holdSummary };
}

// The email's list: backlogs that belong on the screen come out.
export function forEmail(list: ActionList): ActionList {
  const rows: ActionRow[] = [];
  for (const r of list.rows) {
    const flags = r.flags.filter(f => !f.screenOnly);
    if (flags.length) rows.push({ ...r, flags, rank: flags[0].rank });
  }
  return { ...list, rows };
}

// A flag's identity across a day's sends: the row and the tag, never the
// wording ("15 days ago" changes daily). The follow-ups (api/cron/alerts at
// 12, 3 and 6) diff these against what today's sends already carried.
export const flagKey = (r: ActionRow, f: Flag) => `${r.key}|${f.tag}`;
export const listKeys = (list: ActionList) => list.rows.flatMap(r => r.flags.map(f => flagKey(r, f)));

// What's new since today's earlier sends: only flags none of them carried.
export function onlyNew(list: ActionList, seen: Set<string>): ActionList {
  const rows: ActionRow[] = [];
  for (const r of list.rows) {
    const flags = r.flags.filter(f => !seen.has(flagKey(r, f)));
    if (flags.length) rows.push({ ...r, flags, rank: flags[0].rank });
  }
  return { rows, onHold: { count: 0, oldestDays: 0 } };
}

// One viewer's list (The House, the sidebar): flags they can't open the page
// for drop (money stays with the money pages), and rows left empty go.
export function forViewer(list: ActionList, canOpen: (path: string) => boolean): ActionList {
  const rows: ActionRow[] = [];
  for (const r of list.rows) {
    const flags = r.flags.filter(f => (!f.gate || canOpen(f.gate)) && canOpen(new URL(f.href || r.href).pathname));
    if (flags.length) rows.push({ ...r, flags, rank: flags[0].rank });
  }
  return { ...list, rows };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// a row as an instruction, from its most urgent flag
const whose = (c: string) => /s$/i.test(c) ? `${c}'` : `${c}'s`;
const ACTIONS: Record<string, (c: string) => string> = {
  [INVOICE_TAG]: c => `Send ${whose(c)} invoice`,
  [PAID_TAG]: c => `Send ${whose(c)} POs`,
  [PAID_ORDER_TAG]: c => `Place ${whose(c)} order`,
  "PAYMENT OVERDUE": c => `Chase ${whose(c)} payment`,
  "SHIP DATE PASSED": c => `Get ${whose(c)} order out`,
  "SHIPS SOON": c => `Get ${whose(c)} order ready to ship`,
  "PROOF WAITING": c => `Chase ${whose(c)} proof`,
  "BLANKS TO ORDER": c => `Order blanks for ${c}`,
  "POs TO SEND": c => `Send ${whose(c)} POs`,
  "QUOTE GONE QUIET": c => `Chase or cancel ${whose(c)} quote`,
  "TOTAL LOOKS OFF": c => `Check ${whose(c)} quantities`,
  "CARD TOTAL MISSING": c => `Enter ${whose(c)} card total`,
  "CARD CHARGE TO LOG": c => `Log ${whose(c)} card charge`,
  "REVISION ASKED": c => `Revise ${whose(c)} proof`,
  "VENDOR FLAGGED": c => `Answer the vendor on ${whose(c)} job`,
  "VENDOR LATE": c => `Get a new ship date for ${c}`,
  "CONFIRM SHIP DATE": c => `Confirm ${whose(c)} ship date`,
  "NEW IDEA": c => `Look at ${whose(c)} new idea`,
  "CLIENT WROTE": c => `Reply on ${whose(c)} brief`,
  "DESIGNER WROTE": c => `Reply to the designer on ${whose(c)} brief`,
  "NEW INTAKE": c => `Review ${whose(c)} intake`,
  "QUOTE REQUESTED": c => `Quote ${c}`,
  "QUOTE ACCEPTED": c => `Start ${whose(c)} project`,
  "SALE WINDOW ENDED": c => `Close ${whose(c)} sale`,
  "SALE CLOSES SOON": c => `Get ready to close ${whose(c)} sale`,
  "INVOICE TO FINALIZE": c => `Finalize ${whose(c)} invoice`,
  "COUNTS OFF": c => `Resolve ${whose(c)} counts`,
  "QUOTE REQUEST WAITING": c => `Quote ${c} or close it`,
};
export const actionFor = (r: ActionRow) => (ACTIONS[r.flags[0]?.tag] || (r.flags[0]?.dept === "releases" ? (c: string) => `Move ${whose(c)} release` : (c: string) => `Look at ${whose(c)} job`))(r.client);

// The first Action list carries this (Jon, Dec 1): what it is and why it
// matters. The route passes intro until one has been sent (mail_log).
export const INTRO = [
  "This is the new Action list. Every weekday at 9am, OpsHub sends one list of what needs doing, most urgent first. Each row says who owns it (Drake, Taylor or Abigail) and has a button straight to where it gets done.",
  "A row leaves the list when the work is recorded in OpsHub: the PO marked sent, the card total entered, the invoice sent. If you did it but didn't record it, it comes back tomorrow. The list is only as good as what's entered.",
  "Why it matters: a paid job sat for two months without its PO going out, and invoices have gone out weeks after the client had their goods. Both are money and trust. This catches them the next morning instead of the next month.",
  "The goal is an empty email. When there's nothing to do, it doesn't send.",
];

// followUp: a 12/3/6 update carrying only what's new since the last send,
// with the morning's score (how many of the 9am flags are handled)
export type FollowUp = { at: string; since: string; handled: number; of: number };
export function renderActionEmail(d: ActionList, todayIso = todayPacific(), opts: { intro?: boolean; followUp?: FollowUp } = {}): { subject: string; html: string; text: string } {
  const fu = opts.followUp;
  const rows = d.rows;
  const holdLine = d.onHold.count ? `${plural(d.onHold.count, "job")} on hold, the oldest for ${plural(d.onHold.oldestDays, "day")}. Cancel the dead ones so they stop counting.` : "";
  const now = rows.filter(r => r.rank === 0).length;
  const date = new Date(`${todayIso}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  // the subject is the one thing to do first (Jon: a call to action, not KPIs)
  const top = rows[0];
  const subject = top ? `${fu ? "New: " : ""}${actionFor(top)}${rows.length > 1 ? `, then ${rows.length - 1} more` : ""}` : "Action list: nothing waiting";
  const headline = fu ? `${plural(rows.length, "new thing")} since ${fu.since}` : now ? `${now} job${now === 1 ? " needs" : "s need"} you today` : `${plural(rows.length, "job")} to keep an eye on`;
  const score = fu && fu.of ? `Since 9am: ${fu.handled} of ${fu.of} handled.${fu.handled < fu.of ? ` ${fu.of - fu.handled} still open on The House.` : " Everything from this morning is done."}` : "";

  const rowHtml = (r: ActionRow) => `
    <tr>
      <td width="76" valign="top" style="padding:12px 12px 12px 0;">
        ${r.thumb ? `<img src="${esc(r.thumb)}" width="64" height="64" alt="" style="display:block;width:64px;height:64px;object-fit:cover;border-radius:8px;background:#f1f0ec;border:1px solid #e6e4df;" />`
          : `<div style="width:64px;height:64px;border-radius:8px;background:#f1f0ec;border:1px solid #e6e4df;"></div>`}
      </td>
      <td valign="top" style="padding:12px 0;border-bottom:1px solid #eeece8;">
        <div style="font-size:15px;font-weight:700;color:#111;line-height:1.3;">${esc(r.client)}</div>
        <div style="font-size:12px;color:#888;margin:1px 0 6px;">${esc([r.jobNumber, r.title].filter(Boolean).join(" · "))}</div>
        ${r.flags.map(f => `<div style="margin:0 0 4px;font-size:13px;color:#333;line-height:1.4;"><span style="font-size:10px;font-weight:800;letter-spacing:0.1em;color:${f.rank === 0 ? "#b45309" : "#666"};">${f.rank === 0 ? "&#9679; " : ""}${esc(f.tag)}</span> <span style="font-size:10px;font-weight:800;letter-spacing:0.1em;color:#111;">&rarr; ${esc(f.owner.toUpperCase())}</span><br/>${esc(f.line)}</div>`).join("")}
        <a href="${esc(r.flags[0].href || r.href)}" style="display:inline-block;margin-top:6px;padding:7px 14px;background:${r.rank === 0 ? "#111" : "#fff"};color:${r.rank === 0 ? "#fff" : "#111"};border:1px solid #111;border-radius:999px;text-decoration:none;font-weight:700;font-size:12px;letter-spacing:0.04em;">${esc(r.flags[0].button || "Open the job")} &rarr;</a>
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
  <div style="font-size:11px;color:#888;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:6px;">OpsHub &middot; Action list${fu ? ` &middot; ${esc(fu.at)} update` : ""} &middot; ${esc(date)}</div>
  ${opts.intro ? `<div style="margin:0 0 24px;padding:14px 16px;border-left:3px solid #111;background:#f6f5f2;border-radius:4px;">
    <div style="font-size:10px;font-weight:800;letter-spacing:0.1em;color:#111;margin-bottom:6px;">NEW &middot; WHAT THIS IS</div>
    ${INTRO.map(p => `<p style="margin:0 0 8px;font-size:13.5px;line-height:1.5;color:#222;">${esc(p)}</p>`).join("")}
  </div>` : ""}
  <div style="font-size:24px;font-weight:800;margin:0 0 ${score ? 6 : 22}px;line-height:1.2;">${headline}</div>
  ${score ? `<div style="font-size:14px;color:#444;margin:0 0 22px;">${esc(score)} <a href="${APP}/house" style="color:#111;">Open The House &rarr;</a></div>` : ""}
  ${sections}
  <div style="font-size:12px;color:#999;line-height:1.5;">${fu ? "Updates at 12, 3 and 6 carry only what's new since the last email. Nothing new, no email." : "Weekday mornings at 9: jobs that need something, most urgent first. A job leaves the list once it's handled. Put a job On hold to park it."}</div>
</div>`.trim();
  const text = [...(opts.intro ? [`WHAT THIS IS\n${INTRO.join("\n\n")}`] : []), `${headline} (${date})${score ? `\n${score}` : ""}`, ...SECTIONS.map((title, rank) => {
    const mine = rows.filter(r => r.rank === rank);
    const hold = rank === 3 && holdLine ? `\n${holdLine}` : "";
    return mine.length || hold ? `${title.toUpperCase()}\n${mine.map(r => `- ${[r.client, r.jobNumber, r.title].filter(Boolean).join(", ")}\n${r.flags.map(f => `  ${f.tag} (${f.owner}): ${f.line}`).join("\n")}\n  ${r.flags[0].href || r.href}`).join("\n")}${hold}` : "";
  }).filter(Boolean)].join("\n\n");
  return { subject, html, text };
}
