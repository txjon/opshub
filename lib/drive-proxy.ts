// Shared Google Drive file proxy — streams a file's bytes (or its Drive
// thumbnail) through our own server using the service account, so the raw
// Drive link is never exposed. Used by /api/files/thumbnail (internal, authed
// surfaces) AND the token-scoped art-request download route (public gallery).
// One source of truth for the proxy behavior.
import { getAccessToken } from "@/lib/drive-auth";

// Mimes a browser can render directly via <img> / <iframe>. Anything outside
// this list (AI, PSD, EPS, TIFF, raw, etc.) gets served as Drive's
// pre-rendered thumbnail PNG instead of the raw bytes.
function isBrowserRenderable(mime: string): boolean {
  if (!mime) return false;
  if (mime.startsWith("image/")) {
    if (mime === "image/x-photoshop" || mime === "image/vnd.adobe.photoshop") return false;
    if (mime === "image/tiff" || mime === "image/x-tiff") return false;
    return true;
  }
  if (mime === "application/pdf") return true;
  return false;
}

export type DriveProxyOpts = {
  thumb?: boolean;   // return Drive's pre-generated thumbnail (small, fast)
  download?: boolean; // force full-file download (Content-Disposition: attachment)
  size?: number;      // thumbnail size hint (longest edge, capped 1600)
};

// Drive's thumbnail for a transparent image is a JPEG with the clear areas
// BLACK (line sheet mockups, Nov 2026). For alpha-capable images we build the
// preview ourselves from the original, flattened onto white. Null = fall back
// to Drive's thumbnail (too big, fetch failed, decode failed).
const ALPHA_MIMES = new Set(["image/png", "image/webp", "image/gif"]);
const MAX_ALPHA_SOURCE = 40 * 1024 * 1024;
async function whiteBackedThumb(fileId: string, token: string, size: number, knownBytes?: number): Promise<Buffer | null> {
  // Drive's metadata size, checked BEFORE downloading: alt=media omits
  // content-length on some files, which would buffer the whole thing first.
  if (Number(knownBytes) > MAX_ALPHA_SOURCE) return null;
  try {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { res.body?.cancel().catch(() => {}); return null; }
    const len = Number(res.headers.get("content-length") || 0);
    if (len > MAX_ALPHA_SOURCE) { res.body?.cancel().catch(() => {}); return null; }
    const src = Buffer.from(await res.arrayBuffer());
    if (src.length > MAX_ALPHA_SOURCE) return null;
    const sharp = (await import("sharp")).default;
    return await sharp(src, { animated: false })
      .resize(size, size, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    return null;
  }
}

// Returns a Response streaming the requested Drive file. Callers own auth /
// authorization BEFORE calling this — it always serves whatever fileId it's
// given via the service account.
// Photoshop's embedded preview: image resource 1036 (format 1 = JPEG, after a
// 28-byte header). Lives in the image-resources block near the start of the
// file, so only a ranged head read is needed. Null when absent.
async function psdEmbeddedThumb(fileId: string, token: string): Promise<Buffer | null> {
  const range = async (to: number) => {
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, { headers: { Authorization: `Bearer ${token}`, Range: `bytes=0-${to}` } });
    return r.ok || r.status === 206 ? Buffer.from(await r.arrayBuffer()) : null;
  };
  let b = await range(1024 * 1024 - 1);
  if (!b || b.length < 34 || b.toString("latin1", 0, 4) !== "8BPS") return null;
  let p = 26;
  p += 4 + b.readUInt32BE(p);                       // color mode data
  const irLen = b.readUInt32BE(p); p += 4;
  const end = p + irLen;
  if (end > b.length) { b = await range(Math.min(end, 32 * 1024 * 1024)); if (!b || end > b.length) return null; }
  while (p + 12 <= end) {
    if (b.toString("latin1", p, p + 4) !== "8BIM") return null;
    const id = b.readUInt16BE(p + 4); p += 6;
    const nl = b[p]; p += 1 + nl; if ((nl + 1) % 2) p++;  // pascal name, padded even
    const len = b.readUInt32BE(p); p += 4;
    if (id === 1036 && len > 28 && b.readUInt32BE(p) === 1) return b.subarray(p + 28, p + len);
    p += len + (len % 2);
  }
  return null;
}

