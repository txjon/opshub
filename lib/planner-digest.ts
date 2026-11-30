// THE CLIENT DIGEST (Nov 29 2026; replaces the client daily digest retired
// Aug 3). Every 10 minutes api/cron/client-digest claims the Planner events
// (lib/planner-events) no digest has carried yet and, if there are any, sends
// ONE email: a section per client, a row per card, most urgent first:
//   into a release → change asked (his words) → shared → the other answers.
// A card's events since the last digest fold into one row: answers show
// where they went ("As is → Pass"); a flip that lands back where it started
// says nothing, and a plain Pass is left out.
import { publishedFace, publishedImageIds, type SheetImage } from "@/lib/line-sheets";
import { signFile } from "@/lib/file-sign";

type Db = any;
export type EventRow = {
  id: string; sheet_id: string; item_id: string | null; kind: string;
  from_verdict: string | null; to_verdict: string | null; note: string | null;
  release_id: string | null; release_title: string | null; at: string;
};
type Card = { id: string; name: string | null; item_no: number | null; images: SheetImage[]; dropped: boolean; client_verdict: string | null };
type Row = {
  card: Card | null; rank: number; lines: string[]; quote: string | null; thumb: string | null;
};
export type ClientSection = { client: string; sheetId: string; rows: Row[] };

const WORD: Record<string, string> = { asis: "As is", change: "Change", pass: "Pass", liked: "Liked" };
const word = (v: string | null) => (v ? WORD[v] || v : "no answer");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cardName = (c: Card | null) => {
  if (!c) return "A card";
  const no = c.item_no != null ? `#${String(c.item_no).padStart(2, "0")} ` : "";
  return `${no}${c.name || "Untitled"}`;
};

// One row per card: what changed since the last digest, ranked.
// rank 0 into a release · 1 change asked · 2 shared · 3 other answers · 4 notes
const TAGS = ["IN A RELEASE", "CHANGE ASKED", "SHARED", "ANSWERED", "NOTE"];
function fold(events: EventRow[], card: Card | null, releases: Map<string, string>): Omit<Row, "thumb"> | null {
  const lines: string[] = [];
  let rank = 4, quote: string | null = null;
  // a change is asked: answered Change, shared with words, or new words on a
  // card that's still a Change
  const asksChange = events.some(e => e.to_verdict === "change" || (e.kind === "share" && !!e.note)) || card?.client_verdict === "change";
  const shared = events.find(e => e.kind === "share");
  if (shared) { lines.push(shared.note ? "Shared it, asking for a change" : "Shared it"); rank = shared.note ? 1 : 2; }
  // answers: where it started → where it ended
  const answers = events.filter(e => e.kind === "verdict");
  if (answers.length) {
    const from = answers[0].from_verdict, to = answers[answers.length - 1].to_verdict;
    // a Pass isn't work to be called to (Jon, Nov 29), nor is taking one
    // back; a Pass that stops work (As is → Pass, Change → Pass) still is
    const passOnly = (to === "pass" && from !== "asis" && from !== "change") || (from === "pass" && to === null);
    if (from !== to && !passOnly) {
      lines.push(to ? (from ? `${word(from)} → ${word(to)}` : word(to)) : `Took back ${word(from)}`);
      rank = Math.min(rank, to === "change" ? 1 : 3);
    }
  }
  // their newest words on it (a note event with no words = cleared)
  const words = events.filter(e => e.kind === "note" || e.note);
  const last = words[words.length - 1];
  if (last?.note) {
    quote = last.note;
    if (!lines.length) lines.push("Wrote a note");
    rank = Math.min(rank, asksChange ? 1 : 4);
  } else if (last && !lines.length) lines.push("Cleared the note");
  // releases: net in or out, per release (by title: a deleted release's
  // events have lost their id, mig 224)
  const net = new Map<string, number>();
  for (const e of events) if (e.kind === "release_add" || e.kind === "release_remove") {
    const k = e.release_title || (e.release_id && releases.get(e.release_id)) || "a release";
    net.set(k, (net.get(k) || 0) + (e.kind === "release_add" ? 1 : -1));
  }
  for (const [title, n] of net) {
    if (n > 0) { lines.unshift(`Added to ${title}`); rank = 0; }
    if (n < 0) { lines.push(`Took out of ${title}`); rank = Math.min(rank, 3); }
  }
  if (!lines.length) return null;
  return { card, rank, lines, quote };
}

