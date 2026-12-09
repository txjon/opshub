"use client";
import { useEffect, useRef, useState } from "react";

// THE RELEASE IMAGE (Dec 9 2026, Jon: the client needs one picture of a
// release for an email blast and an Instagram story). HPD makes it from the
// planner's release section and sends it on; it never leaves the browser
// until it's downloaded. Story = 1080×1920; Email = 1200 wide, as tall as the
// grid; both saved at 2x, as JPEG. Names on/off, black or white, any piece left out with a tap. Names
// start as the board's and can be retyped here for the image only (Jon: the
// image shows what's on the board; a blast may want a shorter one).
// Copy rule: client-facing, so no em-dashes in anything drawn here.

export type ReleaseImagePiece = { id: string; name: string; pictures: string[]; sizes?: string[] | null };
type Palette = { bg: string; panel: string; surface: string; line: string; text: string; dim: string; faint: string; amber: string; font: string };
type Format = "story" | "email";

// drawn at twice the platform size and from the ORIGINAL mockup files
// (Jon, Dec 9: zoomed in, Drive's 1600px JPEG thumbs at 1x read low res).
// Instagram and email tools scale it down; zoomed in, it holds.
const SCALE = 2;
const original = (id: string) => `/api/files/view/mockup?id=${id}`;
const thumb = (id: string) => `/api/files/thumbnail?id=${id}&thumb=1&size=1600`;
const loadUrl = (url: string): Promise<HTMLImageElement | null> =>
  new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = url; });
// the original; if the browser can't draw it (a PSD, a failed fetch), the thumbnail
const load = async (id: string) => (await loadUrl(original(id))) || loadUrl(thumb(id));

// the garment's own box inside a mockup file: mockups carry wide white
// margins, and drawing the whole file left the pictures small in their cells
// (Jon, Dec 9). Found on a small copy: anything not near-white counts.
const boxes = new WeakMap<HTMLImageElement, { x: number; y: number; w: number; h: number }>();
function boxOf(im: HTMLImageElement) {
  const got = boxes.get(im); if (got) return got;
  const full = { x: 0, y: 0, w: im.naturalWidth, h: im.naturalHeight };
  let box = full;
  try {
    const k = Math.min(1, 300 / Math.max(im.naturalWidth, im.naturalHeight));
    const w = Math.max(1, Math.round(im.naturalWidth * k)), h = Math.max(1, Math.round(im.naturalHeight * k));
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const cx = c.getContext("2d")!; cx.drawImage(im, 0, 0, w, h);
    const d = cx.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i + 3] > 20 && Math.min(d[i], d[i + 1], d[i + 2]) < 238) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 > x0 && y1 > y0) {
      const m = 2;   // a hair of white kept round the garment
      x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m);
      box = { x: x0 / k, y: y0 / k, w: (x1 - x0 + 1) / k, h: (y1 - y0 + 1) / k };
      box.w = Math.min(box.w, im.naturalWidth - box.x); box.h = Math.min(box.h, im.naturalHeight - box.y);
    }
  } catch { box = full; }
  boxes.set(im, box);
  return box;
}

// draws one picture, or a front/back pair overlapping like the planner card,
// as big as the cell allows
function drawPictures(ctx: CanvasRenderingContext2D, ims: HTMLImageElement[], x: number, y: number, cw: number, ch: number) {
  const fit = (im: HTMLImageElement, bx: number, by: number, bw: number, bh: number) => {
    const b = boxOf(im);
    const k = Math.min(bw / b.w, bh / b.h);
    const w = b.w * k, h = b.h * k;
    ctx.drawImage(im, b.x, b.y, b.w, b.h, bx + (bw - w) / 2, by + (bh - h) / 2, w, h);
  };
  const pad = Math.min(cw, ch) * 0.04;
  const iw = cw - 2 * pad, ih = ch - 2 * pad;
  if (ims.length > 1) {
    const w = iw * 0.64, h = ih * 0.9;
    fit(ims[1], x + pad + iw - w, y + pad, w, h);
    ctx.save(); ctx.globalCompositeOperation = "multiply";
    fit(ims[0], x + pad, y + pad + ih - h, w, h);
    ctx.restore();
  } else if (ims[0]) fit(ims[0], x + pad, y + pad, iw, ih);
}

