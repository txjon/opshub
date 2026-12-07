// The mockup engine (Dec 2026, from the ~/mockup-lab sandbox). Pure
// rendering: a garment template's maps + options in, a canvas out. No UI
// state lives here. Replaced the old single-template PSD compositor
// (lib/mockup-client buildMockupClient + the Toolkit mockup card).
//
// Per view: shirt color fill → art (optionally one ink, warped by the
// template's displace map) → shadows (multiply) → highlights (screen) →
// everything cut to the garment mask once, at the end.
import type { Box, ViewSpec } from "./templates";

export type LoadedView = {
  spec: ViewSpec;
  mask: HTMLImageElement;
  shadows: HTMLImageElement;
  highlights: HTMLImageElement;
  // displace pixels re-centered on the garment's average, so the warp bends
  // the art without sliding it off where it was placed
  displace: { data: Uint8ClampedArray; meanR: number; meanG: number } | null;
};

export type Ink = "original" | string;          // "#rrggbb" = one ink
export type ArtLayer = {
  src: HTMLCanvasElement;                       // prepared art (prepareArt)
  cx: number; cy: number; w: number;            // template px
  ink: Ink;
  hue: number;                                  // degrees around the color wheel, 0 = as drawn
  opacity: number;                              // 0..1, how strongly the print shows
  look: "opaque" | "soft";                      // soft sinks into the fabric (multiply)
};

function makeCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't load the picture"));
    img.src = src;
  });
}

export async function loadView(spec: ViewSpec): Promise<LoadedView> {
  const [mask, shadows, highlights, displace] = await Promise.all(
    ["mask", "shadows", "highlights", "displace"].map(n => loadImage(`${spec.base}/${n}.png`)),
  );
  const S = spec.size;
  const c = makeCanvas(S, S);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(displace, 0, 0);
  const d = ctx.getImageData(0, 0, S, S).data;
  ctx.clearRect(0, 0, S, S);
  ctx.drawImage(mask, 0, 0);
  const m = ctx.getImageData(0, 0, S, S).data;
  let sr = 0, sg = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (m[i + 3] > 128) { sr += d[i]; sg += d[i + 1]; n++; }
  return { spec, mask, shadows, highlights, displace: n ? { data: d, meanR: sr / n, meanG: sg / n } : null };
}

