// PSD LAYER TREE, read from the head of the file only (Dec 14 2026).
//
// "Pull from PSDs" needs the layer GROUPS (Front, Back, Tag…) and how many
// layers each holds, nothing else. It used to download the whole PSD into the
// browser and decode it with ag-psd, which (1) refuses CMYK files outright
// (FOG's Echelon Screamer, HPD-2612-027, failed silently) and (2) pulled a
// 300MB print file to read a few hundred bytes of names. The layer records sit
// before any pixel data, so a ranged read of the first few MB is enough, and
// the color mode never matters.
//
// Format (Adobe PSD/PSB spec): header 26B · color mode data · image resources ·
// layer & mask info → layer info → layer records (bottom-most first) → channel
// image data (never read). Groups are bracketed by section-divider records
// ('lsct'): type 3 = the hidden end marker (seen FIRST, bottom-up), 1/2 = the
// folder itself (open/closed), carrying the group's name.

import { getAccessToken } from "@/lib/drive-auth";

export type PsdNode = { name: string; children?: PsdNode[] };

class NeedMore extends Error { constructor(public bytes: number) { super("need more"); } }

// PSB uses 8-byte lengths for these additional-info keys.
const PSB_LONG_KEYS = new Set(["LMsk", "Lr16", "Lr32", "Layr", "Mt16", "Mt32", "Mtrn", "Alph", "FMsk", "lnk2", "FEid", "FXid", "PxSD"]);

/** Parse the top-level layer tree (top-most first, like the Layers panel). */
export function parsePsdLayerTree(buf: Uint8Array): PsdNode[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 0;
  const need = (n: number) => { if (p + n > buf.byteLength) throw new NeedMore(p + n); };
  const u8 = () => { need(1); return dv.getUint8(p++); };
  const u16 = () => { need(2); const v = dv.getUint16(p); p += 2; return v; };
  const i16 = () => { need(2); const v = dv.getInt16(p); p += 2; return v; };
  const u32 = () => { need(4); const v = dv.getUint32(p); p += 4; return v; };
  const u64 = () => { const hi = u32(), lo = u32(); return hi * 2 ** 32 + lo; };
  // NB never `p += u32()`: the old p is read before u32() advances it.
  const str = (n: number) => { need(n); let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(buf[p + i]); p += n; return s; };

  if (str(4) !== "8BPS") throw new Error("Not a PSD file");
  const version = u16();
  if (version !== 1 && version !== 2) throw new Error(`Unknown PSD version ${version}`);
  const psb = version === 2;
  const len = () => (psb ? u64() : u32());
  p += 6 + 2 + 4 + 4 + 2 + 2;                 // reserved, channels, h, w, depth, mode
  { const n = u32(); p += n; }                                 // color mode data
  { const n = u32(); p += n; }                                 // image resources
  const lmLen = len();
  if (!lmLen) return [];
  const lmEnd = p + lmLen;
  const liLen = len();
  const flat: { name: string; divider: number }[] = [];
  if (liLen) readRecords();
  else {
    // 16/32-bit documents leave layer info empty and keep the layers in an
    // additional-info block ('Lr16' / 'Lr32' / 'Layr') after the global mask.
    { const n = u32(); p += n; }                               // global layer mask info
    while (p + 12 <= lmEnd) {
      const sig = str(4);
      if (sig !== "8BIM" && sig !== "8B64") break;
      const key = str(4);
      const dlen = psb && PSB_LONG_KEYS.has(key) ? u64() : u32();
      const start = p;
      if (key === "Lr16" || key === "Lr32" || key === "Layr") { readRecords(); break; }
      p = start + dlen + (dlen % 2 ? 1 : 0);  // blocks pad to even (4 in some writers)
      if (p > lmEnd) break;
    }
  }

  function readRecords() {
  const count = Math.abs(i16());
  for (let i = 0; i < count; i++) {
    p += 16;                                  // rect
    const nCh = u16();
    p += nCh * (2 + (psb ? 8 : 4));           // channel info
    p += 4 + 4 + 4;                           // '8BIM', blend key, opacity/clip/flags/filler
    const extraLen = u32();
    const extraEnd = p + extraLen;
    need(extraLen);
    { const n = u32(); p += n; }                               // layer mask data
    { const n = u32(); p += n; }                               // blending ranges
    const nl = u8();
    let name = str(nl);
    p += (4 - ((nl + 1) % 4)) % 4;            // pascal string padded to 4
    let divider = 0;
    while (p + 12 <= extraEnd) {
      const sig = str(4);
      if (sig !== "8BIM" && sig !== "8B64") break;
      const key = str(4);
      const dlen = psb && PSB_LONG_KEYS.has(key) ? u64() : u32();
      const start = p;
      if (key === "luni") {
        const n = u32(); need(n * 2);
        let s = ""; for (let k = 0; k < n; k++) s += String.fromCharCode(dv.getUint16(p + k * 2));
        name = s.replace(/\u0000+$/, "") || name;
      } else if (key === "lsct" || key === "lsdk") {
        divider = u32();
      }
      p = start + dlen;
    }
    p = extraEnd;
    flat.push({ name, divider });
  }
  }

  // Records run bottom → top. An end marker (3) opens a group (we meet it
  // first); the folder record (1/2) closes it and names it.
  const root: PsdNode[] = [];
  const stack: PsdNode[][] = [root];
  for (const r of flat) {
    if (r.divider === 3) { stack.push([]); continue; }
    if (r.divider === 1 || r.divider === 2) {
      const kids = stack.length > 1 ? stack.pop()! : [];
      stack[stack.length - 1].push({ name: r.name, children: kids.reverse() });
      continue;
    }
    stack[stack.length - 1].push({ name: r.name });
  }
  return root.reverse();
}

/** The layer tree of a Drive PSD, reading only as many bytes as it needs. */
export async function driveFileLayerTree(driveFileId: string): Promise<PsdNode[]> {
  const token = await getAccessToken();
  let want = 4 * 1024 * 1024;
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${driveFileId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}`, Range: `bytes=0-${want - 1}` },
    });
    if (!r.ok && r.status !== 206) throw new Error(`Drive ${r.status}`);
    const buf = new Uint8Array(await r.arrayBuffer());
    try { return parsePsdLayerTree(buf); }
    catch (e) {
      if (!(e instanceof NeedMore)) throw e;
      if (buf.byteLength < want) throw new Error("PSD ended early");   // whole file read, still short
      want = Math.max(e.bytes + 1024 * 1024, want * 2);
    }
  }
  throw new Error("PSD layer section too large to read");
}