export async function proxyDriveFile(fileId: string, opts: DriveProxyOpts = {}): Promise<Response> {
  const useThumbnail = !!opts.thumb;
  const forceDownload = !!opts.download;
  const sizeHint = Math.min(Math.max(Math.floor(opts.size || 0) || 0, 0), 1600);

  const token = await getAccessToken();

  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?fields=name,mimeType,thumbnailLink,hasThumbnail,size`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const meta = metaRes.ok ? await metaRes.json() : null;
  const fileName = meta?.name || "file";
  const mimeType = meta?.mimeType || "image/jpeg";

  const mustUseThumbnail = !isBrowserRenderable(mimeType);
  const shouldServeThumbnail = !forceDownload && (useThumbnail || mustUseThumbnail) && meta?.thumbnailLink;

  if (shouldServeThumbnail && ALPHA_MIMES.has(mimeType)) {
    const own = await whiteBackedThumb(fileId, token, sizeHint || 220, meta?.size);
    if (own) {
      return new Response(new Uint8Array(own), {
        headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" },   // private: see below
      });
    }
  }
  if (shouldServeThumbnail) {
    let thumbUrl: string = meta.thumbnailLink;
    if (sizeHint > 0) {
      thumbUrl = thumbUrl.replace(/=s\d+(-c)?$/, `=s${sizeHint}`);
    }
    const thumbRes = await fetch(thumbUrl);
    if (thumbRes.ok) {
      const buf = Buffer.from(await thumbRes.arrayBuffer());
      return new Response(buf, {
        headers: {
          "Content-Type": thumbRes.headers.get("content-type") || "image/jpeg",
          // PRIVATE: these bytes are authorized per viewer (lib/file-access). A
          // shared CDN cache keyed on the URL alone would hand a cached image
          // to anyone and skip the check entirely (production review, Sep 2026).
          "Cache-Control": "private, max-age=86400",
        },
      });
    }
    // Fall through to the full file only when it's renderable — never hand a
    // browser a 78MB PSD because its thumbnail fetch hiccupped.
  }
  // Drive has no thumbnail for many layered PSDs (it often never makes one).
  // Photoshop embeds its own JPEG preview (image resource 1036) in the file
  // head, so read that with a ranged fetch instead of showing a broken tile
  // (Echelon Screamer, Dec 14 2026).
  if ((useThumbnail || mustUseThumbnail) && !forceDownload && /photoshop|\bpsd\b/i.test(mimeType + " " + fileName.split(".").pop())) {
    const jpg = await psdEmbeddedThumb(fileId, token).catch(() => null);
    if (jpg) return new Response(new Uint8Array(jpg), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" } });
  }
  // A THUMBNAIL was asked for and Drive has none (layered PSD, huge TIFF): say
  // so, small. Serving the raw file here blew Vercel's 4.5MB response cap and
  // took the designer page's PDF/ZIP down with it (Aug 26).
  if ((useThumbnail || mustUseThumbnail) && !forceDownload) {
    // no-store: a preview can appear later (Drive catches up, or the embedded
    // fallback ships), and a remembered miss kept the tile blank (Dec 14 2026).
    return new Response("No preview", { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok || !res.body) return new Response("Not found", { status: 404 });

  // STREAM the bytes through — never buffer. Buffering capped every download
  // at Vercel's 4.5MB function-response limit (print PSDs are 50MB+).
  const contentType = res.headers.get("content-type") || mimeType;
  // RFC 5987 filename encoding — Drive filenames can contain high-Unicode
  // chars (macOS screenshots use U+202F) that break a naked filename header.
  const asciiName = fileName.replace(/[^\x20-\x7E]/g, "_");
  const disposition = forceDownload ? "attachment" : "inline";
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Disposition": `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": forceDownload ? "no-store" : "private, max-age=3600",
  };
  const len = res.headers.get("content-length"); if (len) headers["Content-Length"] = len;
  return new Response(res.body, { headers });
}

// Metadata + a byte stream for one Drive file (the ZIP builder). Callers own
// authorization; this serves whatever id it's given.
export async function driveFileMeta(fileId: string): Promise<{ name: string; mimeType: string; size: number | null } | null> {
  const token = await getAccessToken();
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?fields=name,mimeType,size`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const m = await r.json().catch(() => null);
  return m ? { name: m.name || fileId, mimeType: m.mimeType || "application/octet-stream", size: m.size ? Number(m.size) : null } : null;
}
export async function driveFileStream(fileId: string): Promise<ReadableStream<Uint8Array> | null> {
  const token = await getAccessToken();
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
  return r.ok && r.body ? r.body : null;
}

/**
 * A Drive image as a `data:` URI, for documents rendered by the PDF browser.
 *
 * The PO and quote-request PDFs used to point their <img> tags straight at
 * lh3.googleusercontent.com, which only renders while the file is public to
 * the whole internet. The renderer is anonymous, so it cannot use OpsHub's own
 * file routes either. Inlining the bytes removes the dependency entirely:
 * the document carries its pictures, and stays correct once the archive is
 * closed.
 *
 * Returns null when Drive has no preview (a layered PSD sometimes), and the
 * caller simply omits the image.
 */
export async function driveImageDataUri(fileId: string, size = 300): Promise<string | null> {
  if (!fileId) return null;
  try {
    const token = await getAccessToken();
    const metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?fields=mimeType,thumbnailLink,hasThumbnail,size`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!metaRes.ok) return null;
    const meta = await metaRes.json();
    if (ALPHA_MIMES.has(meta?.mimeType)) {
      const own = await whiteBackedThumb(fileId, token, Math.min(Math.max(size, 32), 1600), meta?.size);
      if (own) return `data:image/jpeg;base64,${own.toString("base64")}`;
    }
    if (!meta?.thumbnailLink) return null;
    const url = String(meta.thumbnailLink).replace(/=s\d+(-c)?$/, `=s${Math.min(Math.max(size, 32), 1600)}`);
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const type = res.headers.get("content-type") || "image/jpeg";
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}