export async function buildSections(db: Db, events: EventRow[]): Promise<ClientSection[]> {
  const sheetIds = [...new Set(events.map(e => e.sheet_id))];
  const itemIds = [...new Set(events.map(e => e.item_id).filter(Boolean))] as string[];
  const relIds = [...new Set(events.map(e => e.release_id).filter(Boolean))] as string[];
  const [{ data: sheets, error: e1 }, { data: items, error: e2 }, { data: rels, error: e3 }] = await Promise.all([
    db.from("line_sheets").select("id, client_id, clients(name)").in("id", sheetIds).range(0, 999),
    itemIds.length ? db.from("line_sheet_items").select("id, name, item_no, images, dropped, client_verdict").in("id", itemIds).range(0, 4999) : Promise.resolve({ data: [], error: null }),
    relIds.length ? db.from("releases").select("id, title").in("id", relIds).range(0, 999) : Promise.resolve({ data: [], error: null }),
  ]);
  // a failed read must not send half an email and lose the rest: throw, and
  // the cron hands the events back
  const bad = e1 || e2 || e3;
  if (bad) throw new Error(bad.message);
  const cards = new Map<string, Card>(((items || []) as any[]).map(i => [i.id, { ...i, images: Array.isArray(i.images) ? i.images : [] }]));
  const releases = new Map<string, string>(((rels || []) as any[]).map(r => [r.id, r.title || "a release"]));
  const APP = "https://app.housepartydistro.com";

  const out: ClientSection[] = [];
  for (const s of (sheets || []) as any[]) {
    const mine = events.filter(e => e.sheet_id === s.id);
    const published = await publishedImageIds(db, s.id);
    const byCard = new Map<string, EventRow[]>();
    for (const e of mine) { const k = e.item_id || e.id; byCard.set(k, [...(byCard.get(k) || []), e]); }
    const rows: Row[] = [];
    for (const [k, evs] of byCard) {
      const card = cards.get(k) || null;
      const r = fold(evs.sort((a, b) => a.at.localeCompare(b.at)), card, releases);
      if (!r) continue;
      const face = card ? publishedFace(card.images, published) || card.images.find(i => (i as any).fromClient)?.driveId || null : null;
      // a link that opens this one picture, never the client's hub token (lib/file-sign)
      rows.push({ ...r, thumb: face ? `${APP}/api/files/thumbnail?id=${encodeURIComponent(face)}&thumb=1&size=240&s=${signFile(face)}` : null });
    }
    if (!rows.length) continue;
    rows.sort((a, b) => a.rank - b.rank);
    out.push({ client: s.clients?.name || "A client", sheetId: s.id, rows });
  }
  return out.sort((a, b) => a.rows[0].rank - b.rows[0].rank || b.rows.length - a.rows.length);
}

// The email. Its own layout (not the client template): a work list, a
// picture per card, one button per client straight to their planner.
export function renderDigest(sections: ClientSection[]): { subject: string; html: string; text: string } {
  const APP = "https://app.housepartydistro.com";
  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  const subject = sections.length === 1
    ? `${sections[0].client}: ${total} update${total === 1 ? "" : "s"} on their Planner`
    : `Planner: ${sections.map(s => `${s.client} ${s.rows.length}`).join(" · ")}`;
  const rowHtml = (r: Row) => `
    <tr>
      <td width="76" valign="top" style="padding:10px 12px 10px 0;">
        ${r.thumb ? `<img src="${esc(r.thumb)}" width="64" height="64" alt="" style="display:block;width:64px;height:64px;object-fit:cover;border-radius:8px;background:#f1f0ec;border:1px solid #e6e4df;" />`
          : `<div style="width:64px;height:64px;border-radius:8px;background:#f1f0ec;border:1px solid #e6e4df;"></div>`}
      </td>
      <td valign="top" style="padding:10px 0;border-bottom:1px solid #eeece8;">
        <div style="font-size:10px;font-weight:800;letter-spacing:0.1em;color:${r.rank <= 1 ? "#b45309" : "#888"};margin-bottom:3px;">${TAGS[r.rank]}</div>
        <div style="font-size:15px;font-weight:700;color:#111;line-height:1.3;">${esc(cardName(r.card))}</div>
        <div style="font-size:13px;color:#444;margin-top:2px;">${r.lines.map(esc).join(" · ")}</div>
        ${r.quote ? `<div style="font-size:13px;color:#111;margin-top:6px;padding:6px 10px;border-left:3px solid #b45309;background:#fbf8f2;">&ldquo;${esc(r.quote)}&rdquo;</div>` : ""}
      </td>
    </tr>`;
  const sectionHtml = (s: ClientSection, named: boolean) => `
    <div style="margin:0 0 28px;">
      ${named ? `<div style="font-size:20px;font-weight:800;color:#111;text-transform:uppercase;letter-spacing:-0.01em;margin:0 0 4px;">${esc(s.client)}</div>` : ""}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${s.rows.map(rowHtml).join("")}</table>
      <div style="margin-top:14px;"><a href="${APP}/studio/line-sheets/${s.sheetId}" style="display:inline-block;padding:11px 22px;background:#111;color:#fff;border-radius:999px;text-decoration:none;font-weight:700;font-size:13px;letter-spacing:0.04em;">Open ${named ? `${esc(s.client)}&rsquo;s ` : "their "}Planner &rarr;</a></div>
    </div>`;
  const html = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;max-width:560px;margin:0;padding:24px 20px;color:#111;">
  <div style="font-size:11px;color:#888;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:6px;">OpsHub &middot; Client digest</div>
  <div style="font-size:24px;font-weight:800;margin:0 0 22px;line-height:1.2;">${total} new from ${sections.length === 1 ? esc(sections[0].client) : `${sections.length} clients`}</div>
  ${sections.map(s => sectionHtml(s, sections.length > 1)).join("")}
  <div style="font-size:12px;color:#999;line-height:1.5;">What clients did on their Planners since the last digest. Checked every 10 minutes; nothing new, no email. Clicks made while signed in to OpsHub aren&rsquo;t counted.</div>
</div>`.trim();
  const text = sections.map(s => `${s.client.toUpperCase()}\n${s.rows.map(r => `- ${cardName(r.card)}: ${r.lines.join(" · ")}${r.quote ? `\n  "${r.quote}"` : ""}`).join("\n")}\nOpen: ${APP}/studio/line-sheets/${s.sheetId}`).join("\n\n");
  return { subject, html, text };
}
