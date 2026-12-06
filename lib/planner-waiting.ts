// WHAT'S WAITING ON A CLIENT'S PLANNER (Dec 5 2026). The Planners list is
// home (Jon: "every time I go to do work on an open thing, I go straight to
// the planner for that client"): each row says what needs HPD there, so you
// know which Planner to open. Read-only; every count is something the
// Planner itself shows.
//   fromClient — the client's moves since HPD last opened it (planner_events
//                vs line_sheets.hpd_seen_at, mig 230): shares, notes, answers
//   revisions  — Change cards: his asks, HPD's to make
//   designer   — designer orders with something new (unread) / still out
//   releases   — Final ones changed since (release_changes not acked) and
//                open lines without sizes (mig 229)
//   toOrder    — As is cards in no open release and not ordered (the
//                Fantasy Hat case: ready, nothing pulling it)
import { OPEN_RELEASE } from "@/lib/line-sheets";

type Db = any;
export type Waiting = {
  fromClient: { shares: number; notes: number; answers: number; releases: number };
  revisions: number;
  designer: { unread: number; out: number };
  changed: string[];          // Final releases with changes the store doesn't match yet
  noSizes: number;            // lines on open releases without sizes
  toOrder: number;
  busy: boolean;              // anything above worth a look
};
const OPEN_WO = ["out", "delivered", "in_revision"];

async function all(q: (from: number, to: number) => any): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

export async function plannerWaiting(db: Db, sheets: { id: string; client_id: string; hpd_seen_at: string | null }[]): Promise<Record<string, Waiting>> {
  const out: Record<string, Waiting> = {};
  if (!sheets.length) return out;
  const ids = sheets.map(s => s.id), clients = sheets.map(s => s.client_id);
  const sheetOfClient = Object.fromEntries(sheets.map(s => [s.client_id, s.id]));
  for (const s of sheets) out[s.id] = { fromClient: { shares: 0, notes: 0, answers: 0, releases: 0 }, revisions: 0, designer: { unread: 0, out: 0 }, changed: [], noSizes: 0, toOrder: 0, busy: false };
  const oldest = sheets.map(s => s.hpd_seen_at || "1970-01-01").sort()[0];

  const [events, cards, rels, wos] = await Promise.all([
    all((f, t) => db.from("planner_events").select("sheet_id, kind, at").in("sheet_id", ids).gt("at", oldest).range(f, t)),
    all((f, t) => db.from("line_sheet_items").select("id, sheet_id, client_verdict, dropped, order_job_id, added_in").in("sheet_id", ids).eq("dropped", false).range(f, t)),
    all((f, t) => db.from("releases").select("id, title, status, client_id").in("client_id", clients).in("status", OPEN_RELEASE).range(f, t)),
    all((f, t) => db.from("design_work_orders").select("state, last_designer_at, hpd_seen_at, art_briefs(client_id), items(jobs:job_id(client_id))").in("state", OPEN_WO).range(f, t)),
  ]);

  const seen = Object.fromEntries(sheets.map(s => [s.id, s.hpd_seen_at || "1970-01-01"]));
  for (const e of events) {
    if (e.at <= seen[e.sheet_id]) continue;
    const c = out[e.sheet_id].fromClient;
    if (e.kind === "share") c.shares++;
    else if (e.kind === "note") c.notes++;
    else if (e.kind === "verdict") c.answers++;
    else if (e.kind === "release_add" || e.kind === "release_remove") c.releases++;
  }

  // cards in an open release
  const relIds = rels.map(r => r.id);
  const slots = relIds.length ? await all((f, t) => db.from("release_slots").select("release_id, line_id, line_sheet_item_id, sizes").in("release_id", relIds).range(f, t)) : [];
  const inRelease = new Set(slots.map(s => s.line_sheet_item_id).filter(Boolean));
  for (const c of cards) {
    if (c.added_in == null) continue;                       // a draft he hasn't seen
    if (c.client_verdict === "change" && !c.order_job_id) out[c.sheet_id].revisions++;
    if (c.client_verdict === "asis" && !c.order_job_id && !inRelease.has(c.id)) out[c.sheet_id].toOrder++;
  }

  // releases: lines without sizes while it's being planned; Final with changes
  const relById = Object.fromEntries(rels.map(r => [r.id, r]));
  for (const s of slots) {
    const r = relById[s.release_id], sheet = r && sheetOfClient[r.client_id];
    if (!sheet || !["building", "ready"].includes(r.status) || String(s.line_id || "").startsWith("open:")) continue;
    if (!(s.sizes || []).length) out[sheet].noSizes++;
  }
  const finals = rels.filter(r => r.status === "ready");
  if (finals.length) {
    const ch = await all((f, t) => db.from("release_changes").select("release_id").in("release_id", finals.map(r => r.id)).is("acked_at", null).range(f, t));
    const changedIds = new Set(ch.map(c => c.release_id));
    for (const r of finals) if (changedIds.has(r.id) && sheetOfClient[r.client_id]) out[sheetOfClient[r.client_id]].changed.push(r.title);
  }

  // designer orders, by the client their design or item belongs to
  for (const w of wos) {
    const cid = w.art_briefs?.client_id || w.items?.jobs?.client_id;
    const sheet = cid && sheetOfClient[cid];
    if (!sheet) continue;
    const unread = !!w.last_designer_at && (!w.hpd_seen_at || w.last_designer_at > w.hpd_seen_at);
    if (unread) out[sheet].designer.unread++; else out[sheet].designer.out++;
  }

  for (const w of Object.values(out)) {
    const f = w.fromClient;
    w.busy = !!(f.shares + f.notes + f.answers + f.releases + w.revisions + w.designer.unread + w.changed.length + w.noSizes + w.toOrder);
  }
  return out;
}
