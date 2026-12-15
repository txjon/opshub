// PSD → proof print info, SERVER side (Dec 14 2026).
//
// The proof editor's "pull from PSD" downloaded the whole PSD into the browser
// and decoded it with ag-psd, which (a) refuses CMYK documents and (b) cannot
// decode 16-bit CMYK layers. FOG's Echelon Screamer (CMYK, 16-bit, 303MB)
// failed silently. Here:
//   - only the head of the file is read (header → end of the layer section,
//     ~15MB for that file); the flattened composite is never touched
//   - ag-psd parses the layer tree with useRawData (no pixel decode, so no
//     color-mode limits), CMYK admitted to its mode list
//   - each layer's color is sampled from its raw channels here, any mode and
//     bit depth, then the SAME extractor the browser uses builds the info
//     (lib/mockup-client extractPrintInfoFromPsd with pluggable pixel access).

// ONE module instance for everything: "ag-psd" resolves to dist-es (ESM)
// under the Next bundler while "ag-psd/dist/psdReader" is the CJS copy, so
// admitting CMYK on one and reading with the other did nothing (worked in a
// tsx test, 422'd in the app). Read through psdReader's own readPsd.
import * as psdReader from "ag-psd/dist/psdReader";
import { extractPrintInfoFromPsd } from "@/lib/mockup-client";
import { getAccessToken } from "@/lib/drive-auth";

const MODE_GRAY = 1, MODE_RGB = 3, MODE_CMYK = 4;

// ag-psd only gates CMYK at the door; with useRawData it never decodes pixels,
// so admitting the mode is safe for parsing.
const modes: number[] = (psdReader as any).supportedColorModes;
if (Array.isArray(modes) && !modes.includes(MODE_CMYK)) modes.push(MODE_CMYK);

