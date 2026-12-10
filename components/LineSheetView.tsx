"use client";
import { useEffect, useRef, useState } from "react";
import { ImageLightbox } from "@/components/DriveThumb";
import { VerdictRow } from "@/components/LineSheetVerdicts";
import { ReleaseImage, type ReleaseImagePiece } from "@/components/ReleaseImage";

// THE LINE SHEET VIEW — one presentation, two seats. Releases sit on top
// (their cards and open spots, Dec 2026); the verdict groups below hold
// everything not in a release (Jon, Nov 26 2026: "we
// see it internally how he sees it… I like the way his looks better"). The
// client's hub page and HPD's builder both render THIS: the group chips, the
// cards, As is · Change · Pass, notes folded behind 💬, NEW / UPDATED. HPD's
// seat adds only what HPD needs on top: drafts (badge DRAFT), the item number,
// hover tools on the picture, tap-to-select, and drag in Concepts.
//
// The parent owns loading; this owns the interaction (optimistic verdicts and
// notes, the hold, the note box) and hands every write to `save`, so the
// client's POST and HPD's PATCH share every rule.
export const LS = { bg: "#0a0a0a", panel: "#131313", surface: "#1e1e1e", line: "rgba(255,255,255,.13)", line2: "rgba(255,255,255,.07)", text: "#fff", dim: "rgba(255,255,255,.6)", faint: "rgba(255,255,255,.38)", amber: "#f4b22b", green: "#58c93c", blue: "#8fc7d8", red: "#ff5a6e", font: "Inter, -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif", mono: "ui-monospace, 'SF Mono', Menlo, monospace" };
const C = LS;
const thumbUrl = (id: string, size = 500) => `/api/files/thumbnail?id=${id}&thumb=1&size=${size}`;

export type ViewItem = {
  id: string; name: string | null; item_no: number | null;
  images: { id?: string; driveId: string; name?: string | null }[];
  badge: "new" | "updated" | "draft" | null;
  verdict: "asis" | "change" | "pass" | "liked" | null; verdictBy: "client" | "hpd" | null;
  note: string | null; noteStale: boolean;
  reworked?: boolean;   // he wrote on it and new art is up since (lib/line-sheets askedAgain)
  // on an order (Dec 10 2026): shown in its release only, answers locked.
  // orderNo/orderHref = the job, HPD's seat only
  ordered?: boolean; orderNo?: string | null; orderHref?: string | null;
};
type Settable = "asis" | "change" | "pass";
export type SaveBody = { itemId: string; verdict?: Settable | null; note?: string | null; seen?: true };
type Handle = { listeners?: any; attributes?: any };

type Group = "fresh" | "asis" | "change" | "liked" | "concepts" | "pass";
// UPDATED and not answered yet: up top, so a change he asked for comes back
// where he'll see it, not buried in Concepts (Jon, Nov 26). NEW pieces wear
// their badge in Concepts, so a batch of new ones never buries the asks in
// motion (Jon, Nov 27). Answering
// moves it to its verdict's group and retires the badge. A card he wrote on
// that got new art stays up top until he answers the new version, even after a look.
// `fresh` = the badge as LOADED: a look retires the badge on screen but only
// an answer moves the card (the next load knows about the look).
const groupOf = (it: ViewItem, fresh: Set<string>): Group => it.verdict === "asis" || it.verdict === "change" || it.verdict === "liked" || it.verdict === "pass" ? it.verdict
  : fresh.has(it.id) || it.reworked ? "fresh" : "concepts";
// top to bottom: what's new to look at, what's being worked, what's decided,
// what needs an answer, the open concepts, and what he passed on
const GROUPS: { id: Group; name: string; hint?: string }[] = [
  { id: "fresh", name: "Updated" },
  // Revisions above Final (Jon, Dec 5 2026): what's being worked comes first
  { id: "change", name: "Revisions", hint: "We're on these. We'll post the new version here." },
  { id: "asis", name: "Final" },
  { id: "liked", name: "You liked these", hint: "As is, or change something?" },
  { id: "concepts", name: "Ideas" },
  { id: "pass", name: "Passed" },
];

// A release as the planner sees it (lib/line-sheets boardReleases). lineup =
// its cards and open spots in order (the release sections at the top).
export type OpenSpot = { id: string; format: string; note: string | null };
export type ViewRelease = {
  id: string; title: string; status: string; target_live_date: string | null; window_close_date?: string | null; cardIds: string[];
  // design = the card's folder: 2+ cards of one design are its blank options
  lineup?: ({ cardId: string; slotId?: string; sizes?: string[] | null; design?: string | null } | { open: OpenSpot } | { line: ReleaseLineView })[];
  changes?: { id: string; name: string | null; what: string; actor: "client" | "hpd"; at: string }[];   // HPD only: since Final, not yet in the store
};
// any other line on a release: a catalog re-run, a piece in production, a Studio idea
export type ReleaseLineView = { id: string; name: string; kind: "rerun" | "made" | "idea"; note: string | null; thumb: string | null; sizes?: string[] | null };

