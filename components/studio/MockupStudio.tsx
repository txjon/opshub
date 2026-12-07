"use client";
// QUICK MOCKUPS from a card's folder (Dec 2026). Concept art on a blank tee
// to share with the client instead of flat art: it opens on the front, you
// pick which file, set the shirt color, optionally make the art one ink, and
// save it into the folder's working files (from there, the folder's own
// "Add to the board" shows it to the client). Front + Back = the merch-store
// pair, one side in front of the other. Rendering is lib/mockup/engine;
// garments are lib/mockup/templates.
import { useEffect, useMemo, useRef, useState } from "react";
import { LS as C } from "@/components/LineSheetView";
import { useIsMobile } from "@/lib/useIsMobile";
import { GARMENTS, type MockupSide, type Placement } from "@/lib/mockup/templates";
import { loadView, loadImage, prepareArt, renderView, composeSingle, composeStagger, staggerSpots, artBox, artHeight, type LoadedView, type ArtLayer } from "@/lib/mockup/engine";

// pdf: vector art (Illustrator exports): drawn by pdf.js at full size on a
// see-through page, instead of Drive's small preview flattened on white
export type MockupSource = { driveId: string; name: string; pdf?: boolean };
// what outName() writes, so the folder can keep saved mockups out of the art picker
export const MOCKUP_OUTPUT = / mockup (front|back|front and back) [^/]*\.png$/i;

const SHIRTS: [string, string][] = [
  ["White", "#f7f7f5"], ["Black", "#1d1d1f"], ["Heather grey", "#b8b8b4"], ["Natural", "#eee5d0"],
  ["Sand", "#c9b99a"], ["Navy", "#1f2a44"], ["Forest", "#2f4a3a"], ["Maroon", "#5a2130"],
];
const INKS: [string, string][] = [
  ["White", "#ffffff"], ["Black", "#111111"], ["Red", "#c8102e"], ["Royal", "#1d4f91"],
  ["Navy", "#1f2a44"], ["Gold", "#c99a2e"], ["Kelly", "#00843d"], ["Cream", "#efe6d2"],
];
const WARP = 12;   // px of fabric bend at 2048; the lab's default
const HEX = /^#[0-9a-f]{6}$/i;
const asHex = (v: string) => { const t = v.trim(); const h = (t.startsWith("#") ? t : `#${t}`).toLowerCase(); return HEX.test(h) ? h : null; };
// a viewer's own saved shirt colors (a convenience: gone in private mode, never needed)
const SWATCH_KEY = "opshub.mockup.shirts";
const readSwatches = (): string[] => { try { return JSON.parse(localStorage.getItem(SWATCH_KEY) || "[]"); } catch { return []; } };
const writeSwatches = (v: string[]) => { try { localStorage.setItem(SWATCH_KEY, JSON.stringify(v)); } catch {} };

