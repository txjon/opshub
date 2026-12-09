"use client";
// A CARD'S FOLDER (the Studio rebuild, step 1, Nov 29 2026; mockup artifact
// 5HaiWWMxkTszDg2SJnEA3r). Two rows and drag between them, no toggles:
//   Working files — the design's PSDs, mockups, references, designer rounds.
//                   HPD and the designer only.
//   On the board  — exactly the cards the client sees from this design.
// Drag working files down onto "+ Add to the board" = new cards (drafts until
// the publish); onto a card = swap its mockup (the client sees it after the
// publish). Files from the desktop: onto the working files, or onto a card
// (a picture swaps it, anything else files itself). On a phone: tap files to
// pick them, then tap + or a card. Server: api/studio/line-sheets/[id]/folder
// (the design) and ../items (cards, the one card path). Send to designer
// opens the designer request (components/studio/WorkOrderBuilder) on this
// design, its working files as the references; the board's current mockups
// join the working files first, so the designer sees what the client saw.
// Mockup opens components/studio/MockupStudio on the design's pictures; what
// it saves lands in working files like any upload (Dec 2026).
import { useEffect, useRef, useState } from "react";
// @ts-ignore — plain-JS lib, no declarations
import { uploadToDrive } from "@/lib/drive-upload-client";
import { LS as C } from "@/components/LineSheetView";
import { useConfirm } from "@/components/useConfirm";
import { noteIsStale, artLocked } from "@/lib/line-sheets";
import WorkOrderBuilder from "@/components/studio/WorkOrderBuilder";
import WorkOrderPanel from "@/components/studio/WorkOrderPanel";
import { MockupStudio, MOCKUP_OUTPUT, type MockupSource } from "@/components/studio/MockupStudio";
import { H, fmtDue, ago } from "@/lib/studio-theme";
import { woState, woWho, woTypeLabel, isOpenWo } from "@/lib/design-work-orders";

type WFile = { id: string; name: string; mime: string | null; driveId: string; picture: string | null; who: "hpd" | "designer" | "client"; at: string };
type Folder = { design: { id: string; title: string | null } | null; files: WFile[]; cardIds: string[]; thread?: { id: string; who: string; name: string | null; text: string; at: string }[] };
// 800 = the board's own size, so a card's picture comes from the browser's cache
const thumb = (id: string, size = 800) => `/api/files/thumbnail?id=${encodeURIComponent(id)}&thumb=1&size=${size}`;
// A thumbnail that loads at once (no lazy load inside the sliding panel) and
// tries once more if Drive was slow; after that it says so, never a blank tile.
function Thumb({ id, fit, size, fallback }: { id: string; fit: "cover" | "contain"; size?: number; fallback?: React.ReactNode }) {
  const [tries, setTries] = useState(0);
  useEffect(() => { setTries(0); }, [id]);   // a swapped picture gets fresh tries
  if (tries > 1 && fallback) return <>{fallback}</>;
  if (tries > 1) return <span style={{ display: "grid", placeItems: "center", width: "100%", height: "100%", fontSize: 10.5, color: "#888", fontFamily: C.font }}>No preview</span>;
  return <img key={tries} src={thumb(id, size) + (tries ? "&retry=1" : "")} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setTries(t => t + 1)}
    style={{ width: "100%", height: "100%", objectFit: fit, display: "block" }} />;
}
const WHO: Record<WFile["who"], string> = { hpd: "HPD", designer: "Designer", client: "Client" };
// a card shows a flat picture: a PSD's preview is named as the PNG it is
// A card's name from its file, in the folder (Dec 2 2026). Files named by a
// machine make bad card names: an id inside the name (a mockup made from an
// id-named file reads "<id> mockup front White") becomes the folder's name;
// a name that is nothing but a camera or screenshot name is the folder's
// name outright. Anything else keeps its file name (the server's rule).
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const cardNameFor = (file: string, folder: string): string | null => {
  const base = file.replace(/\.[a-z0-9]{2,5}$/i, "").trim();
  if (!base || /^[0-9a-f-]{12,}$/i.test(base) || /^(img|dsc|dscn|pxl|image|photo|screenshot|screen shot)[\s_-]*[\d\s_.:-]*(at[\s\d.:apm-]*)?$/i.test(base)) return folder;
  if (UUID.test(base)) { UUID.lastIndex = 0; return base.replace(UUID, folder).replace(/\s+/g, " ").trim(); }
  return null;
};
const flatName = (name: string) => name.replace(/\.(psd|psb|tiff?|ai|eps|pdf)$/i, ".png");
const ext = (name: string) => (name.split(".").pop() || "file").toUpperCase().slice(0, 4);