// THE SIZES A LINE COMES IN (mig 229, Dec 5 2026): what the store is built
// from. Under each piece in a release; tap to pick. Both seats while it's not
// live; HPD any time before production.
const STD_SIZES = ["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "OS"];
export function SizeStrip({ sizes, editable, onSave, small }: { sizes: string[] | null | undefined; editable: boolean; onSave: (next: string[]) => Promise<string | null>; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const has = (sizes || []).length > 0;
  if (!has && !editable) return null;
  const extras = pick.filter(z => !STD_SIZES.includes(z));
  const toggle = (z: string) => setPick(p => p.includes(z) ? p.filter(x => x !== z) : [...p, z]);
  const addCustom = () => { const v = custom.trim().toUpperCase().slice(0, 16); if (v && !pick.includes(v)) setPick(p => [...p, v]); setCustom(""); };
  const chip = (z: string) => { const on = pick.includes(z); return (
    <button key={z} onClick={() => toggle(z)} aria-pressed={on} style={{ minWidth: 48, height: 40, padding: "0 10px", borderRadius: 10, border: `1px solid ${on ? C.text : C.line}`, background: on ? C.text : "transparent", color: on ? C.bg : C.dim, fontFamily: C.mono, fontSize: 13, fontWeight: 700, cursor: "pointer" }}>{z}</button>
  ); };
  return (<>
    <button disabled={!editable} onClick={() => { setPick(sizes || []); setErr(""); setOpen(true); }} title={editable ? "The sizes it comes in" : undefined}
      style={{ display: "block", width: "100%", textAlign: "left", marginTop: 5, padding: 0, background: "none", border: "none", cursor: editable ? "pointer" : "default", fontFamily: C.mono, fontSize: small ? 9.5 : 10.5, letterSpacing: "0.02em", color: has ? C.dim : C.amber, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
      {has ? (sizes || []).join(" ") : "+ Sizes"}
    </button>
    {open && (
      <div onClick={e => { if (e.target === e.currentTarget && !busy) setOpen(false); }} style={{ position: "fixed", inset: 0, zIndex: 320, background: "rgba(0,0,0,.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, width: "100%", maxWidth: 380, padding: "18px 18px 16px", fontFamily: C.font, color: C.text }}>
          <div style={{ fontSize: 14, fontWeight: 900, textTransform: "uppercase" }}>Sizes it comes in</div>
          <div style={{ fontSize: 11.5, color: C.faint, marginTop: 4 }}>What the store gets set up with.</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 14 }}>{STD_SIZES.map(chip)}{extras.map(chip)}</div>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <input value={custom} onChange={e => setCustom(e.target.value)} onKeyDown={e => { if (e.key === "Enter") addCustom(); }} placeholder="Another size (YXL, 5XL…)"
              style={{ flex: 1, minWidth: 0, height: 40, padding: "0 12px", background: C.surface, border: `1px solid ${C.line}`, borderRadius: 10, color: C.text, fontFamily: C.font, fontSize: 13, outline: "none" }} />
            <button onClick={addCustom} disabled={!custom.trim()} style={{ height: 40, padding: "0 14px", borderRadius: 10, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontFamily: C.font, fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", opacity: custom.trim() ? 1 : 0.4 }}>Add</button>
          </div>
          {err && <div style={{ color: C.red, fontSize: 12, marginTop: 10 }}>{err}</div>}
          <div style={{ display: "flex", gap: 10, marginTop: 16, alignItems: "center" }}>
            <button disabled={busy} onClick={() => setOpen(false)} style={{ background: "none", border: "none", color: C.faint, fontFamily: C.font, fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", padding: 0 }}>Cancel</button>
            <button disabled={busy} onClick={async () => { setBusy(true); setErr(""); const e = await onSave(pick); setBusy(false); if (e) setErr(e); else setOpen(false); }}
              style={{ marginLeft: "auto", height: 42, padding: "0 22px", borderRadius: 10, border: "none", background: C.text, color: C.bg, fontFamily: C.font, fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer" }}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </div>
      </div>
    )}
  </>);
}
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: string | null) => { const m = d && /^(\d{4})-(\d{2})-(\d{2})/.exec(d); return m ? `${MON[+m[2] - 1]} ${+m[3]}` : ""; };
// two releases can share a name (FOG has two "12-2026 Pre-Order"): the date tells them apart
const relLabel = (r: ViewRelease, all: ViewRelease[]) => all.some(o => o.id !== r.id && o.title.trim().toLowerCase() === r.title.trim().toLowerCase()) && r.target_live_date ? `${r.title} · ${day(r.target_live_date)}` : r.title;

export function LineSheetView({ items: itemsIn, stamp, head, save, onSettled, stickyTop = 0, readOnly, staff, releases = [], addToRelease, addLines, lineSizes }: {
  items: ViewItem[];
  stamp: unknown;                              // changes on every fresh load (the parent's data object)
  head: React.ReactNode;                       // title, version line, note (each seat its own)
  save: (b: SaveBody) => Promise<true | string>;   // the write; a string = it failed, and why
  onSettled?: (hadFailure: boolean) => void;   // every queued write is done (reload here, once)
  readOnly?: boolean;                          // archived: look, don't touch
  stickyTop?: number;                          // the group chips stick under the seat's own top bar
  // The planner (Jon, Nov 27 2026): each release is a filter chip, and an
  // As is card carries "Add to release" (the client's seat; HPD adds from
  // the selection menu). addToRelease(card, releaseId) adds it; null = a
  // new release; it runs in the write queue after any answer still saving,
  // and the seat reloads in onSettled. `addable` = the ids it can add to.
  releases?: ViewRelease[];
  addToRelease?: { add: (it: ViewItem, releaseId: string | null) => Promise<true | string>; addable: string[] };
  // the client's "+ Add" on a release he can still change: from his catalog (Dec 2026)
  addLines?: (r: ViewRelease) => void;
  // a release line's sizes (mig 229), saved by the seat's own route → error or null
  lineSizes?: (r: ViewRelease, slotId: string, sizes: string[]) => Promise<string | null>;
  staff?: {
    selected: string[];
    onSelect: (id: string, shift: boolean) => void;
    numberOf: (it: ViewItem) => string | null;
    tools: (it: ViewItem) => React.ReactNode;             // on the picture, shown on hover
    footnote?: (it: ViewItem) => React.ReactNode;         // one quiet line, e.g. "on HPD-2611-022"
    onRename: (it: ViewItem, name: string) => void;       // the name is a dotted-underline editable for HPD
    // HPD arranges inside every group (Jon, Nov 29: "we're curating a
    // presentation"): wrap a group's grid (dnd-kit) and pass the picture's
    // drag handle back into card(). The client's answers move cards between groups.
    arrange?: (list: ViewItem[], card: (it: ViewItem, h?: Handle) => React.ReactNode) => React.ReactNode;
    // Open spots on a release (Dec 2026): tap one to fill it (the page fills
    // it with the picked card, or asks which), × takes it out, + adds more.
    spots?: {
      onSpot: (r: ViewRelease, spot: OpenSpot) => void;
      onRemove: (r: ViewRelease, spot: OpenSpot) => void;
      onAdd: (r: ViewRelease) => void;                         // "+ Add": from the catalog, or open spots
      onRemoveLine: (r: ViewRelease, line: ReleaseLineView) => void;
      onRenameLine: (r: ViewRelease, line: ReleaseLineView, name: string) => void;
      onAck: (r: ViewRelease) => void;                         // Got it: the store matches the changes since Final
    };
    // Create order from a release (Dec 10 2026): its As is cards not yet
    // ordered, as that release's lines (lib/planner-order)
    onOrder?: (r: ViewRelease, cardIds: string[]) => void;
  };
}) {
  // local, optimistic edits over the parent's items; a fresh load replaces them
  const [patches, setPatches] = useState<Record<string, Partial<ViewItem>>>({});
  useEffect(() => { setPatches({}); }, [stamp]);
  const items = itemsIn.map(it => patches[it.id] ? { ...it, ...patches[it.id] } : it);
  const freshIds = new Set(itemsIn.filter(it => it.badge === "updated").map(it => it.id));
  const groupOfIt = (it: ViewItem) => groupOf(it, freshIds);
  const [filter, setFilter] = useState<string | null>(null);     // a group, "rel:<id>", or null = everything
  const [relFor, setRelFor] = useState<string | null>(null);     // the card whose "Add to release" list is open
  const [adding, setAdding] = useState(false);
  // the note box open on one card: "change" = what should change (a Change
  // saves with it), "note" = editing a note that's there
  const [noteFor, setNoteFor] = useState<{ id: string; mode: "change" | "note" } | null>(null);
  // a card just answered keeps its spot until the next card is touched, so it
  // never jumps out from under a finger
  const [hold, setHold] = useState<{ id: string; group: Group } | null>(null);
  const [zoom, setZoom] = useState<ViewItem | null>(null);
  // the viewer opened on a design's blank options: their card ids, in order
  // (a snapshot, so an answer that regroups the release never pulls one away)
  const [optsOf, setOptsOf] = useState<string[] | null>(null);
  // the release image maker (HPD): the release it's open on
  const [imageOf, setImageOf] = useState<string | null>(null);
  const [err, setErr] = useState("");
  // The layout, both seats (Jon, Nov 27): "list" = full cards, "grid" =
  // small tiles (3 across on a phone) to look over; a tile shows its answer,
  // and the full-screen viewer answers. Remembered per browser, per seat.
  // the client starts on the grid (Jon, Nov 28); HPD on big cards
  const [layout, setLayout] = useState<"list" | "grid">(staff ? "list" : "grid");
  const layoutKey = staff ? "planner-layout-hpd" : "planner-layout";
  useEffect(() => { try { const v = localStorage.getItem(layoutKey); if (v === "grid" || v === "list") setLayout(v); } catch {} }, []);
  // A note box open when the layout or the viewer changes: its textarea
  // unmounts without a blur (iPhone), so save what's typed first, like pick()
  const flushNote = () => {
    if (!noteFor || !noteRef.current) return;
    const it = items.find(x => x.id === noteFor.id), el = noteRef.current;
    el.dataset.cancel = "1";
    if (it) void saveNote(it, el.value, noteFor.mode); else setNoteFor(null);
  };
  const pickLayout = (l: "list" | "grid") => {
    flushNote();
    setLayout(l); try { localStorage.setItem(layoutKey, l); } catch {}
  };
  const tiles = layout === "grid";
  // the viewer shows the card as it is now (answers update it live)
  const zoomed = zoom ? items.find(x => x.id === zoom.id) || null : null;
  const closeZoom = () => { flushNote(); setZoom(null); setOptsOf(null); };
  // notes stay folded behind a comment icon (Jon, Nov 26); tap it to read
  const [shownNotes, setShownNotes] = useState<string[]>([]);
  // On a phone the note box's blur can land just BEFORE the tap that caused
  // it. noteClosed remembers that blur for a moment, so the tap that follows
  // (Change to confirm, the same verdict, Change again to back out) never
  // undoes or reopens what the blur just did.
  const noteClosed = useRef<{ id: string; at: number } | null>(null);
  // one write at a time, in order: a note save and the tap after it can't race
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const noteRef = useRef<HTMLTextAreaElement | null>(null);       // the open note box, read when a verdict is tapped
  useEffect(() => { if (!err) return; const t = setTimeout(() => setErr(""), 6000); return () => clearTimeout(t); }, [err]);

  const who = staff ? "hpd" as const : "client" as const;
  const shownGroup = (it: ViewItem): Group => hold && hold.id === it.id ? hold.group : groupOfIt(it);
  // RELEASES ON TOP (Jon, Dec 2026: "start with what's been decided on, and
  // continue to build from below"). A card in a release shows there only,
  // with its answer buttons live; the groups below are the rest of the field.
  const inRelease = new Set(releases.flatMap(r => r.cardIds));
  const byGroup: Record<Group, ViewItem[]> = { fresh: [], asis: [], change: [], liked: [], concepts: [], pass: [] };
  for (const it of items) if (!inRelease.has(it.id)) byGroup[shownGroup(it)].push(it);

  // pending = writes still queued; the parent hears once when they're all
  // done, so a reload never wipes an edit that hasn't been sent yet
  const pending = useRef(0);
  const failed = useRef(false);
  // any write takes its turn in the one queue (verdicts, notes, adding to
  // a release): nothing jumps an answer that hasn't saved yet
  const queued = (write: () => Promise<true | string>): Promise<boolean> => {
    pending.current++;
    const run = chain.current.then(async () => {
      const r = await write().catch(() => "That didn't save. Check your connection and try again.");
      if (r !== true) { setErr(r); failed.current = true; }
      return r === true;
    }).finally(() => { if (--pending.current === 0) { const f = failed.current; failed.current = false; onSettled?.(f); } });
    chain.current = run;
    return run;
  };
  const post = (body: SaveBody) => queued(() => save(body));
  const patchLocal = (id: string, p: Partial<ViewItem>) => setPatches(m => ({ ...m, [id]: { ...m[id], ...p } }));
  const keepSpot = (it: ViewItem) => setHold({ id: it.id, group: hold && hold.id === it.id ? hold.group : groupOfIt(it) });
  // acting on a card lets the last one answered move to its group
  const touch = (it: ViewItem) => { if (hold && hold.id !== it.id) setHold(null); if (noteFor && noteFor.id !== it.id) setNoteFor(null); };
  // a verdict or note from the client retires the badge; HPD's never does
  const seenPatch = staff ? {} : { badge: null };

  // As is / Pass save at once; tapping the one it has undoes it. Change
  // opens the note box: it saves when it says what should change.
  async function pick(it: ViewItem, v: Settable) {
    // A note box open on ANOTHER card: the tap doesn't blur it (the buttons
    // never take focus), so save what's typed there first; the chain keeps
    // the order.
    if (noteFor && noteFor.id !== it.id && noteRef.current) {
      const other = items.find(x => x.id === noteFor.id);
      const el = noteRef.current;
      el.dataset.cancel = "1";
      // not awaited: saveNote queues its write synchronously, so order holds
      if (other) void saveNote(other, el.value, noteFor.mode);
      else setNoteFor(null);
    }
    // The note box on this card is still open (the tap didn't take focus):
    // the tap is the answer, with what's typed in the box.
    const el = noteFor?.id === it.id ? noteRef.current : null;
    if (el && noteFor) {
      const mode = noteFor.mode;
      const text = el.value.replace(/\s*\n\s*/g, " ").trim();
      el.dataset.cancel = "1";             // its unmount blur must not save again
      setErr("");
      if (mode === "change" && v === "change") { if (text) await saveNote(it, text, "change"); else setNoteFor(null); return; }
      if (mode === "change") {
        // typed a change, then picked As is / Pass: that verdict, note kept
        setNoteFor(null);
        keepSpot(it);
        patchLocal(it.id, { verdict: v, verdictBy: who, ...(text ? { note: text, noteStale: false } : {}), ...seenPatch });
        if (text) await post({ itemId: it.id, note: text });
        await post({ itemId: it.id, verdict: v });
        return;
      }
      // editing a note, then Change: that note IS what should change (empty:
      // ask for it)
      if (v === "change") {
        if (text) await saveNote(it, text, "change"); else setNoteFor({ id: it.id, mode: "change" });
        return;
      }
      // editing a note: save it; the verdict it has confirms, another switches
      await saveNote(it, text, "note");
      noteClosed.current = null;
      if (v === it.verdict) return;
      // (falls through to set As is / Pass below)
    }
    const nc = noteClosed.current;
    const afterNote = !!nc && nc.id === it.id && Date.now() - nc.at < 700;
    noteClosed.current = null;
    // the tap that closed the note box: Change confirmed (or backed out of),
    // or the verdict it already has. Nothing more to do.
    if (afterNote && (v === "change" || v === it.verdict)) return;
    setErr("");
    touch(it);
    if (v === "change" && it.verdict !== "change") { setNoteFor({ id: it.id, mode: "change" }); return; }
    const next = it.verdict === v ? null : v;
    setNoteFor(null);
    keepSpot(it);
    patchLocal(it.id, { verdict: next, verdictBy: next ? who : null, ...seenPatch });
    await post({ itemId: it.id, verdict: next });
  }

  // Opening a piece full screen = the client looked: its NEW / UPDATED badge
  // retires (mig 214). HPD taps a picture to select it instead.
  function openZoom(it: ViewItem, options: string[] | null = null) {
    flushNote();
    setZoom(it);
    setOptsOf(options);
    if (staff || !it.badge || it.badge === "draft") return;
    patchLocal(it.id, { badge: null });
    void save({ itemId: it.id, seen: true }).catch(() => {});
  }

  async function saveNote(it: ViewItem, raw: string, mode: "change" | "note") {
    const note = raw.replace(/\s*\n\s*/g, " ").trim() || null;
    setNoteFor(null);
    noteClosed.current = { id: it.id, at: Date.now() };
    setErr("");
    if (mode === "change") {
      if (!note) return;   // nothing said: no Change
      keepSpot(it);
      patchLocal(it.id, { verdict: "change", verdictBy: who, note, noteStale: false, ...seenPatch });
      await post({ itemId: it.id, verdict: "change", note });
      return;
    }
    if ((it.note || null) === note || (!note && it.verdict === "change")) return;   // a Change keeps its note
    patchLocal(it.id, { note, noteStale: false, ...seenPatch });
    await post({ itemId: it.id, note });
  }

  const quote = (text: string) => <span style={{ fontStyle: "italic", overflowWrap: "anywhere" }}>&ldquo;{text}&rdquo;</span>;
  const cap = (text: string, color: string = C.faint) => <span style={{ display: "block", fontSize: 9.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color, marginBottom: 3 }}>{text}</span>;
  // the note box (one open at a time, on the card or in the viewer: noteRef)
  const noteBox = (it: ViewItem, open: { mode: "change" | "note" }) => (
    <textarea key={open.mode} ref={noteRef} autoFocus rows={2} defaultValue={open.mode === "change" && (it.noteStale || it.verdict !== "change") ? "" : it.note || ""} maxLength={500}
      placeholder={open.mode === "change" ? (staff ? "What should change? (their words)" : "What should change?") : "Note"} aria-label={open.mode === "change" ? "What should change?" : "Note"}
      // Escape cancels: flag it so the blur that follows doesn't save
      onBlur={e => { if (e.currentTarget.dataset.cancel) return; saveNote(it, e.target.value, open.mode); }}
      onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } if (e.key === "Escape") { e.currentTarget.dataset.cancel = "1"; setNoteFor(null); } }}
      style={{ display: "block", width: "100%", boxSizing: "border-box", marginTop: 8, background: C.surface, border: `1px solid ${open.mode === "change" ? C.amber : C.line}`, borderRadius: 8, outline: "none", color: C.text, fontSize: 16, fontFamily: C.font, padding: "7px 9px", resize: "none", lineHeight: 1.35 }} />
  );
  // the note as read: tap it to edit
  const noteText = (it: ViewItem) => it.note ? (
    <button disabled={readOnly} onClick={() => { touch(it); setNoteFor({ id: it.id, mode: it.verdict === "change" ? "change" : "note" }); }} title={readOnly ? undefined : "Edit"}
      style={{ display: "block", width: "100%", textAlign: "left", marginTop: 8, background: "none", border: "none", padding: 0, cursor: "pointer", color: C.dim, fontSize: 12, fontFamily: C.font, lineHeight: 1.4 }}>
      {/* the note on the picture on screen, or what was asked on the one before it */}
      {it.noteStale ? cap(it.verdict ? (staff ? "Asked on the last version" : "You asked, on the last version") : (staff ? "Asked. New version is up" : "You asked. Updated, good now?"), it.verdict ? C.faint : C.amber) : it.verdict === "change" ? cap("What to change", C.amber) : null}
      {quote(it.note)}
    </button>
  ) : null;
  const verdicts = (it: ViewItem) => (
    <>
      <VerdictRow value={it.verdict === "liked" ? null : it.verdict} pending={noteFor?.id === it.id && noteFor.mode === "change"} onPick={v => pick(it, v)}
        p={{ line: C.line, dim: C.dim, ink: C.bg, green: C.green, amber: C.amber, red: C.red, font: C.font }} />
      {it.verdictBy === "hpd" && it.verdict && it.verdict !== "liked" && <div style={{ marginTop: 6, fontSize: 9.5, color: C.faint, letterSpacing: "0.04em" }}>Marked by HPD</div>}
    </>
  );

  // "+ Add to release" on an As is card (the client's seat), on the card and in the viewer
  const relPicker = (it: ViewItem) => {
    // any card he hasn't passed (Dec 2026: concepts go into a pre-order too)
    if (!addToRelease || it.verdict === "pass") return null;
    const inRels = releases.filter(r => r.cardIds.includes(it.id));
    const can = releases.filter(r => addToRelease.addable.includes(r.id) && !r.cardIds.includes(it.id));
    const go = async (rid: string | null) => {
      setAdding(true);
      const ok = await queued(() => addToRelease.add(it, rid));
      setAdding(false);
      if (ok) setRelFor(null);
    };
    const row: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", background: C.surface, border: `1px solid ${C.line}`, borderRadius: 8, padding: "8px 10px", color: C.text, fontFamily: C.font, fontSize: 11.5, fontWeight: 700, cursor: "pointer" };
    return (
      <div style={{ marginTop: 8 }}>
        {inRels.length > 0 && <div style={{ fontSize: 10, color: C.dim, marginBottom: 4 }}>In {inRels.map(r => relLabel(r, releases)).join(", ")}</div>}
        {relFor === it.id ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {can.map(r => <button key={r.id} disabled={adding} onClick={() => go(r.id)} style={row}>{relLabel(r, releases)}</button>)}
            <button disabled={adding} onClick={() => go(null)} style={{ ...row, background: "transparent", color: C.dim }}>+ New release</button>
            <button disabled={adding} onClick={() => setRelFor(null)} style={{ background: "none", border: "none", color: C.faint, fontSize: 11, fontFamily: C.font, cursor: "pointer", padding: "2px 0" }}>{adding ? "Adding…" : "Cancel"}</button>
          </div>
        ) : (
          <button onClick={() => { touch(it); setRelFor(it.id); }}
            style={{ background: "none", border: "none", borderBottom: `1px dotted ${C.dim}`, padding: 0, color: C.text, fontFamily: C.font, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>+ Add to release</button>
        )}
      </div>
    );
  };

  // an ordered card's answer is settled: one quiet mark instead of the buttons
  const orderedMark = (it: ViewItem, small = false) => (
    <div style={{ fontSize: small ? 8.5 : 10, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: C.blue }}>
      {"\u2713 Ordered"}{it.orderNo && (it.orderHref
        ? <> · <a href={it.orderHref} onClick={e => e.stopPropagation()} style={{ color: C.blue, fontFamily: C.mono, letterSpacing: 0 }}>{it.orderNo}</a></>
        : <span style={{ fontFamily: C.mono, letterSpacing: 0 }}> · {it.orderNo}</span>)}
    </div>
  );
  const card = (it: ViewItem, handle?: Handle) => {
    const imgs = it.images || [];
    const open = noteFor?.id === it.id && zoom?.id !== it.id ? noteFor : null;
    const sel = staff ? staff.selected.indexOf(it.id) : -1;
    // the item number, on both seats: "#19" in a text means the same card to both
    const no = staff ? staff.numberOf(it) : it.item_no != null ? String(it.item_no).padStart(2, "0") : null;
    const foot = staff?.footnote?.(it);
    const badgeCol = it.badge === "new" ? C.green : it.badge === "draft" ? C.blue : C.amber;
    return (
      <div key={it.id} className="lsx-card" data-card={it.id} style={{ background: C.panel, border: `1px solid ${sel >= 0 ? C.blue : C.line}`, outline: sel >= 0 ? `2px solid ${C.blue}` : "none", outlineOffset: -1, borderRadius: 14, overflow: "hidden", width: "100%", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column" }}>
        <div {...(handle?.attributes || {})} {...(handle?.listeners || {})}
          onClick={e => { if (staff && !it.ordered) staff.onSelect(it.id, e.shiftKey); else if (imgs[0]) openZoom(it); }}
          // HPD: a click selects, so a double-click opens it big (the two clicks cancel out)
          onDoubleClick={staff && imgs[0] ? () => openZoom(it) : undefined}
          role="button" aria-label={staff ? (sel >= 0 ? "Deselect" : "Select") : "View larger"}
          // overflow hidden: with it, aspect-ratio holds even for a tall picture
          // (otherwise the picture's height wins and the card grows)
          style={{ position: "relative", aspectRatio: "1", overflow: "hidden", width: "100%", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", cursor: staff ? (handle ? "grab" : "pointer") : "zoom-in", touchAction: handle ? "manipulation" : undefined, WebkitTouchCallout: "none", userSelect: "none" }}>
          {imgs.length > 1 ? (
            <>
              <img key={imgs[0].driveId} src={thumbUrl(imgs[0].driveId, 800)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} style={{ width: "62%", height: "92%", objectFit: "contain", marginRight: "-14%", zIndex: 2, mixBlendMode: "multiply" }} onError={(e: any) => { e.target.style.opacity = 0.15; }} />
              <img key={imgs[1].driveId} src={thumbUrl(imgs[1].driveId, 800)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} style={{ width: "62%", height: "92%", objectFit: "contain", zIndex: 1, mixBlendMode: "multiply" }} onError={(e: any) => { e.target.style.display = "none"; }} />
            </>
          ) : imgs[0] ? (
            <img key={imgs[0].driveId} src={thumbUrl(imgs[0].driveId, 800)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain" }}
              // a tall sheet (Jon, Nov 27): show its middle, top and bottom
              // cropped; the full picture opens on tap. Keyed by the
              // picture, so a Replace starts fresh (no crop or fade carried over)
              onLoad={(e: any) => { const m = e.target; if (m.naturalHeight > m.naturalWidth * 1.15) m.style.objectFit = "cover"; }}
              onError={(e: any) => { e.target.style.opacity = 0.15; }} />
          ) : null}
          {it.badge && <span style={{ position: "absolute", top: tiles ? 5 : 8, left: tiles ? 5 : 8, fontSize: tiles ? 7.5 : 8.5, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: badgeCol, background: "rgba(10,10,10,.85)", borderRadius: 6, padding: "3px 8px", zIndex: 3 }}>{it.badge}</span>}
          {no && <span style={{ position: "absolute", left: tiles ? 5 : 8, bottom: tiles ? 5 : 8, fontFamily: C.mono, fontSize: 10, fontWeight: 700, color: "#555", background: "rgba(255,255,255,.92)", borderRadius: 5, padding: "2px 6px", zIndex: 3 }}>{no}</span>}
          {staff && sel >= 0 && <span style={{ position: "absolute", right: 8, top: 8, background: C.blue, color: C.bg, borderRadius: 999, width: 22, height: 22, display: "grid", placeItems: "center", fontSize: 11, fontWeight: 900, zIndex: 3 }}>{sel + 1}</span>}
          {staff && imgs[0] && sel < 0 && <button className="lsx-tool" title="View big" aria-label="View big"
            onClick={e => { e.stopPropagation(); openZoom(it); }} onMouseDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()}
            style={{ position: "absolute", right: tiles ? 5 : 8, bottom: tiles ? 5 : 8, zIndex: 3, color: "#555", background: "rgba(255,255,255,.92)", border: "none", borderRadius: 6, width: 26, height: 26, display: "grid", placeItems: "center", cursor: "zoom-in", padding: 0 }}>
            <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 3h6v6" /><path d="M9 21H3v-6" /><path d="M21 3l-7 7" /><path d="M3 21l7-7" /></svg>
          </button>}
          {imgs.length > 2 && !tiles && <span style={{ position: "absolute", right: staff ? 40 : 8, bottom: 8, fontSize: 9, fontWeight: 800, color: "#555", background: "rgba(255,255,255,.92)", borderRadius: 5, padding: "2px 6px", zIndex: 3 }}>+{imgs.length - 2}</span>}
          {staff && sel < 0 && !it.ordered && staff.tools(it)}
        </div>
        {tiles ? (
          <div style={{ padding: "6px 7px 7px", flex: 1, display: "flex", flexDirection: "column", gap: 3 }}>
            <div style={{ fontSize: 10, fontWeight: 800, textTransform: "uppercase", lineHeight: 1.2, overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflowWrap: "anywhere" }}>{it.name || (it.item_no ? String(it.item_no).padStart(2, "0") : "Untitled")}</div>
            {it.ordered ? <span style={{ marginTop: "auto" }}>{orderedMark(it, true)}</span> : it.verdict && it.verdict !== "liked" && <span style={{ marginTop: "auto", fontSize: 8.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: it.verdict === "asis" ? C.green : it.verdict === "change" ? C.amber : C.faint }}>{it.verdict === "asis" ? "✓ As is" : it.verdict === "change" ? "✎ Change" : "✕ Pass"}</span>}
          </div>
        ) : (
        <div style={{ padding: "10px 12px 12px", flex: 1, display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            {staff && !readOnly && !it.ordered ? (
              // Wraps and grows; one logical line: Enter finishes, no newlines saved
              <textarea key={`${it.id}:${it.name || ""}`} rows={1} defaultValue={it.name || ""} placeholder="Name it" aria-label="Name"
                ref={el => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }}
                onInput={e => { const el = e.currentTarget; el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
                onBlur={e => staff.onRename(it, e.target.value.replace(/\s*\n\s*/g, " ").trim())}
                style={{ flex: 1, minWidth: 0, background: "none", border: "none", borderBottom: "1px dotted rgba(255,255,255,.3)", outline: "none", padding: 0, color: C.text, fontFamily: C.font, fontSize: 12.5, fontWeight: 800, textTransform: "uppercase", lineHeight: 1.25, resize: "none", overflow: "hidden", display: "block" }} />
            ) : (
              <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 800, textTransform: "uppercase", lineHeight: 1.25 }}>{it.name || (it.item_no ? String(it.item_no).padStart(2, "0") : "Untitled")}</div>
            )}
            {it.note && !open && (
              <button onClick={() => setShownNotes(n => n.includes(it.id) ? n.filter(x => x !== it.id) : [...n, it.id])}
                aria-label={shownNotes.includes(it.id) ? "Hide note" : "Show note"} aria-expanded={shownNotes.includes(it.id)}
                style={{ flex: "none", margin: "-6px -6px 0 0", padding: 6, background: "none", border: "none", cursor: "pointer", color: shownNotes.includes(it.id) ? C.text : it.verdict === "change" ? C.amber : C.dim, display: "grid", placeItems: "center" }}>
                <svg width={16} height={16} viewBox="0 0 24 24" fill={shownNotes.includes(it.id) ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
              </button>
            )}
          </div>
          {open ? noteBox(it, open) : shownNotes.includes(it.id) ? noteText(it) : null}
          {foot}
          {/* actions pinned to the card's foot: every card in a row lines up, whatever the name or note length */}
          <div style={{ marginTop: "auto", paddingTop: 10, ...(readOnly ? { pointerEvents: "none", opacity: 0.6 } : {}) }}>
            {it.ordered ? orderedMark(it) : <>{verdicts(it)}{relPicker(it)}</>}
          </div>
        </div>
        )}
      </div>
    );
  };

  const groups = GROUPS.map(g => ({ ...g, list: byGroup[g.id], n: byGroup[g.id].length })).filter(g => g.n);
  // each release = a section on top and a filter chip: its cards on this
  // board and its open spots, in lineup order. HPD sees every open release
  // (to add spots); the client, those with something on them or that he can
  // still add to (an empty dated target).
  type CardEntry = { it: ViewItem; slotId?: string; sizes?: string[] | null; design?: string | null };
  type OptsEntry = { opts: CardEntry[]; all: ViewItem[]; design: string; picked: number };
  type Entry = { open: OpenSpot } | { line: ReleaseLineView } | CardEntry | OptsEntry;
  const wanted = (it: ViewItem) => it.verdict === "asis" || it.verdict === "change";
  const relChips = releases.map(r => {
    const lineup: NonNullable<ViewRelease["lineup"]> = r.lineup || r.cardIds.map(cardId => ({ cardId }));
    const raw = lineup.map(l => "open" in l ? { open: l.open } : "line" in l ? { line: l.line } : { it: items.find(i => i.id === l.cardId), slotId: l.slotId, sizes: l.sizes, design: l.design || null })
      .filter(e => !("it" in e) || e.it) as (Exclude<Entry, OptsEntry>)[];
    // BLANK OPTIONS (Dec 7 2026, Jon): a design's cards in one release are its
    // options. Each one he picks (As is, or a Change in the works) is its own
    // piece, with its sizes; the ones still unanswered stay together on one
    // tile, a single spot until the first pick ("pick all 3: it adds a spot").
    const byDesign: Record<string, CardEntry[]> = {};
    for (const e of raw) if ("it" in e && e.design) (byDesign[e.design] ||= []).push(e);
    const entries: Entry[] = [], placed = new Set<string>();
    for (const e of raw) {
      const all = "it" in e && e.design ? byDesign[e.design] : null;
      if (!all || all.length < 2 || !("it" in e)) { entries.push(e); continue; }
      if (placed.has(e.design!)) continue;
      placed.add(e.design!);
      const picked = all.filter(m => wanted(m.it)), rest = all.filter(m => !wanted(m.it));
      entries.push(...picked);
      if (rest.length) entries.push({ opts: rest, all: all.map(m => m.it), design: e.design!, picked: picked.length });
    }
    const spots = entries.filter(e => "open" in e).length;
    // what's on it: the options still open count once, and only before a pick
    const pieces = entries.filter(e => !("open" in e) && !("opts" in e && e.picked > 0)).length;
    return { id: `rel:${r.id}`, name: relLabel(r, releases), r, entries, spots, pieces };
  }).filter(x => x.entries.length || staff?.spots || (addLines && addToRelease?.addable.includes(x.r.id)));
  const active = filter && (groups.some(g => g.id === filter) || relChips.some(x => x.id === filter)) ? filter : null;
  const activeRel = relChips.find(x => x.id === active) || null;
  // a hole in the lineup: what goes there, his idea if there is one
  const spotTile = (x: typeof relChips[number], sp: OpenSpot) => (
    <div key={sp.id} style={{ position: "relative", display: "flex", flexDirection: "column" }}>
      <button onClick={() => staff?.spots?.onSpot(x.r, sp)} disabled={!staff?.spots || readOnly} title={staff?.spots ? "Fill this spot: pick a card first, or tap to choose one" : undefined}
        style={{ aspectRatio: "1", width: "100%", border: `2px dashed ${C.line}`, borderRadius: tiles ? 10 : 14, background: "transparent", color: C.text, fontFamily: C.font, cursor: staff?.spots ? "pointer" : "default", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6, padding: 10, boxSizing: "border-box", textAlign: "center" }}>
        <span style={{ fontSize: tiles ? 11 : 15, fontWeight: 900, textTransform: "uppercase", letterSpacing: "0.02em" }}>{sp.format}</span>
        {sp.note && !tiles && <span style={{ fontSize: 11.5, color: C.dim, lineHeight: 1.4 }}>{sp.note}</span>}
        <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: C.amber }}>Open spot</span>
      </button>
      {staff?.spots && !readOnly && <button onClick={() => staff.spots!.onRemove(x.r, sp)} aria-label={`Remove the ${sp.format} spot`} title="Remove this spot"
        style={{ position: "absolute", top: 6, right: 6, width: 22, height: 22, borderRadius: 999, border: "none", background: "rgba(255,255,255,.12)", color: C.text, fontSize: 13, cursor: "pointer", lineHeight: 1 }}>×</button>}
    </div>
  );
  // a line that isn't a board card: a catalog re-run, a variant, a piece
  // already made. Its picture, name and one quiet line; managed on the release.
  const KIND: Record<ReleaseLineView["kind"], string> = { rerun: "Run it back", made: "In production", idea: "From the Studio" };
  const lineTile = (x: typeof relChips[number], ln: ReleaseLineView) => (
    <div key={ln.id} style={{ position: "relative", display: "flex", flexDirection: "column", background: tiles ? "transparent" : C.panel, border: tiles ? "none" : `1px solid ${C.line2}`, borderRadius: tiles ? 10 : 14, overflow: "hidden" }}>
      <span style={{ display: "block", aspectRatio: "1", background: "#fff", borderRadius: tiles ? 10 : 0, overflow: "hidden" }}>
        {ln.thumb && <img src={thumbUrl(ln.thumb, 500)} alt="" loading="lazy" referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />}
      </span>
      <div style={{ padding: tiles ? "5px 2px 0" : "12px 14px 14px" }}>
        {staff?.spots && !readOnly && !tiles
          // the name it sells under (the store's product name: sales match on it)
          ? <input key={ln.name} defaultValue={ln.name} aria-label="Name" title="The name it sells under"
              onBlur={e => { const v = e.target.value.trim(); if (v && v !== ln.name) staff.spots!.onRenameLine(x.r, ln, v); else e.target.value = ln.name; }}
              onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              style={{ width: "100%", boxSizing: "border-box", background: "transparent", border: "none", borderBottom: `1px dotted ${C.faint}`, outline: "none", color: C.text, fontFamily: C.font, fontSize: 14, fontWeight: 900, textTransform: "uppercase", padding: "0 0 2px" }} />
          : <div style={{ fontSize: tiles ? 10.5 : 14, fontWeight: 900, textTransform: "uppercase", lineHeight: 1.2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: tiles ? "nowrap" : "normal" }}>{ln.name}</div>}
        <div style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: ln.kind === "rerun" ? C.green : C.blue, marginTop: 5 }}>{KIND[ln.kind]}</div>
        {ln.note && !tiles && <div style={{ fontSize: 11.5, color: C.dim, marginTop: 4, lineHeight: 1.4 }}>{ln.note}</div>}
        {sizeStrip(x.r, ln.id, ln.sizes)}
      </div>
      {staff?.spots && !readOnly && <button onClick={() => staff.spots!.onRemoveLine(x.r, ln)} aria-label={`Take ${ln.name} off the release`} title="Take it off the release"
        style={{ position: "absolute", top: 6, right: 6, width: 22, height: 22, borderRadius: 999, border: "none", background: "rgba(10,10,10,.75)", color: "#fff", fontSize: 13, cursor: "pointer", lineHeight: 1 }}>×</button>}
    </div>
  );
  // the name the options share ("Fear the Darkness LA Cocoa" + "... Carbon
  // Black" → "Fear the Darkness"), else the first one's
  const designName = (list: ViewItem[]) => {
    const words = list.map(it => (it.name || "").split(/\s+/).filter(Boolean));
    const common: string[] = [];
    for (let k = 0; words.length && k < words[0].length; k++) {
      if (words.every(w => (w[k] || "").toLowerCase() === words[0][k].toLowerCase())) common.push(words[0][k]); else break;
    }
    const name = common.join(" ").replace(/[\s\-–·:,]+$/, "");
    return name || list[0]?.name || "Options";
  };
  // the options still to answer, one tile: tap it to go through them
  const optsTile = (g: OptsEntry) => {
    const opts = g.opts.map(m => m.it);
    const ids = g.all.map(it => it.id);
    const face = opts[0].images?.[0]?.driveId;
    const fresh = opts.some(it => it.badge === "new" || it.badge === "updated");
    const count = g.picked ? `${opts.length} more option${opts.length === 1 ? "" : "s"}` : `${opts.length} options`;
    return (
      <button key={`opts:${g.design}`} className="lsx-card" onClick={() => { touch(opts[0]); openZoom(opts[0], ids); }} aria-label={`${designName(g.all)}: ${count}`}
        style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", boxSizing: "border-box", padding: 0, textAlign: "left", background: C.panel, border: `1px solid ${C.line}`, borderRadius: tiles ? 10 : 14, overflow: "hidden", cursor: "pointer", fontFamily: C.font, color: C.text }}>
        <span style={{ position: "relative", display: "block", width: "100%", aspectRatio: "1", background: "#fff", overflow: "hidden" }}>
          {face && <img src={thumbUrl(face, 800)} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain" }} />}
          {fresh && <span style={{ position: "absolute", top: tiles ? 5 : 8, left: tiles ? 5 : 8, fontSize: tiles ? 7.5 : 8.5, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: C.green, background: "rgba(10,10,10,.85)", borderRadius: 6, padding: "3px 8px" }}>new</span>}
          {/* the others, small: there's more than one to look at */}
          <span style={{ position: "absolute", right: tiles ? 4 : 8, bottom: tiles ? 4 : 8, display: "flex", gap: 3 }}>
            {opts.slice(1, 4).map(it => it.images?.[0] && <img key={it.id} src={thumbUrl(it.images[0].driveId, 200)} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false}
              style={{ width: tiles ? 20 : 34, height: tiles ? 20 : 34, objectFit: "contain", background: "#fff", border: "1px solid rgba(0,0,0,.18)", borderRadius: 5 }} />)}
          </span>
        </span>
        <span style={{ display: "flex", flexDirection: "column", gap: 3, padding: tiles ? "6px 7px 7px" : "10px 12px 12px", flex: 1 }}>
          <span style={{ fontSize: tiles ? 10 : 12.5, fontWeight: 800, textTransform: "uppercase", lineHeight: 1.2, overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflowWrap: "anywhere" }}>{designName(g.all)}</span>
          <span style={{ marginTop: "auto", fontSize: tiles ? 8.5 : 10, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: C.amber }}>{count}</span>
          {!tiles && <span style={{ fontSize: 11.5, color: C.faint }}>{g.picked ? "Want another? Pick it too." : "Pick one, or more than one."}</span>}
        </span>
      </button>
    );
  };
  // sizes: both seats until it's live, HPD until production
  const sizesEditable = (r: ViewRelease) => !readOnly && !!lineSizes && (staff ? r.status !== "cut" && r.status !== "done" : r.status === "building" || r.status === "ready");
  // an ordered line's sizes are on its order now: change them there
  const sizeStrip = (r: ViewRelease, slotId: string | undefined, sizes: string[] | null | undefined, locked = false) =>
    slotId ? <SizeStrip sizes={sizes} small={tiles} editable={!locked && sizesEditable(r)} onSave={next => lineSizes!(r, slotId, next)} /> : null;
  // where it stands, in the words the client uses (Dec 5 2026: Final is the
  // starting gun for the store, not a lock)
  const STAGE: Record<string, [string, string]> = { building: ["Not final", C.amber], ready: ["Final", C.green], live: ["Live", "#fd3aa3"], closed: ["Closed", C.faint] };
  const relSection = (x: typeof relChips[number]) => {
    const st = STAGE[x.r.status];
    const ch = staff ? x.r.changes || [] : [];
    const noSizes = x.entries.filter(e => !("open" in e) && !("opts" in e) && !(("line" in e ? e.line.sizes : e.sizes) || []).length).length;
    // what can go on an order from here: the As is cards not ordered yet
    const toOrder = x.entries.flatMap(e => "it" in e && e.it.verdict === "asis" && !e.it.ordered ? [e.it.id] : []);
    return (
    <section key={x.id} className="lsx-sec">
      {st && <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.12em", textTransform: "uppercase", color: st[1], marginBottom: 4 }}>{st[0]}</div>}
      <h2 style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "0.02em", margin: 0, color: C.text }}>{x.name}</h2>
      <div style={{ fontSize: 11.5, color: C.faint, marginTop: 4 }}>
        {[x.r.target_live_date ? `opens ${day(x.r.target_live_date)}` : "", x.r.window_close_date ? `closes ${day(x.r.window_close_date)}` : "", x.spots ? `${x.pieces} of ${x.pieces + x.spots} filled` : `${x.pieces} piece${x.pieces === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
        {x.spots > 0 && <span style={{ color: C.amber }}> · {x.spots} open</span>}
        {noSizes > 0 && x.pieces > 0 && <span style={{ color: C.amber }}> · {noSizes} without sizes</span>}
        {staff && x.pieces > 0 && <button onClick={() => setImageOf(x.r.id)} title="One picture of the release, for an email or a story"
          style={{ marginLeft: 12, background: "none", border: "none", borderBottom: `1px dotted ${C.dim}`, padding: 0, color: C.text, fontFamily: C.font, fontSize: 11.5, fontWeight: 700, cursor: "pointer" }}>Make an image</button>}
        {staff?.onOrder && !readOnly && toOrder.length > 0 && <button onClick={() => staff.onOrder!(x.r, toOrder)} title="Each As is card goes on one new order, with its sizes and retail from this release"
          style={{ marginLeft: 12, background: "none", border: "none", borderBottom: `1px dotted ${C.dim}`, padding: 0, color: C.text, fontFamily: C.font, fontSize: 11.5, fontWeight: 700, cursor: "pointer" }}>Create order ({toOrder.length})</button>}
      </div>
      {ch.length > 0 && (
        <div style={{ marginTop: 12, borderLeft: `3px solid ${C.amber}`, padding: "8px 12px", background: C.panel, borderRadius: 8, maxWidth: 640 }}>
          <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: C.amber }}>Changed since Final · {ch.length}</div>
          {ch.map(c => <div key={c.id} style={{ fontSize: 12, color: C.dim, marginTop: 5, lineHeight: 1.4 }}><b style={{ color: C.text }}>{c.name || "A line"}</b> {c.what}<span style={{ color: C.faint }}> · {c.actor === "client" ? "client" : "HPD"}</span></div>)}
          {staff?.spots && !readOnly && <button onClick={() => staff.spots!.onAck(x.r)} title="The store matches these changes"
            style={{ marginTop: 10, height: 34, padding: "0 16px", borderRadius: 8, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontFamily: C.font, fontSize: 10.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer" }}>Got it, store matches</button>}
        </div>
      )}
      <div style={grid}>
        {x.entries.map(e => "open" in e ? spotTile(x, e.open) : "line" in e ? lineTile(x, e.line) : "opts" in e ? optsTile(e)
          : <div key={e.it.id} style={{ minWidth: 0, display: "grid", gridTemplateRows: "1fr auto" }}>{card(e.it)}{sizeStrip(x.r, e.slotId, e.sizes, !!e.it.ordered)}</div>)}
        {!readOnly && (staff?.spots || (addLines && addToRelease?.addable.includes(x.r.id))) && (
          <button onClick={() => staff?.spots ? staff.spots.onAdd(x.r) : addLines!(x.r)} style={{ aspectRatio: "1", width: "100%", border: `2px dashed ${C.line2}`, borderRadius: tiles ? 10 : 14, background: "transparent", color: C.faint, fontFamily: C.font, fontSize: 11, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer" }}>+ Add</button>
        )}
      </div>
    </section>
    );
  };
  // Picking a group keeps the chip row in view instead of leaving the reader
  // staring at the bottom of a shorter page.
  function choose(id: string | null) {
    setFilter(id); setHold(null);
    const bar = document.querySelector(".lsx-filters") as HTMLElement | null;
    if (bar && bar.getBoundingClientRect().top <= parseFloat(getComputedStyle(bar).top || "0") + 1) {
      const y = (bar.parentElement?.querySelector(".lsx-anchor") as HTMLElement | null)?.getBoundingClientRect().top;
      if (y != null) window.scrollTo({ top: window.scrollY + y - parseFloat(getComputedStyle(bar).top || "0"), behavior: "smooth" });
    }
  }
  const grid: React.CSSProperties = tiles
    ? { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100px, calc((100% - 16px) / 3)), 1fr))", gap: 8, marginTop: 12 }
    : { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: 12, marginTop: 12 };
  // the layout switch: two small icons, the one on shows filled
  const layoutSwitch = (
    <span role="group" aria-label="Layout" style={{ flex: "none", marginLeft: "auto", display: "flex", gap: 2, alignSelf: "center" }}>
      {(["list", "grid"] as const).map(l => (
        <button key={l} onClick={() => pickLayout(l)} aria-pressed={layout === l} aria-label={l === "list" ? "Big cards" : "Grid"} title={l === "list" ? "Big cards" : "Grid"}
          style={{ background: layout === l ? C.surface : "none", border: `1px solid ${layout === l ? C.line : "transparent"}`, borderRadius: 7, padding: 6, cursor: "pointer", color: layout === l ? C.text : C.faint, display: "grid", placeItems: "center" }}>
          <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            {l === "list" ? <><rect x="5" y="3" width="14" height="8" rx="1.5" /><rect x="5" y="13" width="14" height="8" rx="1.5" /></>
              : <>{[3, 10, 17].flatMap(y => [3, 10, 17].map(x => <rect key={`${x}${y}`} x={x} y={y} width="4.5" height="4.5" rx="1" />))}</>}
          </svg>
        </button>
      ))}
    </span>
  );

  // going through a design's blank options in the viewer: each answered on its own
  const optsNav = (cur: ViewItem) => {
    const list = (optsOf || []).map(id => items.find(i => i.id === id)).filter(Boolean) as ViewItem[];
    const k = list.findIndex(it => it.id === cur.id);
    if (list.length < 2 || k < 0) return null;
    const go = (it: ViewItem) => { if (it.id !== cur.id) openZoom(it, optsOf); };
    const arrow: React.CSSProperties = { flex: "none", width: 36, height: 36, borderRadius: 999, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontSize: 18, cursor: "pointer", lineHeight: 1 };
    const mark = (it: ViewItem) => it.verdict === "asis" ? ["✓", C.green] : it.verdict === "change" ? ["✎", C.amber] : it.verdict === "pass" ? ["✕", C.faint] : null;
    return (
      <div style={{ marginBottom: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button onClick={() => go(list[(k - 1 + list.length) % list.length])} aria-label="Previous option" style={arrow}>‹</button>
          <div style={{ flex: 1, minWidth: 0, textAlign: "center" }}>
            <div style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: C.amber }}>Option {k + 1} of {list.length}</div>
            <div style={{ fontSize: 12.5, fontWeight: 800, textTransform: "uppercase", marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cur.name || "Untitled"}</div>
          </div>
          <button onClick={() => go(list[(k + 1) % list.length])} aria-label="Next option" style={arrow}>›</button>
        </div>
        <div style={{ display: "flex", gap: 6, justifyContent: "center", marginTop: 8, flexWrap: "wrap" }}>
          {list.map((it, j) => { const m = mark(it); return (
            <button key={it.id} onClick={() => go(it)} aria-label={`Option ${j + 1}: ${it.name || "Untitled"}`} aria-current={j === k}
              style={{ position: "relative", width: 44, height: 44, padding: 0, borderRadius: 8, overflow: "hidden", background: "#fff", border: `2px solid ${j === k ? C.text : "transparent"}`, cursor: "pointer" }}>
              {it.images?.[0] && <img src={thumbUrl(it.images[0].driveId, 200)} alt="" referrerPolicy="no-referrer" draggable={false} style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />}
              {m && <span style={{ position: "absolute", right: 2, top: 2, width: 15, height: 15, borderRadius: 999, background: "rgba(10,10,10,.85)", color: m[1], fontSize: 9, fontWeight: 900, display: "grid", placeItems: "center" }}>{m[0]}</span>}
            </button>
          ); })}
        </div>
        <div style={{ fontSize: 11, color: C.faint, textAlign: "center", marginTop: 6 }}>Each one you keep goes in as its own piece.</div>
      </div>
    );
  };

  return (
    <div style={{ fontFamily: C.font, color: C.text }}>
      <style dangerouslySetInnerHTML={{ __html: `
        .lsx-sec{margin-top:30px}
        .lsx-sec~.lsx-sec{margin-top:44px;padding-top:30px;border-top:1px solid ${C.line}}
        .lsx-filters{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:10px;margin:22px -18px 0;padding:0 18px;background:rgba(10,10,10,.94);backdrop-filter:blur(10px);border-bottom:1px solid ${C.line2}}
        .lsx-chips{flex:1;min-width:0;display:flex;gap:22px;overflow-x:auto;scrollbar-width:none}.lsx-chips::-webkit-scrollbar{display:none}
        @media(min-width:641px){.lsx-filters{top:${stickyTop}px}}
        .lsx-hold{display:none}@media (hover:none){.lsx-hold{display:block}}
        .lsx-card .lsx-tool{opacity:0;transition:opacity .12s}.lsx-card:hover .lsx-tool,.lsx-card .lsx-tool:focus-visible{opacity:1}@media (hover:none){.lsx-card .lsx-tool{opacity:1}}
      ` }} />
      {head}
      {!staff && <div style={{ marginTop: 6, fontSize: 11.5, color: C.faint }}>{tiles ? "Tap a piece to see it big and answer it." : "Tap As is, Change or Pass on anything. Tap it again to undo. We see it instantly."}</div>}
      {err && !zoomed && <div role="alert" onClick={() => setErr("")} style={{ position: "fixed", left: 16, right: 16, bottom: staff ? 190 : 84, zIndex: 260, maxWidth: 520, margin: "0 auto", background: C.surface, border: `1px solid ${C.red}`, borderRadius: 10, padding: "11px 14px", fontSize: 13, color: C.text }}>{err}</div>}
      <div className="lsx-anchor" />
      {(groups.length > 1 || relChips.length > 0) && (
        <nav className="lsx-filters" aria-label="Groups">
          <div className="lsx-chips">{[{ id: null as string | null, name: "All", n: items.length }, ...relChips.map(x => ({ id: x.id, name: x.name, n: x.pieces })), ...groups].map(g => (
            <button key={g.id ?? "all"} onClick={() => choose(g.id)} aria-pressed={active === g.id}
              style={{ flex: "none", background: "none", border: "none", borderBottom: `2px solid ${active === g.id ? C.text : "transparent"}`, padding: "10px 0 8px", cursor: "pointer", fontFamily: C.font, fontSize: 11, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: active === g.id ? C.text : C.faint, whiteSpace: "nowrap" }}>
              {g.name}<span style={{ fontFamily: C.mono, fontWeight: 600, letterSpacing: 0, marginLeft: 5, color: C.faint }}>{g.n}</span>
            </button>
          ))}</div>
          {layoutSwitch}
        </nav>
      )}
      {!(groups.length > 1 || relChips.length > 0) && layoutSwitch && <div style={{ display: "flex", marginTop: 16 }}>{layoutSwitch}</div>}
      {activeRel ? relSection(activeRel) : active === null ? relChips.map(relSection) : null}
      {!activeRel && groups.filter(g => active === null || g.id === active).map(g => (
        <section key={g.id} className="lsx-sec">
          <h2 style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "0.02em", margin: 0, color: C.text }}>{g.name}</h2>
          {g.hint && <div style={{ fontSize: 11.5, color: C.faint, marginTop: 4 }}>{g.hint}</div>}
          {staff?.arrange
            ? <div style={grid}>{staff.arrange(g.list, card)}</div>
            : <div style={grid}>{g.list.map(it => card(it))}</div>}
        </section>
      ))}
      {imageOf && (() => {
        const x = relChips.find(c => c.r.id === imageOf);
        if (!x) return null;
        // what's decided: picked cards and other lines; options still open stay out
        const pieces: ReleaseImagePiece[] = x.entries.flatMap(e => "it" in e ? [{ id: e.it.id, name: e.it.name || "", pictures: (e.it.images || []).map(m => m.driveId), sizes: e.sizes || null }]
          : "line" in e ? [{ id: e.line.id, name: e.line.name, pictures: e.line.thumb ? [e.line.thumb] : [], sizes: e.line.sizes || null }] : []);
        return <ReleaseImage title={x.r.title} pieces={pieces} palette={C} onClose={() => setImageOf(null)} />;
      })()}
      {zoomed && (
        <ImageLightbox key={zoomed.id} preview driveFileId={zoomed.images[0].driveId} more={zoomed.images.slice(1).map(m => m.driveId)}
          title={zoomed.name || undefined} onClose={closeZoom}
          footer={
            // the card's answer, right under the picture (Jon, Nov 28)
            <div style={{ fontFamily: C.font, color: C.text, background: "rgba(19,19,19,.92)", border: `1px solid ${C.line}`, borderRadius: 12, padding: "10px 12px 12px" }}>
              {/* the page's toast sits under the viewer: a failed save shows here */}
              {err && <div role="alert" onClick={() => setErr("")} style={{ marginBottom: 8, border: `1px solid ${C.red}`, borderRadius: 8, padding: "8px 10px", fontSize: 12.5, color: C.text, background: C.surface }}>{err}</div>}
              {optsNav(zoomed)}
              {noteFor?.id === zoomed.id ? noteBox(zoomed, noteFor) : noteText(zoomed)}
              <div style={{ marginTop: 10, ...(readOnly ? { pointerEvents: "none", opacity: 0.6 } : {}) }}>{zoomed.ordered ? orderedMark(zoomed) : <>{verdicts(zoomed)}{relPicker(zoomed)}</>}</div>
              <div className="lsx-hold" style={{ marginTop: 8, fontSize: 10.5, color: C.faint, textAlign: "center" }}>Hold the picture to save it to your phone</div>
            </div>
          } />
      )}
    </div>
  );
}