// Art as picked → a canvas cropped to its visible pixels. `solidBackground`
// says the file had no transparency (a flat export); `knockOut` then turns
// the background color transparent, so one ink and the shirt color work.
// The background is the corners' color: white for most exports, or the
// shirt color a designer drew under the art (Dec 6 2026: FOG's Humankind
// PDFs sit on charcoal). `background` is it as CSS, null when see-through.
export function prepareArt(img: HTMLImageElement, knockOut: boolean) {
  const w = img.naturalWidth, h = img.naturalHeight;
  const c = makeCanvas(w, h);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, w, h);
  const p = id.data;
  // solid = (nearly) nothing see-through. A sliver is allowed: a page that
  // isn't a whole number of pixels (a PDF drawn to size) leaves a hairline
  // of half-clear pixels on one edge, and that hid the knock-out (Dec 7 2026)
  let clear = 0;
  for (let i = 3; i < p.length; i += 4) if (p[i] < 250) clear++;
  const solidBackground = clear <= (w + h) * 2;
  const bg = solidBackground ? cornerColor(p, w, h) : null;
  if (knockOut && bg) {
    // soft edge: fully clear within 7 of the background, ramp out to 30 so anti-aliasing stays smooth
    for (let i = 0; i < p.length; i += 4) {
      const d = Math.max(Math.abs(p[i] - bg[0]), Math.abs(p[i + 1] - bg[1]), Math.abs(p[i + 2] - bg[2]));
      if (d <= 7) p[i + 3] = 0;
      else if (d < 30) p[i + 3] = Math.round(p[i + 3] * (d - 7) / 23);
    }
    ctx.putImageData(id, 0, 0);
  }
  const background = bg ? `rgb(${bg[0]},${bg[1]},${bg[2]})` : null;
  // crop to what shows, so the art's box is the art
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (p[(y * w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return { canvas: c, solidBackground, background };
  const out = makeCanvas(x1 - x0 + 1, y1 - y0 + 1);
  out.getContext("2d")!.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return { canvas: out, solidBackground, background };
}

// The color three of the four corners agree on; white when they don't (art
// that runs off the edge leaves no corner to read).
function cornerColor(p: Uint8ClampedArray, w: number, h: number): [number, number, number] {
  const at = (x: number, y: number): [number, number, number] => { const i = (y * w + x) * 4; return [p[i], p[i + 1], p[i + 2]]; };
  const k = Math.min(4, Math.floor(Math.min(w, h) / 4));   // in from the edge, past any hairline
  const cs = [at(k, k), at(w - 1 - k, k), at(k, h - 1 - k), at(w - 1 - k, h - 1 - k)];
  const near = (a: number[], b: number[]) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= 10;
  for (const c of cs) if (cs.filter(o => near(c, o)).length >= 3) return c;
  return [255, 255, 255];
}

export const artHeight = (a: { src: HTMLCanvasElement; w: number }) => a.w * a.src.height / a.src.width;
export function artBox(a: ArtLayer): Box {
  const h = artHeight(a);
  return { x: a.cx - a.w / 2, y: a.cy - h / 2, w: a.w, h };
}

function warp(ctx: CanvasRenderingContext2D, view: LoadedView, box: Box, amount: number) {
  const S = view.spec.size;
  const pad = Math.ceil(amount) + 2;
  const x0 = Math.max(0, Math.floor(box.x) - pad), y0 = Math.max(0, Math.floor(box.y) - pad);
  const x1 = Math.min(S, Math.ceil(box.x + box.w) + pad), y1 = Math.min(S, Math.ceil(box.y + box.h) + pad);
  const w = x1 - x0, h = y1 - y0;
  if (w <= 1 || h <= 1 || !view.displace) return;
  const src = ctx.getImageData(x0, y0, w, h).data;
  const out = ctx.createImageData(w, h);
  const o = out.data;
  const { data: d, meanR, meanG } = view.displace;
  const k = amount / 128;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const di = ((y0 + y) * S + (x0 + x)) * 4;
      const sx = x + (d[di] - meanR) * k, sy = y + (d[di + 1] - meanG) * k;
      const fx = Math.floor(sx), fy = Math.floor(sy);
      if (fx < 0 || fy < 0 || fx >= w - 1 || fy >= h - 1) continue;
      const ax = sx - fx, ay = sy - fy;
      const i00 = (fy * w + fx) * 4, i10 = i00 + 4, i01 = i00 + w * 4, i11 = i01 + 4;
      // bilinear, weighted by alpha so edges don't pick up dark fringes
      const w00 = (1 - ax) * (1 - ay) * src[i00 + 3], w10 = ax * (1 - ay) * src[i10 + 3];
      const w01 = (1 - ax) * ay * src[i01 + 3], w11 = ax * ay * src[i11 + 3];
      const a = w00 + w10 + w01 + w11;
      if (a <= 0) continue;
      const t = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) o[t + c] = (src[i00 + c] * w00 + src[i10 + c] * w10 + src[i01 + c] * w01 + src[i11 + c] * w11) / a;
      o[t + 3] = a;
    }
  }
  ctx.putImageData(out, x0, y0);
}