export function DesignFolder({ sheetId, cardId: openedFrom, items, clientName, archived, numberOf, onClose, onChanged }: {
  sheetId: string;
  cardId: string;                       // the card it was opened from
  items: any[];                         // the sheet's cards (the page's, kept fresh by onChanged)
  clientName: string;
  archived: boolean;
  numberOf: (it: any) => string | null;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
}) {
  // the folder's address: the card it was opened from, until that card
  // leaves the board (then another card in the folder)
  const [cardId, setCardId] = useState(openedFrom);
  // read through a ref by load/post: an action that moves the address must
  // not have its trailing reload ask for the card it just removed
  const cardRef = useRef(openedFrom);
  const moveTo = (id: string) => { cardRef.current = id; setCardId(id); };
  const [folder, setFolder] = useState<Folder | null>(null);
  const [picked, setPicked] = useState<string[]>([]);          // working file ids, tap order
  const [busy, setBusy] = useState("");                         // what's happening, in words
  const [err, setErr] = useState("");
  const [over, setOver] = useState<string | null>(null);        // the drop target under a drag
  const [bringing, setBringing] = useState(false);              // the "bring in a card" picker
  const [naming, setNaming] = useState<{ id: string; v: string } | null>(null);   // a card being renamed
  const [title, setTitle] = useState("");
  const [request, setRequest] = useState<{ design: string; picks: string[] } | null>(null);  // the designer request: its design and the Drive ids going
  const [notice, setNotice] = useState("");
  const [mocking, setMocking] = useState(false);                // the quick mockup tool (components/studio/MockupStudio)
  // the design's designer orders (Jon, Nov 29: a folder with an order out
  // shows it, and opens it to edit the brief, reply, accept or pull)
  const [orders, setOrders] = useState<any[]>([]);
  const [openWo, setOpenWo] = useState<string | null>(null);
  const [showPulled, setShowPulled] = useState(false);
  const [showThread, setShowThread] = useState(false);      // the old Studio conversation, folded
  const woDirty = useRef(false);
  // an upload owns the screen, centred, like dropping on the board does
  const [upload, setUpload] = useState<{ at: number; of: number; name: string } | null>(null);
  const [confirm, confirmEl] = useConfirm();
  const [gone, setGone] = useState<string[]>([]);   // working files deleted on screen, the server catching up
  const fileIn = useRef<HTMLInputElement | null>(null);
  const fileTarget = useRef<string | null>(null);               // null = working files, else a card to swap
  const api = `/api/studio/line-sheets/${sheetId}`;

  const load = async () => {
    const j = await fetch(`${api}/folder?card=${encodeURIComponent(cardRef.current)}`).then(r => r.json()).catch(() => ({ error: "Couldn't open the folder" }));
    if (j.error) { setErr(j.error); return; }
    setFolder(j); setTitle(j.design?.title || "");
    setPicked(p => p.filter(id => (j.files as WFile[]).some(f => f.id === id)));
    if (j.design?.id) {
      const w = await fetch(`/api/studio/work-orders?briefId=${encodeURIComponent(j.design.id)}`).then(r => r.json()).catch(() => ({}));
      if (Array.isArray(w.workOrders)) setOrders(w.workOrders);
    } else setOrders([]);
  };
  const closeWo = async () => {
    if (woDirty.current && !await confirm({ title: "Leave without saving?", message: "Your edits to this order aren't saved yet.", confirmLabel: "Leave", confirmColor: C.red })) return;
    woDirty.current = false; setOpenWo(null); await load();
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [cardId]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy && !bringing && !request && !openWo && !mocking) onClose(); };
    window.addEventListener("keydown", esc);
    const prev = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", esc); document.body.style.overflow = prev; };
  }, [busy, bringing, request, openWo, mocking, onClose]);

  const anchor = items.find(i => i.id === cardId);
  const cards = (folder?.cardIds || [cardId]).map(id => items.find(i => i.id === id)).filter((i: any) => i && !i.dropped) as any[];
  const files = (folder?.files || []).filter(f => !gone.includes(f.id));
  const name = folder?.design?.title || anchor?.name || "Untitled";
  const post = async (body: any) => {
    const r = await fetch(`${api}/folder`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ card: cardRef.current, ...body }) }).then(x => x.json()).catch(() => ({ error: "That didn't save. Check your connection and try again." }));
    if (r.error) throw new Error(r.error);
    return r;
  };
  const patchItem = async (body: any) => {
    const r = await fetch(`${api}/items`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(x => x.json()).catch(() => ({ error: "That didn't save" }));
    if (r.error) throw new Error(r.error);
    return r;
  };
  // one action at a time, its words on screen, errors shown, everything fresh after
  // Actions run one after another. Uploads queue (Jon, Nov 29: a second drop
  // while the first is uploading must not be lost); anything else is
  // refused while something runs, so a double click can't do it twice.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const tally = useRef({ done: 0, total: 0 });         // files across every queued upload
  function run(words: string, fn: () => Promise<void>, files = 0) {
    if (!files && pending.current > 0) return;
    if (pending.current === 0) setErr("");   // a fresh start clears the last error
    pending.current++;
    if (files) { tally.current.total += files; setUpload(u => ({ at: tally.current.done, of: tally.current.total, name: u?.name || "" })); }
    chain.current = chain.current.then(async () => {
      setBusy(words);
      try { await fn(); } catch (e: any) { setErr(e?.message || "Something went wrong"); }
      finally {
        pending.current--;
        await load(); await onChanged();
        if (pending.current === 0) { setBusy(""); setUpload(null); tally.current = { done: 0, total: 0 }; }
      }
    }).catch(() => {});   // the chain itself never stays broken
  }

  // one file → Drive → this folder's working files; returns what it can show
  // on the board (the server's rule: a PSD's flat preview, a flat picture, or null)
  async function fileOne(f: File): Promise<{ driveId: string; name: string; picture: string | null }> {
    const up: any = await uploadToDrive({ blob: f, fileName: f.name, mimeType: f.type || "application/octet-stream", itemId: null, clientName: clientName || "Studio", projectTitle: "Studio", itemName: name, onProgress: undefined });
    const r = await post({ addFile: { driveId: up.fileId, name: f.name, mime: f.type || null, size: f.size } });
    return { driveId: up.fileId, name: f.name, picture: r.picture || null };
  }
  // desktop files → working files, one by one, the tally on screen
  async function uploadFiles(list: File[]): Promise<{ driveId: string; name: string; picture: string | null }[]> {
    const out: { driveId: string; name: string; picture: string | null }[] = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      setBusy("Uploading…");
      setUpload({ at: tally.current.done, of: tally.current.total, name: f.name });
      // a failure stops this batch: count the rest as done, so the screen's tally stays true
      try { out.push(await fileOne(f)); }
      catch (e) { tally.current.done += list.length - i; throw e; }
      tally.current.done++;
      setUpload({ at: tally.current.done, of: tally.current.total, name: f.name });
      await load();   // it shows in working files the moment it lands
    }
    return out;
  }
  const addWorking = (list: File[]) => run("Uploading…", async () => { await uploadFiles(list); }, list.length);

  // working files → new board cards (drafts until the publish)
  const toBoard = (ids: string[]) => run("Adding to the board…", async () => {
    const chosen = ids.map(id => files.find(f => f.id === id)).filter(Boolean) as WFile[];
    const showable = chosen.filter(f => f.picture);
    if (!showable.length) throw new Error(chosen.length ? "Those files have no picture to show. Drag a PNG or JPG." : "Pick a working file first");
    // the cards belong to this design: a lone card's folder becomes one now
    const design = folder?.design?.id || (await post({ title: name })).design;
    // opened from a card: the new cards are its blank options (Jon, Dec 7: more
    // mockups of a design = blanks for the client to pick), beside it and in
    // its releases still being planned, live there like the mockup maker's
    // "New blank option". Opened from no card: plain drafts, shown after publish.
    const opt = anchor && !anchor.dropped ? anchor : null;
    const r = await fetch(`${api}/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...(opt ? { optionOf: opt.id } : { briefId: design }), images: showable.map(f => ({ driveId: f.picture, name: f.picture !== f.driveId ? flatName(f.name) : f.name, ...(cardNameFor(f.name, name) ? { cardName: cardNameFor(f.name, name) } : {}) })) }) }).then(x => x.json()).catch(() => ({ error: "Couldn't add to the board" }));
    if (r.error) throw new Error(r.error);
    setPicked([]);
    if (opt && (r.releases || []).length) setNotice(`${showable.length === 1 ? "It's a blank option" : `${showable.length} blank options`} beside ${numberOf(opt) ? `#${numberOf(opt)}` : opt.name || "the card"}${r.live ? ", live" : ""} in ${r.releases.join(" and ")}.`);
    if (showable.length < chosen.length) setErr(`${chosen.length - showable.length} had no picture to show and stayed in working files`);
  });
  // a working file → a card's mockup (the client sees it after the publish)
  const swap = (card: any, fileId: string) => run("Swapping…", async () => {
    const f = files.find(x => x.id === fileId);
    if (!f?.picture) throw new Error("That file has no picture to show. Drag a PNG or JPG.");
    if (!(card.images || []).length) throw new Error("That card has no picture to swap");
    const locked = artLocked(card); if (locked) throw new Error(locked);
    await patchItem({ id: card.id, replaceImage: { at: 0, driveId: f.picture, name: f.picture !== f.driveId ? flatName(f.name) : f.name } });
    setPicked([]);
  });
  // desktop files dropped on a card: the first picture swaps it, the rest file themselves
  const dropOnCard = (card: any, list: File[]) => run("Uploading…", async () => {
    const up = await uploadFiles(list);
    const pic = up.find(u => u.picture);
    const locked = artLocked(card);
    if (pic && locked) setErr(`Filed in working files. ${locked}`);
    else if (pic && (card.images || []).length) { if (pending.current === 1) setUpload(null); setBusy("Swapping…"); await patchItem({ id: card.id, replaceImage: { at: 0, driveId: pic.picture, name: pic.picture !== pic.driveId ? flatName(pic.name) : pic.name } }); }
    // nothing showable (a PSD whose preview couldn't be made, an AI file): say so
    else if (!pic) setErr(`Filed in working files. ${up.length === 1 ? "It has" : "They have"} no picture to show yet, so the card kept its mockup.`);
  }, list.length);
  // A card's pictures belong in working files: before a card leaves the
  // board, any picture of its that isn't a working file becomes one (so
  // taking a card off never loses art, Jon Dec 1).
  const keepPictures = async (card: any) => {
    const have = new Set(files.flatMap(f => [f.driveId, f.picture].filter(Boolean) as string[]));
    for (const im of (card.images || []) as any[]) {
      if (!im?.driveId || have.has(im.driveId)) continue;
      const nm = im.name || `${card.name || "card"}.png`;
      const mime = /\.jpe?g$/i.test(nm) ? "image/jpeg" : /\.webp$/i.test(nm) ? "image/webp" : /\.gif$/i.test(nm) ? "image/gif" : "image/png";
      await post({ addFile: { driveId: im.driveId, name: nm, mime } });
      have.add(im.driveId);
    }
  };
  // Off the board, back to working files: the × and a drag up to the rail.
  // Never published = it goes (or drops, when it's the folder's last card
  // holding files); published = it leaves the client's Planner (kept in
  // history). Its pictures stay in working files either way.
  const takeOff = async (card: any, opts: { asked?: boolean } = {}) => {
    const published = card.added_in != null;
    if (!opts.asked && !await confirm({ title: `Take ${card.name || "this card"} off the board?`, message: published ? "It leaves the client's Planner now (kept in history), and any release it's in. Its picture stays in Working files. To change its picture instead, drop the new file onto the card." : "Its picture stays in Working files, so you can put it back on the board any time.", confirmLabel: "Take it off", confirmColor: C.red })) return;
    run("Taking it off…", async () => {
      await keepPictures(card);
      let gone = false;
      if (published) await patchItem({ id: card.id, drop: true });
      else {
        const r = await fetch(`${api}/items`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: card.id }) }).then(x => x.json());
        if (r.error) throw new Error(r.error);
        gone = !r.dropped;
      }
      // the folder was opened from this card: it moves to another of its cards
      if (card.id === cardId) {
        const next = cards.find(c => c.id !== card.id);
        if (next) moveTo(next.id);
        else if (gone) onClose();
      }
    });
  };
  // a card dragged up onto working files: published ones still ask first
  const toWork = (id: string) => {
    const card = cards.find(c => c.id === id);
    if (!card) return;
    if (card.added_in != null) takeOff(card);
    else takeOff(card, { asked: true });
  };
  // DELETE IS INSTANT (Jon, Dec 3: lag + a second × did nothing). The tile
  // leaves on confirm; deletes queue behind each other on their own chain
  // (never refused, never blocking the folder) and the folder reloads once
  // the last one lands. The board doesn't reload: a working file's delete
  // never changes it. A delete that fails puts its tile back, with the error.
  const delChain = useRef<Promise<void>>(Promise.resolve());
  const delPending = useRef(0);
  const removeFile = async (f: WFile) => {
    if (!await confirm({ title: `Delete ${f.name}?`, message: `It goes to Drive's trash (recoverable for 30 days). ${clientName}'s board doesn't change: a card showing this picture keeps it.`, confirmLabel: "Delete", confirmColor: C.red })) return;
    setGone(g => [...g, f.id]);
    setPicked(p => p.filter(id => id !== f.id));
    delPending.current++;
    delChain.current = delChain.current.then(async () => {
      try { await post({ removeFile: f.id }); }
      catch (e: any) { setGone(g => g.filter(id => id !== f.id)); setErr(`${f.name}: ${e?.message || "didn't delete"}`); }
      finally {
        if (--delPending.current === 0) { await load(); setGone([]); }
      }
    }).catch(() => {});
  };
  const saveTitle = () => { const t = title.trim(); if (t && t !== name) run("Saving…", async () => { await post({ title: t }); }); else setTitle(folder?.design?.title || ""); };
  // The designer request (Jon, Nov 29): the working files you picked go,
  // each one an image to pin and draw on. Nothing picked = the board's
  // current mockups (added to the working files first, so they're the
  // design's own files).
  const startRequest = () => run("Getting the request ready…", async () => {
    const design = folder?.design?.id || (await post({ title: name })).design;
    let picks = picked.map(id => files.find(f => f.id === id)?.driveId).filter(Boolean) as string[];
    if (!picks.length) {
      const have = new Map(files.flatMap(f => [[f.driveId, f.driveId], ...(f.picture ? [[f.picture, f.driveId]] : [])] as [string, string][]));
      for (const c of cards) {
        const face = c.images?.[0]; if (!face?.driveId) continue;
        if (!have.has(face.driveId)) { await post({ addFile: { driveId: face.driveId, name: flatName(face.name || `${c.name || "mockup"}.png`), mime: "image/png" } }); have.set(face.driveId, face.driveId); }
        picks.push(have.get(face.driveId)!);
      }
    }
    picks = Array.from(new Set(picks));
    if (!picks.length) throw new Error("Add a working file first, then tap it to send it");
    await load();   // the builder opens on the fresh list, the added mockups in it
    setPicked([]);
    setRequest({ design, picks });
  });
  // what can go on a mockup: the board's pictures of this design, then the
  // working files that have one (a PSD's flat preview counts); the tool's own
  // saves ("<design> mockup front White.png") aren't art
  const mockupSources: MockupSource[] = (() => {
    const seen = new Set<string>(), out: MockupSource[] = [];
    const add = (driveId: string | null | undefined, n: string, pdf = false) => { if (driveId && !seen.has(driveId) && !MOCKUP_OUTPUT.test(n)) { seen.add(driveId); out.push({ driveId, name: n, pdf }); } };
    for (const c of cards) for (const im of c.images || []) add(im.driveId, im.name || `${c.name || "card"}.png`);
    for (const f of files) {
      if (f.picture) add(f.picture, f.picture !== f.driveId ? flatName(f.name) : f.name);
      else if (f.mime === "application/pdf" || /\.pdf$/i.test(f.name)) add(f.driveId, f.name, true);   // vector art, drawn full size
    }
    return out;
  })();
  // a saved mockup lands in working files; the tool stays open for the next colorway
  // toCard: it becomes the picture of the card the folder was opened from (a swap: same card, same releases)
  const mockupCard = anchor && !anchor.dropped && (anchor.images || []).length && !artLocked(anchor) && !archived ? anchor : null;
  // the card it's an option of: any card on the board (an As is card too: a new blank is a new card, its art untouched)
  const optionCard = anchor && !anchor.dropped && !archived ? anchor : null;
  const cardLabel = (c: any) => numberOf(c) ? `#${numberOf(c)}` : c.name || "the card";
  const saveMockup = async (file: File, then?: { card: true } | { option: string }): Promise<string | void> => {
    const up = await fileOne(file);
    let said: string | void = undefined;
    if (then && "card" in then && mockupCard && up.picture) {
      const r = await patchItem({ id: mockupCard.id, replaceImage: { at: 0, driveId: up.picture, name: file.name } });
      const live = (r?.item?.images || []).some((i: any) => i.live && i.driveId === up.picture);
      said = live ? `It's ${cardLabel(mockupCard)}'s picture now, live: the client sees it in the release and is asked again.` : `It's ${cardLabel(mockupCard)}'s picture now. The client sees it after you publish.`;
    }
    if (then && "option" in then && optionCard && up.picture) {
      const r = await fetch(`${api}/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ optionOf: optionCard.id, images: [{ driveId: up.picture, name: file.name, cardName: then.option }] }) }).then(x => x.json()).catch(() => ({ error: "Couldn't add the option" }));
      if (r.error) throw new Error(`Saved to working files, but ${r.error}`);
      const rel: string[] = r.releases || [];
      said = rel.length ? `${then.option} is on the board${r.live ? " and live" : ""}, beside ${cardLabel(optionCard)}, in ${rel.join(" and ")}.` : `${then.option} is on the board beside ${cardLabel(optionCard)}. The client sees it after you publish.`;
    }
    await load(); await onChanged();
    return said;
  };
  const optionStart = (() => { const n = optionCard?.name || name || ""; const k = n.lastIndexOf(" - "); return n ? (k > 0 ? n.slice(0, k) : n) + " - " : ""; })();
  const togglePick = (id: string) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);

  // drag plumbing: working files carry their ids; desktop files carry Files
  const WORK = "application/x-opshub-work";
  const CARD = "application/x-opshub-card";      // a board card, dragged back to working files
  const has = (e: React.DragEvent, t: string) => Array.from(e.dataTransfer.types).includes(t);
  const zone = (key: string, onWork: ((ids: string[]) => void) | null, onFiles: ((l: File[]) => void) | null, onCard: ((id: string) => void) | null = null) => ({
    onDragOver: (e: React.DragEvent) => { if ((onWork && has(e, WORK)) || (onFiles && has(e, "Files")) || (onCard && has(e, CARD))) { e.preventDefault(); e.stopPropagation(); setOver(key); } },
    onDragLeave: (e: React.DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(o => o === key ? null : o); },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); e.stopPropagation(); setOver(null);
      if (archived) return;
      const ids = e.dataTransfer.getData(WORK), card = e.dataTransfer.getData(CARD);
      if (card && onCard) onCard(card);
      else if (ids && onWork) onWork(ids.split(",").filter(Boolean));
      else if (e.dataTransfer.files.length && onFiles) onFiles(Array.from(e.dataTransfer.files));
    },
  });

  const others = items.filter(i => !i.dropped && !cards.some(c => c.id === i.id));
  const asks = cards.filter(c => c.client_note && !noteIsStale(c));
  const label: React.CSSProperties = { fontSize: 11.5, fontWeight: 900, letterSpacing: "0.12em", textTransform: "uppercase", color: C.text };
  const sub: React.CSSProperties = { fontSize: 12, color: C.faint };
  const status = (c: any) => {
    const waiting = c.added_in == null ? "New · shows after you publish" : (c.images || []).some((im: any) => im.replaces) ? "Swapped · shows after you publish" : null;
    if (waiting) return [waiting, true] as const;
    const v = c.client_verdict;
    return [v === "asis" ? "As is" : v === "change" ? "Revision asked" : v === "pass" ? "Passed" : v === "liked" ? "Liked" : "No answer yet", v === "change"] as const;
  };

  return (
    <div onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 300, background: "rgba(0,0,0,.65)", display: "flex", justifyContent: "flex-end" }}>
      {confirmEl}
      <div role="dialog" aria-modal="true" aria-label={`${name} folder`} {...zone("drawer", null, archived ? null : addWorking)}
        style={{ width: "min(800px, 100%)", height: "100%", overflowY: "auto", background: C.panel, borderLeft: `1px solid ${C.line}`, padding: "20px 20px calc(36px + env(safe-area-inset-bottom, 0px))", boxSizing: "border-box", fontFamily: C.font, color: C.text }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.14em", textTransform: "uppercase", color: C.faint }}>{clientName} · Folder</div>
            <input value={title || name} onChange={e => setTitle(e.target.value)} onBlur={saveTitle} onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              disabled={archived} aria-label="Folder name" maxLength={140}
              style={{ display: "block", width: "100%", marginTop: 4, background: "transparent", border: "none", borderBottom: `1px dotted ${C.faint}`, outline: "none", color: C.text, fontFamily: C.font, fontSize: "clamp(22px,4vw,30px)", fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.02em", padding: "2px 0" }} />
          </div>
          <button onClick={onClose} disabled={!!busy} aria-label="Close" style={{ width: 40, height: 40, borderRadius: 999, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontSize: 20, cursor: "pointer", flex: "none" }}>×</button>
        </div>

        {upload && (
          <div role="status" aria-live="polite" style={{ position: "fixed", inset: 0, zIndex: 330, background: "rgba(10,10,10,.92)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, padding: 20, textAlign: "center" }}>
            <div style={{ fontSize: "clamp(28px,5vw,48px)", fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.02em" }}>
              {upload.of > 1 ? <>Uploading <span style={{ color: C.amber }}>{Math.min(upload.at + 1, upload.of)}</span> / {upload.of}</> : "Uploading"}
            </div>
            <div style={{ width: "min(460px, 84vw)", height: 8, background: C.surface, borderRadius: 999, overflow: "hidden" }}>
              <div style={{ width: `${Math.round((upload.at / upload.of) * 100)}%`, minWidth: 16, height: "100%", background: C.amber, transition: "width .3s" }} />
            </div>
            <div style={{ fontFamily: C.mono, fontSize: 11.5, color: C.faint, maxWidth: "84vw", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{upload.name}</div>
            <div style={{ fontSize: 11, color: C.dim }}>Keep this tab open. Big PSDs take a moment.</div>
          </div>
        )}
        {(err || (busy && !upload)) && (
          <div role={err ? "alert" : "status"} style={{ marginTop: 14, padding: "9px 12px", borderRadius: 10, fontSize: 13, border: `1px solid ${err ? C.red : C.line}`, background: C.surface, color: C.text }}>
            {err || busy}{err && <button onClick={() => setErr("")} style={{ marginLeft: 10, background: "none", border: "none", color: C.faint, cursor: "pointer", fontFamily: C.font }}>Dismiss</button>}
          </div>
        )}

        {/* the client's asks on these cards, said on the card, worked here */}
        {asks.length > 0 && (
          <div style={{ display: "grid", gap: 8, marginTop: 16 }}>
            {asks.map(c => (
              <div key={c.id} style={{ borderLeft: `3px solid ${C.amber}`, background: C.surface, padding: "9px 12px", borderRadius: "0 10px 10px 0", fontSize: 13.5, lineHeight: 1.4 }}>
                <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: C.amber, marginBottom: 2 }}>{clientName} on {numberOf(c) ? `#${numberOf(c)} ` : ""}{c.name || "this card"}</div>
                {c.client_note}
              </div>
            ))}
          </div>
        )}

        {/* WORKING FILES */}
        <div style={{ marginTop: 22 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            <span style={label}>Working files</span><span style={sub}>HPD and the designer only. Tap to pick, drag to the board.</span>
            {!archived && <button onClick={() => setMocking(true)} disabled={!!busy} style={{ marginLeft: "auto", background: "transparent", border: `1px solid ${C.line}`, borderRadius: 999, color: C.text, fontFamily: C.font, fontSize: 11.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", padding: "7px 14px" }}>Mockup</button>}
          </div>
          <input ref={fileIn} type="file" multiple style={{ display: "none" }} onChange={e => {
            const list = Array.from(e.target.files || []); e.target.value = "";
            const target = fileTarget.current; fileTarget.current = null;
            if (!list.length) return;
            const card = target ? cards.find(c => c.id === target) : null;
            if (card) dropOnCard(card, list); else addWorking(list);
          }} />
          <div {...zone("work", null, archived ? null : addWorking, archived ? null : toWork)}
            style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(104px, 1fr))", gap: 10, padding: 12, borderRadius: 14, background: C.bg, border: `1.5px dashed ${over === "work" ? C.amber : C.line}` }}>
            {files.map(f => {
              const on = picked.includes(f.id);
              return (
                <div key={f.id} style={{ position: "relative", minWidth: 0 }}>
                  <button draggable={!archived} onDragStart={e => { const ids = on ? picked : [f.id]; if (!on) setPicked([f.id]); e.dataTransfer.setData(WORK, ids.join(",")); e.dataTransfer.effectAllowed = "copy"; }}
                    onClick={() => togglePick(f.id)} aria-pressed={on} title={f.name}
                    style={{ position: "relative", display: "block", width: "100%", aspectRatio: "1", padding: 0, borderRadius: 10, overflow: "hidden", cursor: "grab", background: "#f3f2ee", border: `2.5px solid ${on ? C.amber : "transparent"}` }}>
                    {/* no picture of its own (PDF, AI, EPS): Drive's own preview of the
                        file if it has one, else the file type. Display only: the file
                        still has no picture for the board. */}
                    <Thumb id={f.picture || f.driveId} fit={f.picture ? "cover" : "contain"}
                      fallback={f.picture ? undefined : <span style={{ display: "grid", placeItems: "center", width: "100%", height: "100%", fontFamily: C.mono, fontSize: 14, fontWeight: 700, color: "#555" }}>{ext(f.name)}</span>} />
                    {on && <span style={{ position: "absolute", top: 6, left: 6, width: 22, height: 22, borderRadius: 999, background: C.amber, color: C.bg, fontSize: 13, fontWeight: 900, display: "grid", placeItems: "center" }}>✓</span>}
                    <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, background: "rgba(10,10,10,.82)", color: "#fff", fontSize: 9.5, fontWeight: 700, padding: "3px 6px", textAlign: "left", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{WHO[f.who]} · {f.name}</span>
                  </button>
                  {/* same streamed download route WorkOrderPanel uses; works on archived folders too */}
                  <a href={`/api/files/view/${encodeURIComponent(f.name || "file")}?id=${f.driveId}&download=1`} download={f.name || undefined} draggable={false}
                    aria-label={`Download ${f.name}`} title="Download"
                    style={{ position: "absolute", top: 5, right: archived ? 5 : 31, width: 22, height: 22, borderRadius: 999, background: "rgba(10,10,10,.8)", color: "#fff", fontSize: 13, lineHeight: "22px", textAlign: "center", textDecoration: "none", fontWeight: 700 }}>↓</a>
                  {!archived && <button onClick={() => removeFile(f)} aria-label={`Delete ${f.name}`} title="Delete" style={{ position: "absolute", top: 5, right: 5, width: 22, height: 22, borderRadius: 999, border: "none", background: "rgba(10,10,10,.8)", color: "#fff", fontSize: 13, cursor: "pointer", lineHeight: 1 }}>×</button>}
                </div>
              );
            })}
            {!archived && (
              <button onClick={() => { fileTarget.current = null; fileIn.current?.click(); }} aria-label="Add working files"
                style={{ aspectRatio: "1", borderRadius: 10, border: `1.5px dashed ${C.line}`, background: "transparent", color: C.dim, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4, fontFamily: C.font }}>
                <span style={{ fontSize: 26, lineHeight: 1 }}>+</span><span style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase" }}>Add files</span>
              </button>
            )}
          </div>
          {!files.length && <div style={{ ...sub, marginTop: 8 }}>Drop PSDs, mockups and references anywhere on this panel.</div>}
        </div>

        <div style={{ textAlign: "center", fontSize: 12, color: picked.length ? C.amber : C.faint, margin: "14px 0 0", fontWeight: picked.length ? 700 : 400 }}>
          {picked.length ? `${picked.length} picked. Drag them down to the board, tap a card to swap its mockup, or Send to designer below.` : "↓ Drag down to show the client · drag a card up to take it off the board ↑"}
        </div>

        {/* ON THE BOARD */}
        <div style={{ marginTop: 14 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            <span style={label}>On {clientName}&rsquo;s board</span><span style={sub}>Exactly what the client sees, one card each.</span>
            {!archived && <button onClick={() => setBringing(true)} disabled={!!busy} style={{ marginLeft: "auto", background: "none", border: "none", borderBottom: `1px dotted ${C.dim}`, color: C.dim, fontFamily: C.font, fontSize: 12, fontWeight: 700, cursor: "pointer", padding: 0 }}>Bring in a card</button>}
          </div>
          <div {...zone("board", archived ? null : toBoard, null)}
            style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12, padding: 12, borderRadius: 14, background: C.surface, border: `1.5px solid ${over === "board" ? C.amber : C.line2}` }}>
            {cards.map(c => {
              const [w, hot] = status(c);
              const face = c.images?.[0]?.driveId;
              return (
                <div key={c.id} {...zone(`card:${c.id}`, archived ? null : ids => swap(c, ids[0]), archived ? null : l => dropOnCard(c, l))}
                  draggable={!archived && naming?.id !== c.id} onDragStart={e => { e.dataTransfer.setData(CARD, c.id); e.dataTransfer.effectAllowed = "move"; }}
                  onClick={() => { if (picked.length === 1 && !archived) swap(c, picked[0]); else if (picked.length > 1) setErr("Pick one file to swap a card's mockup"); }}
                  style={{ position: "relative", minWidth: 0, background: C.panel, borderRadius: 12, overflow: "hidden", border: `2px solid ${over === `card:${c.id}` ? C.amber : C.line2}`, cursor: picked.length === 1 ? "copy" : "default" }}>
                  <div style={{ aspectRatio: "1", background: "#fff" }}>{face && <Thumb id={face} fit="contain" />}</div>
                  {/* the card's mockup(s), as the client sees them: one link per picture */}
                  {(c.images || []).filter((im: any) => im?.driveId).slice(0, 2).map((im: any, k: number, all: any[]) => (
                    <a key={im.driveId} href={`/api/files/view/${encodeURIComponent(im.name || `${c.name || "mockup"}.png`)}?id=${im.driveId}&download=1`} download={im.name || undefined}
                      draggable={false} onClick={e => e.stopPropagation()} onDragStart={e => { e.preventDefault(); e.stopPropagation(); }}
                      aria-label={`Download ${im.name || c.name || "mockup"}`} title={all.length > 1 ? `Download ${k === 0 ? "front" : "back"}` : "Download"}
                      style={{ position: "absolute", top: 6, right: (archived ? 6 : 36) + k * 30, width: 24, height: 24, borderRadius: 999, background: "rgba(10,10,10,.82)", color: "#fff", fontSize: 13, lineHeight: "24px", textAlign: "center", textDecoration: "none", fontWeight: 700 }}>↓</a>
                  ))}
                  {!archived && <button onClick={e => { e.stopPropagation(); takeOff(c); }} aria-label={`Take ${c.name || "this card"} off the board`} title="Take off the board" style={{ position: "absolute", top: 6, right: 6, width: 24, height: 24, borderRadius: 999, border: "none", background: "rgba(10,10,10,.82)", color: "#fff", fontSize: 14, cursor: "pointer", lineHeight: 1 }}>×</button>}
                  <div style={{ padding: "8px 9px 10px" }}>
                    {numberOf(c) && <div style={{ fontFamily: C.mono, fontSize: 10.5, color: C.faint }}>#{numberOf(c)}</div>}
                    {naming?.id === c.id ? (
                      <input autoFocus value={naming?.v || ""} onClick={e => e.stopPropagation()} onChange={e => setNaming({ id: c.id, v: e.target.value })} aria-label="Card name"
                        onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { e.currentTarget.dataset.cancel = "1"; setNaming(null); } }}
                        // Escape cancels: flag it so the blur that follows doesn't save
                        onBlur={e => { if (e.currentTarget.dataset.cancel) return; const v = (naming?.v || "").trim(); setNaming(null); if (v && v !== (c.name || "")) run("Renaming…", async () => { await patchItem({ id: c.id, name: v }); }); }}
                        style={{ width: "100%", boxSizing: "border-box", fontSize: 12.5, fontWeight: 800, padding: "2px 4px", borderRadius: 6, border: `1px solid ${C.line}`, background: C.bg, color: C.text, fontFamily: C.font, outline: "none" }} />
                    ) : (
                      <div title={archived ? (c.name || undefined) : "Click to rename"} onClick={e => { if (archived) return; e.stopPropagation(); setNaming({ id: c.id, v: c.name || "" }); }}
                        style={{ fontSize: 12.5, fontWeight: 800, lineHeight: 1.2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", cursor: archived ? "default" : "text" }}>
                        <span style={{ borderBottom: archived ? "none" : "1px dotted currentColor" }}>{c.name || "Untitled"}</span>
                      </div>
                    )}
                    <div style={{ fontSize: 11, marginTop: 4, color: hot ? C.amber : C.dim, fontWeight: hot ? 700 : 400 }}>{w}</div>
                  </div>
                </div>
              );
            })}
            {!archived && (
              <button onClick={() => toBoard(picked)} disabled={!!busy}
                style={{ minHeight: 170, borderRadius: 12, border: `1.5px dashed ${picked.length ? C.amber : C.line}`, background: "transparent", color: picked.length ? C.amber : C.dim, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6, fontFamily: C.font, padding: 10, textAlign: "center" }}>
                <span style={{ fontSize: 26, lineHeight: 1 }}>+</span>
                <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase" }}>Add to the board</span>
                <span style={{ fontSize: 11 }}>Drop working files here</span>
              </button>
            )}
          </div>
        </div>

        {/* the designer orders on this design: tap one to edit its brief, reply, accept or pull it */}
        {orders.length > 0 && (() => {
          const shown = orders.filter(w => w.state !== "killed"), pulled = orders.filter(w => w.state === "killed");
          const row = (w: any) => { const st = woState(w); return (
            <button key={w.id} onClick={() => setOpenWo(w.id)}
              style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", textAlign: "left", background: C.panel, border: `2px solid ${st.unread ? C.amber : C.line2}`, borderRadius: 12, padding: "8px 14px 8px 8px", cursor: "pointer", color: C.text, fontFamily: C.font, opacity: w.state === "killed" ? 0.5 : 1 }}>
              <span style={{ width: 48, height: 48, borderRadius: 8, overflow: "hidden", background: "#fff", flexShrink: 0 }}>{w._thumb && <Thumb id={w._thumb} fit="cover" size={300} />}</span>
              <span style={{ minWidth: 0, flex: 1 }}>
                <span style={{ display: "block", fontSize: 10.5, fontWeight: 900, letterSpacing: "0.1em", textTransform: "uppercase", color: st.color }}>{st.unread ? "● " : ""}{st.label}{st.late ? " · late" : ""}</span>
                <span style={{ display: "block", fontSize: 13, fontWeight: 700, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{woWho(w)} · {woTypeLabel(w.type)}</span>
                <span style={{ display: "block", fontSize: 11.5, color: C.faint, marginTop: 1 }}>{w.last_designer_at ? `their last word ${ago(w.last_designer_at)}` : `sent ${ago(w.created_at)}`}{w.due_by ? ` · due ${fmtDue(w.due_by)}` : ""}</span>
              </span>
              <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: C.dim, flexShrink: 0 }}>Open ›</span>
            </button>
          ); };
          return (
            <div style={{ marginTop: 22 }}>
              <div style={{ ...label, marginBottom: 8 }}>Designer orders</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {shown.map(row)}
                {pulled.length > 0 && <button onClick={() => setShowPulled(v => !v)} style={{ alignSelf: "flex-start", background: "none", border: "none", color: C.faint, fontSize: 11.5, cursor: "pointer", fontFamily: C.font, padding: "2px 0" }}>{pulled.length} pulled · {showPulled ? "hide" : "show"}</button>}
                {showPulled && pulled.map(row)}
              </div>
            </div>
          );
        })()}

        {/* THE OLD CONVERSATION: the Studio thread this design carried when the
            client moved to the Planner. HPD's only; the client no longer sees it. */}
        {(folder?.thread || []).length > 0 && (
          <div style={{ marginTop: 22 }}>
            <button onClick={() => setShowThread(v => !v)} aria-expanded={showThread}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.text, fontFamily: C.font, display: "flex", alignItems: "baseline", gap: 10 }}>
              <span style={label}>Conversation from the old Studio</span>
              <span style={{ ...sub }}>{folder!.thread!.length} message{folder!.thread!.length === 1 ? "" : "s"} · {showThread ? "hide" : "show"}</span>
            </button>
            {showThread && (
              <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8, maxHeight: 420, overflowY: "auto", padding: 12, borderRadius: 12, background: C.bg, border: `1px solid ${C.line2}` }}>
                {folder!.thread!.map(m => (
                  <div key={m.id} style={{ borderLeft: `3px solid ${m.who === "client" ? C.amber : C.line}`, padding: "4px 10px" }}>
                    <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: m.who === "client" ? C.amber : C.dim }}>
                      {m.who === "client" ? clientName : m.who === "designer" ? "Designer" : "HPD"}{m.name ? ` · ${m.name}` : ""} <span style={{ color: C.faint, fontWeight: 600 }}>{ago(m.at)}</span>
                    </div>
                    <div style={{ fontSize: 13, lineHeight: 1.45, color: C.text, whiteSpace: "pre-wrap", marginTop: 2 }}>{m.text}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!archived && (() => {
          // an order already out: the folder leads with it, a new one is the second move
          const live = orders.some(w => isOpenWo(w.state));
          return (<>
          <button onClick={startRequest} disabled={!!busy}
            style={{ width: "100%", marginTop: live ? 12 : 22, padding: live ? "12px 0" : "15px 0", borderRadius: 999, border: live ? `1.5px solid ${C.line}` : "none", background: live ? "transparent" : C.amber, color: live ? C.text : C.bg, fontSize: 12.5, fontWeight: 800, letterSpacing: "0.09em", textTransform: "uppercase", cursor: "pointer", fontFamily: C.font }}>
            {picked.length ? `Send ${picked.length} to ${live ? "another " : ""}designer` : live ? "Send another order" : "Send to designer"}
          </button>
          <div style={{ ...sub, textAlign: "center", marginTop: 6 }}>{live && !picked.length ? "To add references or marks to the order that's out, open it above." : picked.length ? "The picked working files go, ready to pin and draw on." : "Tap working files to pick what goes. Nothing picked sends the board's mockups."}</div>
        </>); })()}
        {notice && <div role="status" style={{ marginTop: 10, fontSize: 12.5, color: C.text, textAlign: "center" }}>{notice}</div>}
        {request && (
          <WorkOrderBuilder target={{ kind: "brief", id: request.design, title: name, clientName }} picked={request.picks}
            images={files.map(f => ({ id: `file-${f.id}`, file_id: f.id, drive_file_id: f.driveId, file_url: thumb(f.picture || f.driveId, 900), file_name: f.name, reaction: null }))}
            notes={asks.map(c => ({ id: `ask-${c.id}`, sender_role: "client", body: `${numberOf(c) ? `#${numberOf(c)} ` : ""}${c.name || ""}: ${c.client_note}`, visibility: "client", created_at: c.client_verdict_at || new Date().toISOString() }))}
            onClose={() => setRequest(null)}
            onCreated={async r => {
              setRequest(null);
              if (r.emailSent) setNotice("Sent. The link is in the designer's inbox.");
              else { try { await navigator.clipboard.writeText(r.url); setNotice("Request made, link copied. Paste it to the designer."); } catch { setNotice(`Request made. The link: ${r.url}`); } }
              await load();
            }} />
        )}

        {openWo && folder?.design?.id && (
          <div onClick={e => { if (e.target === e.currentTarget) closeWo(); }}
            // a drop the order didn't take stops here: the folder behind it would file it into working files
            onDragOver={e => { e.preventDefault(); e.stopPropagation(); }} onDrop={e => { e.preventDefault(); e.stopPropagation(); }}
            style={{ position: "fixed", inset: 0, zIndex: 320, background: "rgba(0,0,0,.8)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "34px 14px", overflowY: "auto" }}>
            <div role="dialog" aria-label="Designer order" style={{ background: H.panel, border: `1px solid ${H.line}`, borderRadius: 20, width: "100%", maxWidth: 860, overflow: "clip", color: H.text, fontFamily: H.font }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 22px 8px", borderBottom: `1px solid ${H.line2}` }}>
                <button onClick={closeWo} style={{ background: "none", border: "none", color: H.text, fontSize: 15, fontWeight: 900, textTransform: "uppercase", cursor: "pointer", fontFamily: H.font, padding: 0 }}>‹ {name}</button>
                <button onClick={closeWo} aria-label="Close" style={{ marginLeft: "auto", background: "none", border: "none", color: H.dim, fontSize: 26, cursor: "pointer", lineHeight: 1 }}>×</button>
              </div>
              <WorkOrderPanel key={openWo} woId={openWo} inline
                target={{ kind: "brief", id: folder.design.id, title: name, clientName }}
                images={files.map(f => ({ id: `file-${f.id}`, file_id: f.id, drive_file_id: f.driveId, file_url: thumb(f.picture || f.driveId, 900), file_name: f.name }))}
                notes={asks.map(c => ({ id: `ask-${c.id}`, sender_role: "client", body: `${numberOf(c) ? `#${numberOf(c)} ` : ""}${c.name || ""}: ${c.client_note}`, visibility: "client", created_at: c.client_verdict_at || new Date().toISOString() }))}
                onClose={closeWo} onChanged={load} onDirty={d => { woDirty.current = d; }} />
            </div>
          </div>
        )}

        {mocking && <MockupStudio designName={name} clientName={clientName} sources={mockupSources} onClose={() => setMocking(false)} onSave={saveMockup} onCard={mockupCard ? cardLabel(mockupCard) : null} optionName={optionCard ? optionStart : null} />}

        {/* bring another card in as a variant of this design (tap again to send it back out) */}
        {bringing && (
          <div onClick={e => { if (e.target === e.currentTarget) setBringing(false); }} style={{ position: "fixed", inset: 0, zIndex: 310, background: "rgba(0,0,0,.7)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
            <div role="dialog" aria-label="Bring in a card" style={{ width: "min(760px, 100%)", maxHeight: "86vh", overflowY: "auto", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: 18, boxSizing: "border-box" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
                <span style={{ ...label, fontSize: 14 }}>Bring in a card</span>
                <button onClick={() => setBringing(false)} aria-label="Close" style={{ marginLeft: "auto", width: 34, height: 34, borderRadius: 999, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontSize: 18, cursor: "pointer" }}>×</button>
              </div>
              <div style={{ ...sub, marginBottom: 14 }}>Tap a card to make it a variant of {name}. It shares this folder&rsquo;s working files. Tap a card in this folder to send it back out.</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: 10 }}>
                {[...cards.filter(c => c.id !== cardId), ...others].map(c => {
                  const inside = cards.some(x => x.id === c.id);
                  return (
                    <button key={c.id} disabled={!!busy} onClick={() => run(inside ? "Sending it out…" : "Bringing it in…", async () => {
                      if (inside) {
                        const r = await fetch(`${api}/folder`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ card: c.id, leave: true }) }).then(x => x.json());
                        if (r.error) throw new Error(r.error);
                      } else await post({ join: c.id });
                    })}
                      style={{ padding: 0, borderRadius: 10, overflow: "hidden", background: C.surface, border: `2px solid ${inside ? C.amber : C.line2}`, cursor: "pointer", textAlign: "left", color: C.text, fontFamily: C.font, minWidth: 0 }}>
                      <div style={{ aspectRatio: "1", background: "#fff" }}>{c.images?.[0]?.driveId && <Thumb id={c.images[0].driveId} fit="contain" />}</div>
                      <div style={{ padding: "6px 8px 8px" }}>
                        <div style={{ fontSize: 11.5, fontWeight: 800, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{numberOf(c) ? `#${numberOf(c)} ` : ""}{c.name || "Untitled"}</div>
                        <div style={{ fontSize: 10.5, color: inside ? C.amber : C.faint, fontWeight: inside ? 700 : 400, marginTop: 2 }}>{inside ? "✓ In this folder" : c.brief_id ? "In another folder" : "On its own"}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
