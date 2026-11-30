"use client";
import { useEffect, useRef, useState } from "react";
import { H, ghostBtn, inp, tag } from "@/lib/studio-theme";
import { newPinId, drawingD, INK, type BriefCanvas, type BriefPin } from "@/lib/design-work-orders";

// THE PINNED BRIEF — one reference image as the canvas, numbered pins on it,
// each pin = a short directive + an optional swap-in image ("replace the
// hammer with THIS"). ONE spec (BriefCanvas), rendered editable (our builder /
// panel) or read-only (the designer's page) by the same component, so what we
// see is exactly what they get. Pin x/y are percentages of the image box.
//
// Edit: tap the image to drop a pin, or press and drag to draw (Jon, Nov 29:
// circle it, arrow it). A drawing is a pin with a path: same number, same
// card, same note. Drag a number to move its pin or drawing; Undo takes the
// last one off. "+ image" attaches the swap-in. Read: tap a mark or its card
// to light both.
type Props = {
  canvas: BriefCanvas;
  imgSrc: (driveId: string, size?: number) => string;   // how THIS viewer reaches an image
  readOnly?: boolean;
  onChange?: (c: BriefCanvas) => void;
  onUploadImage?: (file: File) => Promise<{ driveId: string; name: string }>;
  library?: { driveId: string; name: string | null }[];  // pictures already on the design (its working files): "+ image" picks from these first
  downloadHref?: string | null;                          // designer side: the original, full-res
  downloadSrc?: (driveId: string) => string;             // designer side: full-res link for a pin's swap-in
  onOpenImage?: (driveId: string, name?: string | null, caption?: string | null) => void;  // read-only tap → lightbox
};
export default function PinBrief({ canvas, imgSrc, readOnly, onChange, onUploadImage, library = [], downloadHref, downloadSrc, onOpenImage }: Props) {
  const [active, setActive] = useState<string | null>(null);
  const [uploadingFor, setUploadingFor] = useState<string | null>(null);
  const [choosingFor, setChoosingFor] = useState<string | null>(null);   // the pin whose image is being picked
  const [dropOn, setDropOn] = useState<string | null>(null);             // a file dragged over that pin's picker
  const boxRef = useRef<HTMLDivElement | null>(null);
  // a number being dragged: where it and its drawing started, and how far the
  // drawing can go before it would hit an edge (the shift clamps, never the points)
  const drag = useRef<{ id: string; moved: boolean; from?: { x: number; y: number }; path?: number[]; room?: { minX: number; maxX: number; minY: number; maxY: number } } | null>(null);
  // a press on the picture: a tap drops a pin, a drag draws
  const stroke = useRef<{ pts: number[]; start: { x: number; y: number }; drawing: boolean; draws: boolean } | null>(null);
  const [live, setLive] = useState<number[] | null>(null);
  // On a touch screen a swipe has to scroll, so drawing waits for the Draw
  // switch; a mouse or pen draws straight away.
  const [coarse, setCoarse] = useState(false);
  const [drawOn, setDrawOn] = useState(false);
  useEffect(() => { try { setCoarse(window.matchMedia("(pointer: coarse)").matches); } catch {} }, []);
  const canDraw = (e: React.PointerEvent) => e.pointerType !== "touch" || drawOn;
  const fileFor = useRef<string | null>(null);
  const fileIn = useRef<HTMLInputElement | null>(null);
  const pins = canvas.pins || [];
  const set = (pinsNext: BriefPin[]) => onChange?.({ ...canvas, pins: pinsNext });

  const pct = (e: { clientX: number; clientY: number }) => {
    const r = boxRef.current?.getBoundingClientRect(); if (!r) return null;
    return { x: Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)), y: Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100)) };
  };
  function addMark(at: { x: number; y: number }, path: number[] | null) {
    const pin: BriefPin = { id: newPinId(), x: +at.x.toFixed(2), y: +at.y.toFixed(2), text: "", ...(path ? { path } : {}) };
    set([...pins, pin]); setActive(pin.id);
    setTimeout(() => document.getElementById(`pin-txt-${pin.id}`)?.focus(), 30);
  }
  function onBoxDown(e: React.PointerEvent) {
    if (readOnly || e.button > 0) return;
    const p = pct(e); if (!p) return;
    stroke.current = { pts: [+p.x.toFixed(2), +p.y.toFixed(2)], start: p, drawing: false, draws: canDraw(e) };
    if (stroke.current.draws) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onBoxMove(e: React.PointerEvent) {
    const s = stroke.current; if (!s) return;
    const p = pct(e); if (!p) return;
    // a drag past a few pixels' worth turns the press into a drawing
    if (!s.drawing && Math.hypot(p.x - s.start.x, p.y - s.start.y) < 1.2) return;
    // a finger that moves without Draw on is scrolling: no pin, no mark
    if (!s.draws) { stroke.current = null; return; }
    s.drawing = true;
    const lx = s.pts[s.pts.length - 2], ly = s.pts[s.pts.length - 1];
    if (Math.hypot(p.x - lx, p.y - ly) < 0.5 || s.pts.length >= 1200) return;   // keep it light
    s.pts.push(+p.x.toFixed(2), +p.y.toFixed(2));
    setLive([...s.pts]);
  }
  function onBoxUp() {
    const s = stroke.current; stroke.current = null; setLive(null);
    if (!s) return;
    if (s.drawing && s.pts.length >= 4) addMark({ x: s.pts[0], y: s.pts[1] }, s.pts);
    else addMark(s.start, null);
  }
  function onMarkerDown(e: React.PointerEvent, id: string) {
    e.stopPropagation(); setActive(id);
    if (readOnly) { document.getElementById(`pin-card-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); return; }
    const pin = pins.find(x => x.id === id);
    let room;
    if (pin?.path?.length) {
      const xs = pin.path.filter((_, i) => i % 2 === 0), ys = pin.path.filter((_, i) => i % 2 === 1);
      room = { minX: -Math.min(...xs), maxX: 100 - Math.max(...xs), minY: -Math.min(...ys), maxY: 100 - Math.max(...ys) };
    }
    drag.current = { id, moved: false, from: pin ? { x: pin.x, y: pin.y } : undefined, path: pin?.path ? [...pin.path] : undefined, room };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onMarkerMove(e: React.PointerEvent) {
    if (!drag.current) return;
    const p = pct(e); if (!p) return;
    drag.current.moved = true;
    const d = drag.current;
    set(pins.map(x => {
      if (x.id !== d.id) return x;
      if (!d.path || !d.from || !d.room) return { ...x, x: +p.x.toFixed(2), y: +p.y.toFixed(2) };
      // a drawing moves whole, from where it started, only as far as fits
      const dx = Math.min(d.room.maxX, Math.max(d.room.minX, p.x - d.from.x));
      const dy = Math.min(d.room.maxY, Math.max(d.room.minY, p.y - d.from.y));
      return { ...x, x: +(d.from.x + dx).toFixed(2), y: +(d.from.y + dy).toFixed(2), path: d.path.map((v, i) => +(v + (i % 2 ? dy : dx)).toFixed(2)) };
    }));
  }
  function onMarkerUp() { drag.current = null; }
  async function pickImage(pinId: string, f: File | null) {
    if (!f || !onUploadImage) return;
    setUploadingFor(pinId);
    try { const up = await onUploadImage(f); set(pins.map(x => x.id === pinId ? { ...x, driveId: up.driveId, name: up.name } : x)); }
    catch (e: any) { alert(e?.message || "Couldn't attach that image."); }
    finally { setUploadingFor(null); }
  }
  useEffect(() => { if (active && !pins.some(p => p.id === active)) setActive(null); }, [pins, active]);

  const marker = (p: BriefPin, i: number) => {
    const on = active === p.id;
    return (
      <button key={p.id} type="button" onPointerDown={e => onMarkerDown(e, p.id)} onPointerMove={onMarkerMove} onPointerUp={onMarkerUp} onPointerCancel={onMarkerUp} onClick={e => e.stopPropagation()}
        aria-label={`Pin ${i + 1}`}
        style={{ position: "absolute", left: `${p.x}%`, top: `${p.y}%`, transform: "translate(-50%,-50%)", width: 26, height: 26, borderRadius: 999, background: on ? H.amber : H.ink, color: on ? H.ink : "#fff", border: "2px solid #fff", boxShadow: "0 1px 6px rgba(0,0,0,.45)", fontSize: 12, fontWeight: 900, fontFamily: H.mono, display: "grid", placeItems: "center", cursor: readOnly ? "pointer" : "grab", touchAction: "none", padding: 0, zIndex: on ? 3 : 2 }}>
        {i + 1}
      </button>
    );
  };

  return (
    <div className="pb-wrap" style={{ display: "grid", gap: 12 }}>
      <style dangerouslySetInnerHTML={{ __html: `
        .pb-wrap{grid-template-columns:minmax(0,1fr)}
        .pb-wrap>*{min-width:0}
        .pb-canvas img{max-width:100%;height:auto}
        @media(min-width:760px){.pb-wrap{grid-template-columns:minmax(0,1.35fr) minmax(220px,1fr)}}
      ` }} />
      <div>
        <div ref={boxRef} className="pb-canvas"
          onClick={readOnly ? () => onOpenImage?.(canvas.driveId, canvas.name, "The reference") : undefined}
          onPointerDown={onBoxDown} onPointerMove={onBoxMove} onPointerUp={onBoxUp} onPointerCancel={() => { stroke.current = null; setLive(null); }}
          style={{ position: "relative", background: "#fff", borderRadius: 12, overflow: "hidden", maxWidth: "100%", cursor: readOnly ? (onOpenImage ? "zoom-in" : "default") : "crosshair", userSelect: "none", lineHeight: 0, touchAction: readOnly ? undefined : coarse && !drawOn ? "pan-y" : "none" }}>
          <img src={imgSrc(canvas.previewId || canvas.driveId, 1200)} alt="" draggable={false} referrerPolicy="no-referrer" style={{ width: "100%", display: "block", pointerEvents: "none" }} />
          {/* the drawings: white halo under the ink, a lit one thicker */}
          {(live || pins.some(p => p.path)) && (
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} aria-hidden>
              {[...pins.filter(p => p.path).map(p => ({ id: p.id, d: drawingD(p.path), on: active === p.id })), ...(live ? [{ id: "live", d: drawingD(live), on: true }] : [])].map(m => (
                <g key={m.id}>
                  <path d={m.d} stroke="#fff" strokeWidth={m.on ? 8 : 6} fill="none" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                  <path d={m.d} stroke={INK} strokeWidth={m.on ? 4.5 : 3} fill="none" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                </g>
              ))}
            </svg>
          )}
          {pins.map(marker)}
          {!readOnly && pins.length === 0 && !live && <span style={{ position: "absolute", left: 10, bottom: 10, ...tag("#666", 9), background: "rgba(255,255,255,.92)", borderRadius: 6, padding: "5px 9px" }}>{coarse && !drawOn ? "Tap to drop a pin · ✎ Draw to draw" : "Tap to drop a pin, or drag to draw"}</span>}
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
          {!readOnly && coarse && <button type="button" onClick={() => setDrawOn(v => !v)} aria-pressed={drawOn} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 9.5, ...(drawOn ? { background: H.text, color: H.ink, borderColor: H.text } : {}) }}>{drawOn ? "✎ Drawing · tap to stop" : "✎ Draw"}</button>}
          {!readOnly && pins.length > 0 && <button type="button" onClick={() => set(pins.slice(0, -1))} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 9.5 }}>↶ Undo</button>}
          {canvas.name && <span style={{ fontSize: 10.5, fontFamily: H.mono, color: H.faint, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 260 }}>{canvas.name}</span>}
          {downloadHref && <a href={downloadHref} style={{ ...tag(H.green, 9.5), textDecoration: "none", marginLeft: "auto" }}>↓ Download original</a>}
        </div>
        {!readOnly ? (
          <input value={canvas.note || ""} onChange={e => onChange?.({ ...canvas, note: e.target.value })} placeholder="Note on this image, e.g. keep the exact style" style={{ ...inp, marginTop: 8, fontSize: 12.5 }} />
        ) : canvas.note ? (
          <div style={{ marginTop: 8, fontSize: 14, fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.02em", color: H.text }}>{canvas.note}</div>
        ) : null}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {pins.length === 0 && readOnly && <div style={{ fontSize: 12.5, color: H.faint }}>No pins on this one — see the notes.</div>}
        {pins.map((p, i) => {
          const on = active === p.id;
          return (
            <div key={p.id} id={`pin-card-${p.id}`} onClick={() => setActive(p.id)} style={{ display: "flex", gap: 10, background: H.surface, border: `1px solid ${on ? H.amber : H.line}`, borderRadius: 12, padding: "10px 11px", cursor: "pointer" }}>
              <span style={{ flexShrink: 0, width: 24, height: 24, borderRadius: 999, background: on ? H.amber : H.ink, color: on ? H.ink : "#fff", border: "2px solid #fff", fontSize: 11, fontWeight: 900, fontFamily: H.mono, display: "grid", placeItems: "center" }}>{i + 1}</span>
              <div style={{ minWidth: 0, flex: 1 }}>
                {readOnly ? (
                  <div style={{ fontSize: 14, fontWeight: 700, color: H.text, lineHeight: 1.4, whiteSpace: "pre-wrap" }}>{p.text || (p.driveId ? "Use this image here." : p.path ? "See the drawing." : "")}</div>
                ) : (
                  <textarea id={`pin-txt-${p.id}`} value={p.text} onChange={e => set(pins.map(x => x.id === p.id ? { ...x, text: e.target.value } : x))} rows={2} placeholder={p.path ? `What about this? e.g. "Half this size, move it up 2 inches"` : `What happens here? e.g. "Replace hammer with this pistol"`} style={{ ...inp, fontSize: 13, padding: "7px 9px", resize: "vertical", background: H.ink }} onClick={e => e.stopPropagation()} />
                )}
                {p.driveId && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                    <a href={readOnly && downloadSrc ? downloadSrc(p.driveId) : undefined} onClick={e => { e.stopPropagation(); if (readOnly && onOpenImage) { e.preventDefault(); onOpenImage(p.driveId!, p.name, `Image for pin ${i + 1}`); return; } if (!readOnly || !downloadSrc) e.preventDefault(); }} style={{ display: "block", width: 84, height: 84, borderRadius: 8, overflow: "hidden", background: "#fff", flexShrink: 0, cursor: readOnly ? "zoom-in" : "default" }}>
                      <img src={imgSrc(p.driveId, 300)} alt="" referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", objectFit: "cover" }} onError={(e: any) => { e.target.style.opacity = 0.2; }} />
                    </a>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ ...tag(H.blue, 9) }}>{readOnly ? `Image for pin ${i + 1}` : "Pin image"}</div>
                      {readOnly && downloadSrc && <a href={downloadSrc(p.driveId)} onClick={e => e.stopPropagation()} style={{ ...tag(H.green, 9), textDecoration: "none", display: "inline-block", marginTop: 3 }}>↓ Download</a>}
                      {p.name && <div style={{ fontSize: 10, fontFamily: H.mono, color: H.faint, marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</div>}
                      {!readOnly && <button type="button" onClick={e => { e.stopPropagation(); set(pins.map(x => x.id === p.id ? { ...x, driveId: null, name: null } : x)); }} style={{ background: "none", border: "none", color: H.faint, fontSize: 10.5, cursor: "pointer", fontFamily: H.font, padding: 0, marginTop: 4 }}>remove image</button>}
                    </div>
                  </div>
                )}
                {!readOnly && (
                  <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
                    {!p.driveId && (onUploadImage || library.length > 0) && <button type="button" disabled={uploadingFor === p.id} onClick={e => { e.stopPropagation(); setChoosingFor(choosingFor === p.id ? null : p.id); }} style={{ ...ghostBtn, padding: "6px 11px", fontSize: 9.5 }}>{uploadingFor === p.id ? "Attaching…" : "+ image"}</button>}
                    <button type="button" onClick={e => { e.stopPropagation(); set(pins.filter(x => x.id !== p.id)); }} style={{ marginLeft: "auto", background: "none", border: "none", color: H.red, fontSize: 10.5, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", cursor: "pointer", fontFamily: H.font, padding: "4px 2px" }}>Remove</button>
                  </div>
                )}
                {!readOnly && choosingFor === p.id && !p.driveId && (
                  <div onClick={e => e.stopPropagation()}
                    onDragOver={e => { if (onUploadImage && e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.stopPropagation(); setDropOn(p.id); } }}
                    onDragLeave={() => setDropOn(null)}
                    onDrop={e => { if (!onUploadImage) return; e.preventDefault(); e.stopPropagation(); setDropOn(null); const f = Array.from(e.dataTransfer.files).find(x => x.type.startsWith("image/")) || null; if (f) { setChoosingFor(null); pickImage(p.id, f); } }}
                    style={{ marginTop: 8, padding: 8, background: H.ink, border: `${dropOn === p.id ? 2 : 1}px ${dropOn === p.id ? "dashed" : "solid"} ${dropOn === p.id ? H.amber : H.line}`, borderRadius: 10 }}>
                    <div style={{ ...tag(H.faint, 9), marginBottom: 6 }}>{library.length ? "Pick a working file" : "Add a picture"}{onUploadImage ? ", or drop one here" : ""}</div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(64px, 1fr))", gap: 6 }}>
                      {library.map(im => (
                        <button key={im.driveId} type="button" title={im.name || undefined} onClick={() => { set(pins.map(x => x.id === p.id ? { ...x, driveId: im.driveId, name: im.name } : x)); setChoosingFor(null); }}
                          style={{ aspectRatio: "1", borderRadius: 8, overflow: "hidden", background: "#fff", border: `1px solid ${H.line}`, padding: 0, cursor: "pointer" }}>
                          <img src={imgSrc(im.driveId, 200)} alt={im.name || ""} referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} onError={(e: any) => { e.target.style.opacity = 0.2; }} />
                        </button>
                      ))}
                      {onUploadImage && (
                        <button type="button" onClick={() => { setChoosingFor(null); fileFor.current = p.id; fileIn.current?.click(); }}
                          style={{ aspectRatio: "1", borderRadius: 8, border: `1.5px dashed ${H.line}`, background: "transparent", color: H.dim, fontSize: 10, fontWeight: 800, letterSpacing: "0.04em", textTransform: "uppercase", cursor: "pointer", fontFamily: H.font, padding: 4, lineHeight: 1.25 }}>+ Upload</button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {!readOnly && <input ref={fileIn} type="file" accept="image/*" style={{ display: "none" }} onChange={e => { const f = e.target.files?.[0] || null; const id = fileFor.current; if (id) pickImage(id, f); if (fileIn.current) fileIn.current.value = ""; }} />}
      </div>
    </div>
  );
}