// a piece's shape (height over width) once its margins are gone
function shapeOf(ims: HTMLImageElement[]) {
  if (!ims.length) return 1;
  if (ims.length > 1) return 1;
  const b = boxOf(ims[0]);
  return b.h / b.w;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number, lines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean), out: string[] = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(t).width <= max || !cur) cur = t;
    else { out.push(cur); cur = w; if (out.length === lines) break; }
  }
  if (out.length < lines && cur) out.push(cur);
  if (out.length === lines && words.join(" ").length > out.join(" ").length) {
    let last = out[lines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > max) last = last.slice(0, -1);
    out[lines - 1] = `${last.trimEnd()}…`;
  }
  return out;
}

// does the whole text fit in that many lines, nothing cut?
function fits(ctx: CanvasRenderingContext2D, text: string, max: number, lines: number): boolean {
  const words = text.split(/\s+/).filter(Boolean);
  let n = 1, cur = "";
  for (const w of words) {
    if (ctx.measureText(w).width > max) return false;
    const t = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(t).width <= max) cur = t; else { n++; cur = w; }
  }
  return n <= lines;
}

async function render(canvas: HTMLCanvasElement, pieces: ReleaseImagePiece[], o: { format: Format; names: boolean; sizes: boolean; dark: boolean; heading: string; font: string }, cache: Map<string, HTMLImageElement | null>) {
  const story = o.format === "story";
  // a story keeps room top and bottom for Instagram's own bars; its sides run tighter
  const W = story ? 1080 : 1200, P = story ? 72 : 48, PX = story ? 40 : 48, G = story ? 20 : 24;
  const n = Math.max(1, pieces.length);
  const headH = o.heading.trim() ? (story ? 150 : 120) : 0;
  const aw = W - 2 * PX;
  // every picture at once, before laying out (originals are 1-4 MB each):
  // the layout needs each garment's shape
  await Promise.all(Array.from(new Set(pieces.flatMap(p => p.pictures.slice(0, 2)))).filter(id => !cache.has(id)).map(async id => { cache.set(id, await load(id)); }));
  const imsOf = pieces.map(p => p.pictures.slice(0, 2).map(id => cache.get(id)).filter(Boolean) as HTMLImageElement[]);
  const shapes = imsOf.map(shapeOf);
  // the room under each picture: its name, then its sizes (1 line). Names get
  // 2 lines; a long one shrinks a little to fit, and if one still won't, every
  // name gets a 3rd line (Jon, Dec 9: long names were getting cut)
  const sizeH = o.sizes ? (story ? 40 : 44) : 0;
  // how big the pictures come out in cells this size: the sum of their areas
  const filled = (cw: number, chh: number) => shapes.reduce((t, sh) => { const w = Math.min(cw, chh / sh); return t + w * w * sh; }, 0);
  const layout = (nameLines: number) => {
    const nameH = o.names ? (story ? 76 : 84) + (nameLines - 2) * (story ? 34 : 36) : 0;
    const labelH = nameH + sizeH;
    let cols: number, cw: number, ch: number, H: number;
    if (story) {
      // the column count that makes the pictures biggest in the story's frame
      H = 1920;
      const ah = H - 2 * P - headH;
      let best = { c: 1, w: 0, h: 0, a: -1 };
      for (let c = 1; c <= n; c++) {
        const r = Math.ceil(n / c);
        const w = (aw - (c - 1) * G) / c, h = (ah - (r - 1) * G) / r - labelH;
        if (w <= 0 || h <= 0) continue;
        const a = filled(w, h);
        if (a > best.a) best = { c, w, h, a };
      }
      cols = best.c; cw = Math.floor(best.w); ch = Math.floor(best.h);
    } else {
      cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
      cw = Math.floor((aw - (cols - 1) * G) / cols);
      // cells as tall as the garments need, not forced square
      const sorted = [...shapes].sort((p, q) => p - q), mid = sorted[Math.floor(sorted.length / 2)] || 1;
      ch = Math.round(cw * Math.max(0.75, Math.min(1.3, mid)));
      const r = Math.ceil(n / cols);
      H = P * 2 + headH + r * (ch + labelH) + (r - 1) * G;
    }
    return { nameLines, nameH, labelH, cols, cw, ch, H };
  };
  const mctx = document.createElement("canvas").getContext("2d")!;
  const baseOf = (cell: number) => Math.max(18, Math.min(story ? 30 : 32, Math.round(cell * 0.075)));
  // each name's size: the base, down to 75% of it, the biggest that fits
  const sizesFor = (L: ReturnType<typeof layout>) => pieces.map(p => {
    const base = baseOf(L.cw), t = p.name.trim().toUpperCase();
    for (let sz = base; sz >= Math.max(15, Math.round(base * 0.75)); sz--) {
      mctx.font = `800 ${sz}px ${o.font}`;
      if (fits(mctx, t, L.cw, L.nameLines)) return sz;
    }
    return null;
  });
  let L = layout(2), nameSize = sizesFor(L);
  if (o.names && nameSize.some(z => z == null)) { L = layout(3); nameSize = sizesFor(L); }
  const { nameH, labelH, cols, cw, ch, H } = L;
  canvas.width = W * SCALE; canvas.height = H * SCALE;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(SCALE, SCALE);   // drawn in platform units, stored at 2x
  ctx.imageSmoothingQuality = "high";
  const bg = o.dark ? "#0a0a0a" : "#ffffff", ink = o.dark ? "#ffffff" : "#0a0a0a";
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

  const rows = Math.ceil(n / cols);
  const gridH = rows * (ch + labelH) + (rows - 1) * G;
  // a story centers its grid in the room under the heading; an email is as tall as it needs
  const top = P + headH + (story ? Math.max(0, (H - 2 * P - headH - gridH) / 2) : 0);
  if (headH) {
    ctx.fillStyle = ink; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    let size = story ? 64 : 52;
    ctx.font = `900 ${size}px ${o.font}`;
    const t = o.heading.trim().toUpperCase();
    while (size > 24 && ctx.measureText(t).width > aw) { size -= 2; ctx.font = `900 ${size}px ${o.font}`; }
    ctx.fillText(t, W / 2, P + headH / 2 - (story ? 10 : 6));
  }
  for (let i = 0; i < pieces.length; i++) {
    const r = Math.floor(i / cols), c = i % cols;
    const inRow = r === rows - 1 ? pieces.length - r * cols : cols;
    const rowW = inRow * cw + (inRow - 1) * G;
    const x = (W - rowW) / 2 + c * (cw + G), y = top + r * (ch + labelH + G);
    // white tile: mockups are shot on white, so they sit clean on black too
    ctx.fillStyle = "#ffffff";
    const rad = Math.round(Math.min(cw, ch) * 0.05);
    ctx.beginPath(); (ctx as any).roundRect ? (ctx as any).roundRect(x, y, cw, ch, rad) : ctx.rect(x, y, cw, ch); ctx.fill();
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, cw, ch); ctx.clip();
    drawPictures(ctx, imsOf[i], x, y, cw, ch);
    ctx.restore();
    const base = baseOf(cw), size = nameSize[i] ?? Math.max(15, Math.round(base * 0.75));
    let ty = y + ch + 14;
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    if (nameH) {
      ctx.font = `800 ${size}px ${o.font}`; ctx.fillStyle = ink;
      const lines = wrap(ctx, pieces[i].name.trim().toUpperCase(), cw, L.nameLines);   // cuts only past 3 lines at the smallest size
      lines.forEach((ln, k) => ctx.fillText(ln, x + cw / 2, ty + k * size * 1.15));
      ty += lines.length * size * 1.15 + 6;
    }
    const sz = pieces[i].sizes || [];
    if (sizeH && sz.length) {
      const s2 = Math.max(15, Math.round(base * 0.8));
      ctx.font = `700 ${s2}px ${o.font}`; ctx.fillStyle = o.dark ? "rgba(255,255,255,.62)" : "rgba(10,10,10,.58)";
      ctx.fillText(wrap(ctx, sz.join("  "), cw, 1)[0] || "", x + cw / 2, ty);
    }
  }
}