// Controls live out here, not inside the studio: a component made during
// render remounts on every change, which drops the native color picker
// mid-drag.
const textBtn: React.CSSProperties = { background: "transparent", border: `1px solid ${C.line}`, color: C.text, borderRadius: 8, padding: "7px 10px", fontFamily: C.font, fontSize: 12, fontWeight: 700, cursor: "pointer" };
function Seg<V extends string>({ value, options, onPick }: { value: V; options: [V, string][]; onPick: (v: V) => void }) {
  return (
    <div style={{ display: "inline-flex", background: C.surface, borderRadius: 10, padding: 3, gap: 2, flexWrap: "wrap" }}>
      {options.map(([v, t]) => (
        <button key={v} onClick={() => onPick(v)} aria-pressed={value === v}
          style={{ border: "none", borderRadius: 8, padding: "7px 12px", fontFamily: C.font, fontSize: 13, fontWeight: 700, cursor: "pointer", background: value === v ? C.text : "transparent", color: value === v ? C.bg : C.dim }}>{t}</button>
      ))}
    </div>
  );
}
function Swatch({ hex, name, on, onPick, onDrop }: { hex: string; name: string; on: boolean; onPick: () => void; onDrop?: () => void }) {
  return (
    <span style={{ position: "relative", display: "inline-block" }}>
      <button onClick={onPick} title={name} aria-label={name} aria-pressed={on}
        style={{ width: 30, height: 30, borderRadius: 999, background: hex, border: `1px solid ${C.line}`, cursor: "pointer", outline: on ? `2px solid ${C.amber}` : "none", outlineOffset: 2, padding: 0 }} />
      {onDrop && <button onClick={onDrop} aria-label={`Remove ${name}`} title="Remove" style={{ position: "absolute", top: -6, right: -6, width: 16, height: 16, borderRadius: 999, border: "none", background: C.surface, color: C.dim, fontSize: 10, lineHeight: "16px", padding: 0, cursor: "pointer" }}>×</button>}
    </span>
  );
}
function ColorRow({ value, onChange }: { value: string; onChange: (h: string) => void }) {
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <input type="color" value={value} onChange={e => onChange(e.target.value)} aria-label="Pick a color"
        style={{ width: 40, height: 34, padding: 2, borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, cursor: "pointer" }} />
      {/* typed hex: applies on Enter or leaving the field; resets to the live color when it changes elsewhere */}
      <input key={value} defaultValue={value} spellCheck={false} aria-label="Hex color"
        onBlur={e => { const h = asHex(e.target.value); if (h) onChange(h); else e.target.value = value; }}
        onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        style={{ width: 96, padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.surface, color: C.text, fontFamily: C.mono, fontSize: 13 }} />
    </div>
  );
}

function Slider({ label, value, min, max, shown, track, onChange, onReset }: { label: string; value: number; min: number; max: number; shown: string; track?: string; onChange: (v: number) => void; onReset?: () => void }) {
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 12, color: C.faint }}>{label}</span>
        <span style={{ fontFamily: C.mono, fontSize: 12, color: C.dim, fontVariantNumeric: "tabular-nums" }}>{shown}</span>
        {onReset && <button onClick={onReset} style={{ marginLeft: "auto", background: "none", border: "none", color: C.dim, fontFamily: C.font, fontSize: 11.5, fontWeight: 700, cursor: "pointer", padding: 0 }}>Reset</button>}
      </div>
      {/* a guide strip, not a restyled slider: native range thumbs vanish when the track is styled */}
      {track && <div style={{ height: 4, borderRadius: 999, background: track, margin: "0 2px 2px" }} />}
      <input type="range" min={min} max={max} value={value} onChange={e => onChange(+e.target.value)} aria-label={label}
        style={{ width: "100%", accentColor: C.amber, margin: 0 }} />
    </div>
  );
}

type Picked = {
  driveId: string; name: string;
  img: HTMLImageElement; solidBackground: boolean; background: string | null; knockOut: boolean;
  layer: ArtLayer;
};
type Mode = MockupSide | "pair";