async function driveRange(id: string, token: string, from: number, to: number): Promise<Uint8Array> {
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, {
    headers: { Authorization: `Bearer ${token}`, Range: `bytes=${from}-${to}` },
  });
  if (!r.ok && r.status !== 206) throw new Error(`Drive ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/** Bytes from the start of the PSD through the end of its layer section. */
export async function psdHead(driveFileId: string): Promise<Uint8Array> {
  const token = await getAccessToken();
  let probe = await driveRange(driveFileId, token, 0, 4 * 1024 * 1024 - 1);
  for (let attempt = 0; attempt < 3; attempt++) {
    const dv = new DataView(probe.buffer, probe.byteOffset, probe.byteLength);
    if (probe.byteLength < 30 || String.fromCharCode(...probe.subarray(0, 4)) !== "8BPS") throw new Error("Not a PSD file");
    const psb = dv.getUint16(4) === 2;
    let p = 26;
    const at = (n: number) => { if (p + n > probe.byteLength) throw new RangeError(String(p + n)); };
    try {
      at(4); p += 4 + dv.getUint32(p);          // color mode data
      at(4); p += 4 + dv.getUint32(p);          // image resources
      at(psb ? 8 : 4);
      const lm = psb ? dv.getUint32(p) * 2 ** 32 + dv.getUint32(p + 4) : dv.getUint32(p);
      const end = p + (psb ? 8 : 4) + lm;
      return end <= probe.byteLength ? probe.subarray(0, end) : await driveRange(driveFileId, token, 0, end - 1);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      probe = await driveRange(driveFileId, token, 0, Number(e.message) + 1024 * 1024);
    }
  }
  throw new Error("PSD header too large to read");
}

type RawCh = { id: number; compression: number; data?: Uint8Array };

// One channel → a flat array of w*h samples (Uint8 / Uint16 / Float32).
function decodeChannel(ch: RawCh, w: number, h: number, bits: number, large: boolean): ArrayLike<number> | null {
  if (!ch?.data) return null;
  const px: any = (psdReader as any).createImageDataBitDepth(w, h, bits, 1);
  const d = ch.data;
  if (ch.compression === 0) {
    if (bits === 8) px.data.set(d.subarray(0, w * h));
    else if (bits === 16) { const dv = new DataView(d.buffer, d.byteOffset, d.byteLength); for (let i = 0; i < w * h && i * 2 + 1 < d.byteLength; i++) px.data[i] = dv.getUint16(i * 2); }
    else { const dv = new DataView(d.buffer, d.byteOffset, d.byteLength); for (let i = 0; i < w * h && i * 4 + 3 < d.byteLength; i++) px.data[i] = dv.getFloat32(i * 4); }
  } else if (ch.compression === 1) {
    (psdReader as any).readDataRLE((psdReader as any).createReader(d.buffer, d.byteOffset, d.byteLength), px, w, h, bits, 1, [0], large);
  } else if (ch.compression === 2 || ch.compression === 3) {
    (psdReader as any).readDataZip(d, px, w, h, bits, 1, 0, ch.compression === 3);
  } else return null;
  return px.data;
}

const to8 = (v: number, bits: number) => bits === 8 ? v : bits === 16 ? v / 257 : Math.max(0, Math.min(255, v * 255));
const hex2 = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");

/** Average color of a layer's opaque pixels, like the browser's sampleLayerColor. */
function sampleRaw(layer: any, mode: number, bits: number, large: boolean): string {
  const raw = layer.rawData;
  const w = (layer.right || 0) - (layer.left || 0), h = (layer.bottom || 0) - (layer.top || 0);
  if (!raw || w <= 0 || h <= 0) return "#888888";
  const byId = new Map<number, RawCh>((raw.channels || []).map((c: RawCh) => [c.id, c]));
  const ids = mode === MODE_CMYK ? [0, 1, 2, 3] : mode === MODE_GRAY ? [0] : [0, 1, 2];
  const chans = ids.map(id => decodeChannel(byId.get(id)!, w, h, bits, large));
  if (chans.some(c => !c)) return "#888888";
  const alpha = decodeChannel(byId.get(-1)!, w, h, bits, large);
  const n = w * h;
  const sums = ids.map(() => 0);
  let count = 0;
  // Every 10th pixel, opaque only (the browser's stride/threshold).
  for (let i = 0; i < n; i += 10) {
    if (alpha && to8(alpha[i], bits) <= 128) continue;
    for (let k = 0; k < ids.length; k++) sums[k] += to8(chans[k]![i], bits);
    count++;
  }
  if (!count) return "#888888";
  const v = sums.map(s => s / count);
  if (mode === MODE_CMYK) {
    // PSD stores CMYK inverted (255 = no ink); same mapping as ag-psd's cmykToRgb.
    const [c, m, y, k] = v;
    return "#" + hex2((c * k) / 255) + hex2((m * k) / 255) + hex2((y * k) / 255);
  }
  if (mode === MODE_GRAY) return "#" + hex2(v[0]) + hex2(v[0]) + hex2(v[0]);
  return "#" + hex2(v[0]) + hex2(v[1]) + hex2(v[2]);
}

/** The proof's per-location print info for a Drive PSD (any mode / depth). */
export async function psdPrintInfo(driveFileId: string, opts: { keepHiddenLocations?: boolean } = {}) {
  const head = await psdHead(driveFileId);
  const R: any = psdReader;
  const psd: any = R.readPsd(R.createReader(head.buffer, head.byteOffset, head.byteLength), { skipCompositeImageData: true, skipThumbnail: true, useRawData: true });
  const mode = psd.colorMode ?? MODE_RGB, bits = psd.bitsPerChannel || 8;
  const large = head.byteLength > 4 && new DataView(head.buffer, head.byteOffset).getUint16(4) === 2;
  if (![MODE_GRAY, MODE_RGB, MODE_CMYK].includes(mode)) throw new Error(`Unsupported PSD color mode (${mode})`);
  return extractPrintInfoFromPsd(psd, {
    keepHiddenLocations: !!opts.keepHiddenLocations,
    hasPixels: (layer: any) => ((layer.right || 0) - (layer.left || 0)) > 0 && ((layer.bottom || 0) - (layer.top || 0)) > 0
      && (layer.rawData?.channels || []).some((c: RawCh) => c.id >= 0 && c.data && c.data.byteLength > 2),
    sampleColor: (layer: any) => sampleRaw(layer, mode, bits, large),
  });
}