// Turns every color in the art around the color wheel together (HSL, so
// lightness and saturation stay put: a dark red becomes a dark green).
function rotateHue(ctx: CanvasRenderingContext2D, box: Box, S: number, deg: number) {
  const x0 = Math.max(0, Math.floor(box.x)), y0 = Math.max(0, Math.floor(box.y));
  const w = Math.min(S, Math.ceil(box.x + box.w)) - x0, h = Math.min(S, Math.ceil(box.y + box.h)) - y0;
  if (w <= 0 || h <= 0) return;
  const id = ctx.getImageData(x0, y0, w, h), p = id.data;
  const turn = (((deg % 360) + 360) % 360) / 360;
  const toRgb = (pp: number, q: number, t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    return t < 1 / 6 ? pp + (q - pp) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? pp + (q - pp) * (2 / 3 - t) * 6 : pp;
  };
  for (let i = 0; i < p.length; i += 4) {
    if (!p[i + 3]) continue;
    const r = p[i] / 255, g = p[i + 1] / 255, b = p[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (d < 1e-4) continue;                       // greys, black, white: no hue to turn
    const l = (mx + mn) / 2, sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    let hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hh = hh / 6 + turn; if (hh >= 1) hh -= 1;
    const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, pp = 2 * l - q;
    p[i] = toRgb(pp, q, hh + 1 / 3) * 255; p[i + 1] = toRgb(pp, q, hh) * 255; p[i + 2] = toRgb(pp, q, hh - 1 / 3) * 255;
  }
  ctx.putImageData(id, x0, y0);
}

function artCanvas(view: LoadedView, art: ArtLayer, warpAmount: number) {
  const S = view.spec.size;
  const c = makeCanvas(S, S);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  const b = artBox(art);
  ctx.drawImage(art.src, b.x, b.y, b.w, b.h);
  if (art.ink !== "original") {
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = art.ink;
    ctx.fillRect(0, 0, S, S);
    ctx.globalCompositeOperation = "source-over";
  } else if (art.hue) rotateHue(ctx, b, S, art.hue);
  if (warpAmount > 0) warp(ctx, view, b, warpAmount);
  return c;
}

// One garment view on a transparent canvas.
export function renderView(view: LoadedView, o: { shirtColor: string; art: ArtLayer | null; warp: number; sheen?: number }) {
  const S = view.spec.size;
  const c = makeCanvas(S, S);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = o.shirtColor;
  ctx.fillRect(0, 0, S, S);
  if (o.art) {
    ctx.globalCompositeOperation = o.art.look === "soft" ? "multiply" : "source-over";
    ctx.globalAlpha = o.art.opacity;
    ctx.drawImage(artCanvas(view, o.art, o.warp), 0, 0);
    ctx.globalAlpha = 1;
  }
  // shading sits over shirt AND art, so the print picks up the wrinkles
  ctx.globalCompositeOperation = "multiply";
  ctx.drawImage(view.shadows, 0, 0);
  ctx.globalCompositeOperation = "screen";
  ctx.globalAlpha = o.sheen ?? view.spec.sheen;
  ctx.drawImage(view.highlights, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(view.mask, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  return c;
}

function fill(ctx: CanvasRenderingContext2D, size: number, bg: string | null) {
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, size, size); }
}

export function composeSingle(garment: HTMLCanvasElement, bg: string | null) {
  const c = makeCanvas(garment.width, garment.height);
  const ctx = c.getContext("2d")!;
  fill(ctx, c.width, bg);
  ctx.drawImage(garment, 0, 0);
  return c;
}

// The merch-store pair: `lead` lower-left in front, `rear` upper-right behind.
// Where the two shirts sit in the front + back picture, as template → picture:
// picture = o + template * k. The screen uses it to drag art on either shirt.
export function staggerSpots(size: number, garment: Box, scale = 0.7) {
  const w = garment.w * scale, h = garment.h * scale, p = size * 0.045;
  const at = (x: number, y: number) => ({ x, y, ox: x - garment.x * scale, oy: y - garment.y * scale, k: scale });
  return { w, h, lead: at(p, size - p - h), rear: at(size - p - w, p) };
}

export function composeStagger(lead: HTMLCanvasElement, rear: HTMLCanvasElement, garment: Box, bg: string | null, scale = 0.7) {
  const size = lead.width;
  const c = makeCanvas(size, size);
  const ctx = c.getContext("2d")!;
  fill(ctx, size, bg);
  const spots = staggerSpots(size, garment, scale), { w, h } = spots;
  const draw = (img: HTMLCanvasElement, x: number, y: number) => ctx.drawImage(img, garment.x, garment.y, garment.w, garment.h, x, y, w, h);
  draw(rear, spots.rear.x, spots.rear.y);
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.18)";
  ctx.shadowBlur = size * 0.015;
  ctx.shadowOffsetY = size * 0.004;
  draw(lead, spots.lead.x, spots.lead.y);
  ctx.restore();
  return c;
}