export function ReleaseImage({ title, pieces, palette: C, onClose }: { title: string; pieces: ReleaseImagePiece[]; palette: Palette; onClose: () => void }) {
  const [format, setFormat] = useState<Format>("story");
  const [names, setNames] = useState(true);
  const [sizes, setSizes] = useState(false);
  const [dark, setDark] = useState(true);
  const [heading, setHeading] = useState(title);
  const [off, setOff] = useState<string[]>([]);
  const [renamed, setRenamed] = useState<Record<string, string>>({});   // the image's own names, by piece
  const [busy, setBusy] = useState(true);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const cache = useRef(new Map<string, HTMLImageElement | null>());
  const shown = pieces.filter(p => !off.includes(p.id) && p.pictures.length).map(p => renamed[p.id] !== undefined ? { ...p, name: renamed[p.id] } : p);
  const run = useRef(0);
  useEffect(() => {
    const me = ++run.current;
    if (!canvas.current) return;
    setBusy(true);
    // draw off-screen, then swap in: a slow picture never flashes a half-drawn grid
    const off = document.createElement("canvas");
    render(off, shown, { format, names, sizes, dark, heading, font: C.font }, cache.current).then(() => {
      if (me !== run.current || !canvas.current) return;
      canvas.current.width = off.width; canvas.current.height = off.height;
      canvas.current.getContext("2d")!.drawImage(off, 0, 0);
      setBusy(false);
    });
  }, [format, names, sizes, dark, heading, off.join(","), JSON.stringify(renamed), pieces.length]);

  const download = () => {
    canvas.current?.toBlob(b => {
      if (!b) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = `${(heading.trim() || title).replace(/[\\/:*?"<>|]+/g, "")} ${format === "story" ? "story" : "email"}.jpg`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    // JPEG: at 2x a PNG of photos runs 10 MB+, past email tools' upload limits
    }, "image/jpeg", 0.92);
  };

  const seg = (on: boolean): React.CSSProperties => ({ flex: 1, height: 36, border: `1px solid ${on ? C.text : C.line}`, background: on ? C.text : "transparent", color: on ? C.bg : C.dim, borderRadius: 8, fontFamily: C.font, fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer" });
  const label: React.CSSProperties = { fontSize: 10, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: C.faint, marginBottom: 6 };
  return (
    <div onClick={e => { if (e.target === e.currentTarget) onClose(); }} style={{ position: "fixed", inset: 0, zIndex: 330, background: "rgba(0,0,0,.78)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, width: "100%", maxWidth: 860, maxHeight: "calc(100vh - 24px)", overflow: "auto", fontFamily: C.font, color: C.text }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "16px 18px 0" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={label}>Release image</div>
            <div style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase" }}>{title}</div>
          </div>
          <button onClick={onClose} aria-label="Close" style={{ width: 36, height: 36, borderRadius: 999, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontSize: 18, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 18, padding: 18 }}>
          <div style={{ flex: "1 1 300px", minWidth: 0, display: "flex", justifyContent: "center", alignItems: "flex-start", background: C.surface, borderRadius: 12, padding: 12, position: "relative" }}>
            <canvas ref={canvas} style={{ maxWidth: "100%", maxHeight: "62vh", height: "auto", borderRadius: 6, boxShadow: "0 4px 24px rgba(0,0,0,.4)" }} />
            {busy && <div style={{ position: "absolute", top: 18, left: 0, right: 0, textAlign: "center", fontSize: 11, color: C.faint }}>Drawing…</div>}
          </div>
          <div style={{ flex: "1 1 240px", minWidth: 0, display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <div style={label}>For</div>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={() => setFormat("story")} style={seg(format === "story")}>Story 9:16</button>
                <button onClick={() => setFormat("email")} style={seg(format === "email")}>Email</button>
              </div>
            </div>
            <div>
              <div style={label}>Background</div>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={() => setDark(true)} style={seg(dark)}>Black</button>
                <button onClick={() => setDark(false)} style={seg(!dark)}>White</button>
              </div>
            </div>
            <div>
              <div style={label}>Names</div>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={() => setNames(true)} style={seg(names)}>On</button>
                <button onClick={() => setNames(false)} style={seg(!names)}>Off</button>
              </div>
            </div>
            <div>
              <div style={label}>Sizes</div>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={() => setSizes(true)} style={seg(sizes)}>On</button>
                <button onClick={() => setSizes(false)} style={seg(!sizes)}>Off</button>
              </div>
              {sizes && pieces.some(p => !off.includes(p.id) && !(p.sizes || []).length) && <div style={{ fontSize: 11, color: C.amber, marginTop: 5 }}>Some pieces have no sizes set on the release yet.</div>}
            </div>
            <div>
              <div style={label}>Heading</div>
              <input value={heading} onChange={e => setHeading(e.target.value.replace(/[—–]/g, "-"))} placeholder="None" maxLength={60}
                style={{ width: "100%", boxSizing: "border-box", height: 40, padding: "0 12px", background: C.surface, border: `1px solid ${C.line}`, borderRadius: 8, color: C.text, fontFamily: C.font, fontSize: 16, outline: "none" }} />
              <div style={{ fontSize: 11, color: C.faint, marginTop: 5 }}>Clear it for no heading.</div>
            </div>
            <div>
              <div style={label}>Pieces · {shown.length} of {pieces.length}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {pieces.map(p => { const on = !off.includes(p.id); return (
                  <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button onClick={() => setOff(o => on ? [...o, p.id] : o.filter(x => x !== p.id))} aria-pressed={on} title={`${on ? "Leave out" : "Put back"} ${p.name}`}
                      style={{ flex: "none", width: 44, height: 44, padding: 0, borderRadius: 8, overflow: "hidden", background: "#fff", border: `2px solid ${on ? C.text : "transparent"}`, opacity: on ? 1 : 0.35, cursor: "pointer" }}>
                      {p.pictures[0] && <img src={`/api/files/thumbnail?id=${p.pictures[0]}&thumb=1&size=200`} alt="" referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />}
                    </button>
                    <input value={renamed[p.id] ?? p.name} disabled={!on || !names} aria-label={`Name on the image for ${p.name}`}
                      onChange={e => setRenamed(r => ({ ...r, [p.id]: e.target.value.replace(/[—–]/g, "-") }))}
                      style={{ flex: 1, minWidth: 0, height: 38, padding: "0 10px", background: C.surface, border: `1px solid ${renamed[p.id] !== undefined && renamed[p.id] !== p.name ? C.amber : C.line}`, borderRadius: 8, color: C.text, fontFamily: C.font, fontSize: 16, outline: "none", opacity: on && names ? 1 : 0.4 }} />
                  </div>
                ); })}
              </div>
              <div style={{ fontSize: 11, color: C.faint, marginTop: 5 }}>Tap a picture to leave it out. A name typed here is for the image only; the board keeps its own.</div>
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, padding: "14px 18px 18px", borderTop: `1px solid ${C.line}` }}>
          <button onClick={onClose} style={{ flex: 1, height: 44, borderRadius: 999, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontFamily: C.font, fontSize: 12, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer" }}>Close</button>
          <button onClick={download} disabled={busy || !shown.length} style={{ flex: 2, height: 44, borderRadius: 999, border: "none", background: C.amber, color: C.bg, fontFamily: C.font, fontSize: 12, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", opacity: busy || !shown.length ? 0.5 : 1 }}>Download image</button>
        </div>
      </div>
    </div>
  );
}