// A PDF's first page as a PNG: the art's longest edge at 3000px, on a
// transparent page so only the ink lands on the shirt (an artboard filled
// white stays white; "Remove the background" handles that like any flat file).
async function pdfToPng(file: Blob): Promise<Blob> {
  // legacy build: the modern one uses JS Safari doesn't ship yet (PdfCanvasPreview)
  const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/legacy/build/pdf.worker.min.mjs`;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 3000 / Math.max(base.width, base.height) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
    await page.render({ canvasContext: canvas.getContext("2d")!, viewport, background: "rgba(0,0,0,0)" }).promise;
    return await new Promise<Blob>((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error("Couldn't draw the PDF")), "image/png"));
  } finally { doc.destroy(); }
}

export function MockupStudio({ designName, clientName, sources, onClose, onSave, onCard, optionName }: {
  designName: string;
  clientName: string;
  sources: MockupSource[];                 // what can go on the shirt: the card's pictures + the folder's
  onClose: () => void;
  // into the folder's working files; and then: the card's picture now, or a
  // new card beside it (another blank: one blank = one card, Dec 7 2026).
  // Returns what happened, said plainly.
  onSave: (file: File, then?: { card: true } | { option: string }) => Promise<string | void>;
  // the card the folder was opened from, when its picture can be swapped:
  // new art for a card is the normal loop (a Change ask), so it's one button,
  // not a drop on the right spot (Jon, Dec 7 2026: a mis-drop split a card
  // out of its release). The card keeps its number, answer and releases.
  onCard?: string | null;
  // another blank option of that card: the name the new card starts with
  // (its design name and " - ", the blank goes after)
  optionName?: string | null;
}) {
  const isMobile = useIsMobile();
  const garment = GARMENTS[0];
  const [views, setViews] = useState<Record<MockupSide, LoadedView> | null>(null);
  const [mode, setMode] = useState<Mode>("front");
  const [side, setSide] = useState<MockupSide>("front");       // which side the art controls work on
  const [lead, setLead] = useState<MockupSide>("back");
  const [shirt, setShirt] = useState("#f7f7f5");
  const [saved, setSaved] = useState<string[]>([]);
  const [art, setArt] = useState<Record<MockupSide, Picked | null>>({ front: null, back: null });
  const [loading, setLoading] = useState("Loading the tee…");
  const [status, setStatus] = useState<{ text: string; bad?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const outRef = useRef<HTMLCanvasElement | null>(null);
  const images = useRef(new Map<string, Promise<HTMLImageElement>>());   // driveId → the original file

  useEffect(() => { setSaved(readSwatches()); }, []);
  useEffect(() => {
    let live = true;
    Promise.all([loadView(garment.views.front), loadView(garment.views.back)])
      .then(([front, back]) => { if (live) { setViews({ front, back }); setLoading(""); } })
      .catch(() => { if (live) setLoading("Couldn't load the tee. Close and try again."); });
    return () => { live = false; };
  }, [garment]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !saving) { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [onClose, saving]);

  // the ORIGINAL file (no thumb=1: a resized thumbnail comes back flattened on white)
  const original = (driveId: string, pdf = false) => {
    let p = images.current.get(driveId);
    if (!p) {
      p = fetch(`/api/files/thumbnail?id=${encodeURIComponent(driveId)}`)
        .then(r => { if (!r.ok) throw new Error(); return r.blob(); })
        .then(b => pdf ? pdfToPng(b) : b)
        .then(b => loadImage(URL.createObjectURL(b)));
      images.current.set(driveId, p);
      p.catch(() => images.current.delete(driveId));
    }
    return p;
  };

  const place = (layer: Pick<ArtLayer, "src">, at: Placement) => ({ cx: at.cx, w: at.w, cy: at.top + at.w * layer.src.height / layer.src.width / 2 });

  async function pick(s: MockupSource, onto: MockupSide = side) {
    setStatus({ text: `Loading ${s.name}…` });
    try {
      const img = await original(s.driveId, !!s.pdf);
      const { canvas, solidBackground, background } = prepareArt(img, true);
      setArt(a => {
        const prev = a[onto];
        const layer: ArtLayer = { src: canvas, cx: 0, cy: 0, w: 0, ink: prev?.layer.ink ?? "original", hue: prev?.layer.hue ?? 0, opacity: prev?.layer.opacity ?? 1, look: "opaque" };
        // a swapped file keeps the spot and width it replaces
        Object.assign(layer, prev ? { cx: prev.layer.cx, w: prev.layer.w, cy: prev.layer.cy - artHeight(prev.layer) / 2 + artHeight({ src: canvas, w: prev.layer.w }) / 2 }
          : place(layer, onto === "front" ? garment.placements.fullFront : garment.placements.fullBack));
        return { ...a, [onto]: { driveId: s.driveId, name: s.name, img, solidBackground, background, knockOut: true, layer } };
      });
      setStatus(null);
    } catch {
      setStatus({ text: `Couldn't load ${s.name}. Drive may be slow, try it again.`, bad: true });
    }
  }
  // one file and nothing on the shirt yet: it goes straight on the front
  useEffect(() => { if (views && sources.length === 1 && !art.front && !art.back) pick(sources[0], "front"); /* eslint-disable-next-line */ }, [views]);

  const cur = art[side];
  // where a side's shirt is in the picture (template → picture: o + t·k);
  // null when that side isn't showing. Front + back shows both, scaled down.
  const spotOf = (s: MockupSide): { ox: number; oy: number; k: number } | null => {
    if (mode !== "pair") return mode === s ? { ox: 0, oy: 0, k: 1 } : null;
    if (!views) return null;
    const sp = staggerSpots(views.front.spec.size, garment.views.front.garment);
    return s === lead ? sp.lead : sp.rear;
  };
  const editable = cur && spotOf(side) ? cur : null;        // the panel's art, when its shirt is showing
  const updateSide = (s: MockupSide, fn: (l: ArtLayer) => Partial<ArtLayer>) =>
    setArt(a => { const p = a[s]; return p ? { ...a, [s]: { ...p, layer: { ...p.layer, ...fn(p.layer) } } } : a; });
  const update = (fn: (l: ArtLayer) => Partial<ArtLayer>) => updateSide(side, fn);
  const sized = (w: number) => (l: ArtLayer) => { const top = l.cy - artHeight(l) / 2; const nw = Math.max(30, Math.min(1600, w)); return { w: nw, cy: top + artHeight({ src: l.src, w: nw }) / 2 }; };
  const resize = (w: number) => update(sized(w));
  const setKnockOut = (on: boolean) => setArt(a => {
    const p = a[side]; if (!p) return a;
    const { canvas } = prepareArt(p.img, on);
    const top = p.layer.cy - artHeight(p.layer) / 2;
    const layer = { ...p.layer, src: canvas };
    layer.cy = top + artHeight(layer) / 2;
    return { ...a, [side]: { ...p, knockOut: on, layer } };
  });

  // render: every change redraws on the next frame
  useEffect(() => {
    if (!views) return;
    const raf = requestAnimationFrame(() => {
      const one = (s: MockupSide) => renderView(views[s], { shirtColor: shirt, art: art[s]?.layer ?? null, warp: WARP });
      const out = mode === "pair"
        ? composeStagger(lead === "back" ? one("back") : one("front"), lead === "back" ? one("front") : one("back"), garment.views.front.garment, "#ffffff")
        : composeSingle(one(mode), "#ffffff");
      outRef.current = out;
      const v = canvasRef.current; if (!v) return;
      if (v.width !== out.width) { v.width = out.width; v.height = out.height; }
      const ctx = v.getContext("2d")!;
      ctx.clearRect(0, 0, v.width, v.height);
      ctx.drawImage(out, 0, 0);
      drawFrame(false);
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [views, art, shirt, mode, lead]);

  function drawFrame(hot: boolean) {
    const o = overlayRef.current; if (!o || !views) return;
    const S = views.front.spec.size;
    if (o.width !== S) { o.width = S; o.height = S; }
    const ctx = o.getContext("2d")!;
    ctx.clearRect(0, 0, S, S);
    const at = spotOf(side);
    if (!editable || !at) return;
    const b = artBox(editable.layer);
    ctx.setLineDash([16, 12]); ctx.lineWidth = 4;
    ctx.strokeStyle = hot || drag.current ? "rgba(244,178,43,.95)" : "rgba(244,178,43,.5)";
    ctx.strokeRect(at.ox + b.x * at.k, at.oy + b.y * at.k, b.w * at.k, b.h * at.k);
  }

  // drag to move, wheel to size (desktop); on a phone, drag + the size slider
  // grabbing the other shirt's art (front + back) switches the panel to it
  const drag = useRef<{ s: MockupSide; dx: number; dy: number } | null>(null);
  const toPic = (e: { clientX: number; clientY: number }) => {
    const o = overlayRef.current!, r = o.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (o.width / r.width), y: (e.clientY - r.top) * (o.height / r.height) };
  };
  const toTpl = (s: MockupSide, p: { x: number; y: number }) => { const at = spotOf(s); return at ? { x: (p.x - at.ox) / at.k, y: (p.y - at.oy) / at.k } : null; };
  // which art is under the pointer: the lead shirt's first (it's drawn on top)
  const hitAt = (p: { x: number; y: number }): { s: MockupSide; t: { x: number; y: number } } | null => {
    const order: MockupSide[] = mode === "pair" ? [lead, lead === "front" ? "back" : "front"] : [mode as MockupSide];
    for (const s of order) {
      const a = art[s], t = toTpl(s, p);
      if (!a || !t) continue;
      const b = artBox(a.layer);
      if (t.x >= b.x && t.x <= b.x + b.w && t.y >= b.y && t.y <= b.y + b.h) return { s, t };
    }
    return null;
  };
  useEffect(() => {
    const o = overlayRef.current; if (!o) return;
    const wheel = (e: WheelEvent) => {
      const h = hitAt(toPic(e)); if (!h) return;
      e.preventDefault();
      if (h.s !== side) setSide(h.s);
      const l = art[h.s]!.layer;
      updateSide(h.s, sized(l.w * (e.deltaY < 0 ? 1.03 : 0.97)));
    };
    o.addEventListener("wheel", wheel, { passive: false });
    return () => o.removeEventListener("wheel", wheel);
  });

  function setView(m: Mode) {
    setMode(m);
    if (m !== "pair") setSide(m);
  }

  const outName = () => {
    const named = SHIRTS.find(([, h]) => h === shirt)?.[0];
    const view = mode === "pair" ? "front and back" : mode;
    return `${designName} mockup ${view} ${named || shirt.slice(1)}.png`.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ");
  };
  const bigBtn: React.CSSProperties = { width: "100%", padding: "14px 0", borderRadius: 999, border: "none", background: C.amber, color: C.bg, fontSize: 12.5, fontWeight: 800, letterSpacing: "0.09em", textTransform: "uppercase", cursor: "pointer", fontFamily: C.font };
  const blob = () => new Promise<Blob>((res, rej) => outRef.current ? outRef.current.toBlob(b => b ? res(b) : rej(new Error("Couldn't make the picture")), "image/png") : rej(new Error("Nothing to save yet")));
  const [naming, setNaming] = useState<string | null>(null);   // the new option's name, while it's being typed
  async function save(then?: { card: true } | { option: string }) {
    if (saving) return;
    setSaving(true); setStatus({ text: then && "card" in then ? `Putting it on ${onCard}…` : then ? "Adding the option…" : "Saving to the folder…" });
    try {
      const b = await blob();
      const said = await onSave(new File([b], outName(), { type: "image/png" }), then);
      if (then && "option" in then) setNaming(null);
      setStatus({ text: said || `Saved to working files: ${outName()}` });
    } catch (e: any) {
      setStatus({ text: e?.message || "That didn't save. Check your connection and try again.", bad: true });
    } finally { setSaving(false); }
  }
  async function download() {
    try {
      const b = await blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b); a.download = outName(); a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e: any) { setStatus({ text: e?.message || "Couldn't download", bad: true }); }
  }
  function saveSwatch() {
    if (SHIRTS.some(([, h]) => h === shirt) || saved.includes(shirt)) return;
    const next = [...saved, shirt]; setSaved(next); writeSwatches(next);
  }
  function dropSwatch(h: string) { const next = saved.filter(x => x !== h); setSaved(next); writeSwatches(next); }

  const sourceThumbs = useMemo(() => sources.map(s => ({ ...s, url: `/api/files/thumbnail?id=${encodeURIComponent(s.driveId)}&thumb=1&size=300` })), [sources]);
  const hasAny = !!(art.front || art.back);

  // ---- pieces ----
  const label: React.CSSProperties = { fontSize: 10.5, fontWeight: 900, letterSpacing: "0.12em", textTransform: "uppercase", color: C.dim, marginBottom: 8 };
  const sec: React.CSSProperties = { padding: "14px 0", borderTop: `1px solid ${C.line2}` };
  const panel = (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={{ paddingBottom: 14 }}>
        <div style={label}>View</div>
        <Seg value={mode} onPick={setView} options={[["front", "Front"], ["back", "Back"], ["pair", "Front + back"]]} />
        {mode === "pair" && <div style={{ marginTop: 8 }}><Seg value={lead} onPick={setLead} options={[["back", "Back in front"], ["front", "Front in front"]]} /></div>}
      </div>

      <div style={sec}>
        <div style={{ ...label, display: "flex", alignItems: "center", gap: 8 }}>
          <span>Art on the {side}</span>
          {mode === "pair" && <span style={{ marginLeft: "auto", textTransform: "none", letterSpacing: 0 }}><Seg value={side} onPick={setSide} options={[["front", "Front"], ["back", "Back"]]} /></span>}
        </div>
        {sources.length ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(64px, 1fr))", gap: 8 }}>
            {sourceThumbs.map(s => {
              const on = cur?.driveId === s.driveId;
              return (
                <button key={s.driveId} onClick={() => pick(s)} title={s.name} aria-pressed={on}
                  style={{ aspectRatio: "1", padding: 0, borderRadius: 8, overflow: "hidden", cursor: "pointer", background: "#f3f2ee", border: `2.5px solid ${on ? C.amber : "transparent"}` }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={s.url} alt="" style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
                </button>
              );
            })}
            {cur && (
              <button onClick={() => setArt(a => ({ ...a, [side]: null }))} title={`Nothing on the ${side}`}
                style={{ aspectRatio: "1", borderRadius: 8, border: `1.5px dashed ${C.line}`, background: "transparent", color: C.dim, fontFamily: C.font, fontSize: 10.5, fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.06em", cursor: "pointer" }}>None</button>
            )}
          </div>
        ) : <div style={{ fontSize: 12.5, color: C.faint }}>No pictures in this folder yet. Add a PNG or PDF of the art to working files, then come back.</div>}
        {cur?.solidBackground && (
          <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, fontSize: 12.5, color: C.dim, cursor: "pointer" }}>
            <input type="checkbox" checked={cur.knockOut} onChange={e => setKnockOut(e.target.checked)} />
            <span style={{ width: 14, height: 14, borderRadius: 3, background: cur.background || "#fff", border: `1px solid ${C.line}`, flex: "none" }} />
            {cur.background === "rgb(255,255,255)" ? "This file has a white background. Remove the white" : "This file has a solid background. Remove it"}
          </label>
        )}
        {cur && (
          <>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }}>
              {side === "front" && <button style={textBtn} onClick={() => update(l => place(l, garment.placements.fullFront))}>Full front</button>}
              {side === "front" && <button style={textBtn} onClick={() => update(l => place(l, garment.placements.leftChest))}>Left chest</button>}
              {side === "back" && <button style={textBtn} onClick={() => update(l => place(l, garment.placements.fullBack))}>Full back</button>}
              <button style={textBtn} onClick={() => update(() => ({ cx: garment.centerX }))}>Center</button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12 }}>
              <span style={{ fontSize: 12, color: C.faint, width: 30 }}>Size</span>
              <input type="range" min={60} max={1500} value={Math.round(cur.layer.w)} onChange={e => resize(+e.target.value)} style={{ flex: 1, accentColor: C.amber }} aria-label="Art size" />
            </div>
            {!spotOf(side) && <div style={{ fontSize: 11.5, color: C.faint, marginTop: 6 }}>Switch to the {side} view to drag it.</div>}
          </>
        )}
      </div>

      {cur && (
        <div style={sec}>
          <div style={label}>Art color</div>
          <Seg value={cur.layer.ink === "original" ? "original" : "one"} onPick={v => update(() => ({ ink: v === "original" ? "original" : "#ffffff" }))}
            options={[["original", "As drawn"], ["one", "One color"]]} />
          {cur.layer.ink !== "original" && (
            <div style={{ marginTop: 10, display: "grid", gap: 10 }}>
              <ColorRow value={cur.layer.ink} onChange={h => update(() => ({ ink: h }))} />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {INKS.map(([n, h]) => <Swatch key={h} hex={h} name={n} on={cur.layer.ink === h} onPick={() => update(() => ({ ink: h }))} />)}
              </div>
            </div>
          )}
          {/* hue turns every color in multi-color art at once; one ink has its own picker */}
          {cur.layer.ink === "original" && (
            <Slider label="Hue" value={cur.layer.hue} min={-180} max={180} shown={`${cur.layer.hue > 0 ? "+" : ""}${cur.layer.hue}°`}
              track="linear-gradient(90deg, #0ff, #00f, #f0f, #f00, #ff0, #0f0, #0ff)"
              onChange={v => update(() => ({ hue: v }))} onReset={cur.layer.hue ? () => update(() => ({ hue: 0 })) : undefined} />
          )}
          <Slider label="Opacity" value={Math.round(cur.layer.opacity * 100)} min={10} max={100} shown={`${Math.round(cur.layer.opacity * 100)}%`}
            onChange={v => update(() => ({ opacity: v / 100 }))} onReset={cur.layer.opacity < 1 ? () => update(() => ({ opacity: 1 })) : undefined} />
        </div>
      )}

      <div style={sec}>
        <div style={label}>Shirt color</div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <ColorRow value={shirt} onChange={setShirt} />
          <button style={textBtn} onClick={saveSwatch}>Save color</button>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          {SHIRTS.map(([n, h]) => <Swatch key={h} hex={h} name={n} on={shirt === h} onPick={() => setShirt(h)} />)}
          {saved.map(h => <Swatch key={h} hex={h} name={h} on={shirt === h} onPick={() => setShirt(h)} onDrop={() => dropSwatch(h)} />)}
        </div>
      </div>
    </div>
  );

  return (
    <div role="dialog" aria-modal="true" aria-label={`Mockup ${designName}`}
      // a drop here stops here: the folder behind would file it into working files
      onDragOver={e => { e.preventDefault(); e.stopPropagation(); }} onDrop={e => { e.preventDefault(); e.stopPropagation(); }}
      style={{ position: "fixed", inset: 0, zIndex: 340, background: C.bg, color: C.text, fontFamily: C.font, display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "16px 20px 12px", borderBottom: `1px solid ${C.line2}` }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.14em", textTransform: "uppercase", color: C.faint }}>{clientName} · Mockup · {garment.name}</div>
          <div style={{ fontSize: "clamp(20px,3.4vw,26px)", fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.02em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{designName}</div>
        </div>
        <button onClick={onClose} disabled={saving} aria-label="Close" style={{ width: 40, height: 40, borderRadius: 999, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontSize: 20, cursor: "pointer", flex: "none" }}>×</button>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: isMobile ? "column" : "row", overflowY: isMobile ? "auto" : "hidden" }}>
        <div style={{ flex: isMobile ? "none" : 1, minWidth: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: isMobile ? 12 : 24 }}>
          <div style={{ position: "relative", width: isMobile ? "100%" : "min(100%, calc(100vh - 150px))", aspectRatio: "1", borderRadius: 12, overflow: "hidden", background: "#fff" }}>
            <canvas ref={canvasRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
            <canvas ref={overlayRef}
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", touchAction: art.front || art.back ? "none" : "auto", cursor: art.front || art.back ? "grab" : "default" }}
              onPointerDown={e => { const h = hitAt(toPic(e)); if (!h) return; if (h.s !== side) setSide(h.s); const l = art[h.s]!.layer; drag.current = { s: h.s, dx: l.cx - h.t.x, dy: l.cy - h.t.y }; e.currentTarget.setPointerCapture(e.pointerId); }}
              onPointerMove={e => { const p = toPic(e); const d = drag.current; if (d) { const t = toTpl(d.s, p); if (t) updateSide(d.s, () => ({ cx: t.x + d.dx, cy: t.y + d.dy })); } else drawFrame(hitAt(p)?.s === side); }}
              onPointerUp={() => { drag.current = null; drawFrame(true); }}
              onPointerCancel={() => { drag.current = null; }} />
            {loading && <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "#555", fontSize: 13, fontWeight: 700 }}>{loading}</div>}
          </div>
        </div>

        <div style={{ width: isMobile ? "100%" : 360, flex: "none", display: "flex", flexDirection: "column", borderLeft: isMobile ? "none" : `1px solid ${C.line2}`, background: C.panel, minHeight: 0 }}>
          <div style={{ flex: 1, overflowY: isMobile ? "visible" : "auto", padding: "16px 18px 6px" }}>{panel}</div>
          <div style={{ padding: "12px 18px calc(14px + env(safe-area-inset-bottom, 0px))", borderTop: `1px solid ${C.line2}`, display: "grid", gap: 8, position: isMobile ? "sticky" : "static", bottom: 0, background: C.panel }}>
            {status && <div role={status.bad ? "alert" : "status"} style={{ fontSize: 12, color: status.bad ? C.red : C.dim, overflowWrap: "anywhere" }}>{status.text}</div>}
            {(onCard || optionName != null) && naming == null && (
              <div style={{ display: "grid", gridTemplateColumns: onCard && optionName != null ? "1fr 1fr" : "1fr", gap: 8 }}>
                {onCard && <button onClick={() => save({ card: true })} disabled={saving || !views || !hasAny} title={`This mockup becomes ${onCard}'s picture: same card, same answer, same releases`}
                  style={{ ...bigBtn, opacity: saving || !hasAny ? 0.5 : 1 }}>{saving ? "Saving…" : `Use on ${onCard}`}</button>}
                {optionName != null && <button onClick={() => setNaming(optionName)} disabled={saving || !views || !hasAny} title="Another blank of the same art: its own card, right beside it, in the same releases"
                  style={{ ...bigBtn, background: "transparent", color: C.text, border: `1.5px solid ${C.amber}`, opacity: saving || !hasAny ? 0.5 : 1 }}>New blank option</button>}
              </div>
            )}
            {naming != null && (
              <div style={{ display: "grid", gap: 8 }}>
                <label style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: C.dim }}>Name it for the blank</label>
                <input autoFocus value={naming} onChange={e => setNaming(e.target.value)} placeholder="e.g. Fear the Darkness Tee - Comfort Colors"
                  onKeyDown={e => { if (e.key === "Enter" && naming.trim()) save({ option: naming.trim() }); if (e.key === "Escape") { e.stopPropagation(); setNaming(null); } }}
                  onFocus={e => { const el = e.currentTarget; el.setSelectionRange(el.value.length, el.value.length); }}
                  style={{ width: "100%", boxSizing: "border-box", padding: "11px 12px", borderRadius: 10, border: `1px solid ${C.line}`, background: C.bg, color: C.text, fontFamily: C.font, fontSize: 14, fontWeight: 700 }} />
                <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 8 }}>
                  <button onClick={() => setNaming(null)} disabled={saving} style={{ background: "none", border: "none", color: C.dim, fontFamily: C.font, fontSize: 12, fontWeight: 700, cursor: "pointer", padding: "0 10px" }}>Cancel</button>
                  <button onClick={() => save({ option: naming.trim() })} disabled={saving || !naming.trim()} style={{ ...bigBtn, opacity: saving || !naming.trim() ? 0.5 : 1 }}>{saving ? "Adding…" : "Add the option"}</button>
                </div>
              </div>
            )}
            {!(onCard || optionName != null) && (
              <button onClick={() => save()} disabled={saving || !views || !hasAny} style={{ ...bigBtn, opacity: saving || !hasAny ? 0.5 : 1 }}>{saving ? "Saving…" : "Save to the folder"}</button>
            )}
            <div style={{ display: "flex", justifyContent: "center", gap: 18 }}>
              {(onCard || optionName != null) && <button onClick={() => save()} disabled={saving || !views || !hasAny}
                style={{ background: "none", border: "none", color: C.dim, fontFamily: C.font, fontSize: 12, fontWeight: 700, cursor: "pointer", padding: 4 }}>Just save to the folder</button>}
            <button onClick={download} disabled={!views || !hasAny}
              style={{ background: "none", border: "none", color: C.dim, fontFamily: C.font, fontSize: 12, fontWeight: 700, cursor: "pointer", padding: 4 }}>
              Download PNG
            </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
