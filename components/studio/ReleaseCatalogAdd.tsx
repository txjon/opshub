"use client";
// ADD FROM THE CATALOG to a release (Dec 2026, Jon: the Jersey Pre-Order is
// a past jersey offered with 5 different back numbers; it doesn't start from
// or go through the Planner). Pick a piece the client has had made, then:
//   Run it back — the same piece again, ready to print (a re-run line)
//   Variants    — one name per line ("Jersey #7"); each is its own product
//                 with its own sizes, made from this piece with its art NOT
//                 approved (its own proof). What changes = the note.
// Seat-agnostic: the caller loads the pieces and sends the adds (HPD through
// /api/drops/[id]/slots, the client through his hub route).
import { useEffect, useState } from "react";
import { H, primaryBtn, ghostBtn, inp, lbl, tag } from "@/lib/studio-theme";

export type CatalogPiece = { id: string; name: string; thumbId: string | null; qty?: number | null; onRelease?: boolean };
const thumb = (id: string) => `/api/files/thumbnail?id=${encodeURIComponent(id)}&thumb=1&size=300`;

export function ReleaseCatalogAdd({ title, load, add, onClose, onDone }: {
  title: string;
  load: () => Promise<CatalogPiece[]>;
  add: (body: { itemId: string; rerun: true; name: string } | { variantOf: string; name: string; note: string | null }) => Promise<string | null>;   // error or null
  onClose: () => void;
  onDone: () => void;
}) {
  const [pieces, setPieces] = useState<CatalogPiece[] | null>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<CatalogPiece | null>(null);
  const [names, setNames] = useState("");
  const [backName, setBackName] = useState("");   // the name a run-it-back sells under
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { load().then(setPieces).catch(() => { setPieces([]); setErr("Couldn't load the catalog"); }); /* eslint-disable-next-line */ }, []);

  const list = (pieces || []).filter(p => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const variantNames = Array.from(new Set(names.split("\n").map(s => s.trim()).filter(Boolean)));

  async function runBack() {
    if (!pick) return;
    setBusy(true); setErr("");
    const e = await add({ itemId: pick.id, rerun: true, name: backName.trim() || pick.name });
    setBusy(false);
    if (e) setErr(e); else { onDone(); onClose(); }
  }
  async function addVariants() {
    if (!pick || !variantNames.length) return;
    setBusy(true); setErr("");
    const failed: string[] = [];
    for (const name of variantNames) {
      const e = await add({ variantOf: pick.id, name, note: note.trim() || null });
      if (e) failed.push(`${name}: ${e}`);
    }
    setBusy(false);
    onDone();
    if (failed.length) setErr(`${variantNames.length - failed.length} added. ${failed.join(" · ")}`); else onClose();
  }

  return (
    <div onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }} style={{ position: "fixed", inset: 0, zIndex: 300, background: "rgba(0,0,0,.8)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div style={{ background: "#161616", border: `1px solid ${H.line}`, borderRadius: 18, width: "100%", maxWidth: 640, maxHeight: "calc(100vh - 24px)", display: "flex", flexDirection: "column", fontFamily: H.font, color: H.text }}>
        <div style={{ padding: "18px 20px 10px" }}>
          <div style={tag(H.faint, 10)}>{title} · from the catalog</div>
          <div style={{ fontSize: 15, fontWeight: 900, textTransform: "uppercase", marginTop: 4 }}>{pick ? pick.name : "Pick a past piece"}</div>
        </div>
        <div style={{ overflowY: "auto", padding: "0 20px 14px", flex: 1 }}>
          {!pick ? (<>
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search the catalog" style={{ ...inp, marginBottom: 12 }} />
            {!pieces ? <div style={{ fontSize: 12, color: H.faint }}>Loading…</div>
              : !list.length ? <div style={{ fontSize: 12.5, color: H.dim }}>{pieces.length ? "Nothing matches." : "Nothing in the catalog yet. A piece shows here once it's been made."}</div>
              : <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: 10 }}>
                  {list.map(p => (
                    <button key={p.id} onClick={() => { setPick(p); setNames(""); setNote(""); setBackName(p.name); setErr(""); }} style={{ padding: 0, background: "none", border: "none", cursor: "pointer", textAlign: "left", color: H.text, fontFamily: H.font, minWidth: 0 }}>
                      <span style={{ display: "block", aspectRatio: "1", borderRadius: 10, overflow: "hidden", background: "#fff" }}>
                        {p.thumbId && <img src={thumb(p.thumbId)} alt="" referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />}
                      </span>
                      <span style={{ display: "block", fontSize: 10.5, fontWeight: 700, marginTop: 5, lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                      {p.onRelease ? <span style={{ display: "block", ...tag(H.green, 8.5), marginTop: 2 }}>On this release</span>
                        : p.qty ? <span style={{ display: "block", fontSize: 9.5, color: H.faint, fontFamily: H.mono }}>last run {p.qty.toLocaleString()}</span> : null}
                    </button>
                  ))}
                </div>}
          </>) : (<>
            <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
              <span style={{ width: 90, height: 90, borderRadius: 10, overflow: "hidden", background: "#fff", flex: "none" }}>
                {pick.thumbId && <img src={thumb(pick.thumbId)} alt="" referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />}
              </span>
              {pick.onRelease ? <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: H.dim, lineHeight: 1.5, paddingTop: 4 }}>Already run back on this release. Make more variants of it below.</div> : <div style={{ flex: 1, minWidth: 0 }}>
                <label style={lbl}>Run it back as</label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input value={backName} onChange={e => setBackName(e.target.value)} placeholder={pick.name} style={{ ...inp, flex: 1, minWidth: 0 }} />
                  <button disabled={busy} onClick={runBack} style={{ ...ghostBtn, flex: "none", padding: "0 16px" }}>Run it back</button>
                </div>
                <div style={{ fontSize: 11, color: H.faint, marginTop: 6 }}>The same piece and its approved art, ready to print. Or make variants of it below.</div>
              </div>}
            </div>
            <label style={{ ...lbl, marginTop: 16 }}>Variants · one name per line</label>
            <textarea value={names} onChange={e => setNames(e.target.value)} rows={5} placeholder={`${pick.name} #1\n${pick.name} #7\n${pick.name} #23`} style={{ ...inp, resize: "vertical", fontFamily: H.font }} />
            <div style={{ fontSize: 11, color: H.faint, marginTop: 5 }}>Each is its own product with its own sizes. Name them as they'll read in the store: sales match by name.</div>
            <label style={{ ...lbl, marginTop: 12 }}>What changes <span style={{ color: H.faint }}>(optional)</span></label>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. back number" style={inp} />
            <div style={{ fontSize: 11, color: H.faint, marginTop: 5 }}>Made from this piece; each gets its own proof on the order.</div>
          </>)}
        </div>
        <div style={{ borderTop: `1px solid ${H.line}`, padding: "12px 20px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          {err && <span style={{ color: H.red, fontSize: 12, flexBasis: "100%" }}>{err}</span>}
          <button disabled={busy} onClick={pick ? () => setPick(null) : onClose} style={{ ...ghostBtn, border: "none", color: H.faint }}>{pick ? "← Back" : "Cancel"}</button>
          {pick && <button disabled={busy || !variantNames.length} onClick={addVariants}
            style={{ ...primaryBtn, marginLeft: "auto", padding: "12px 22px", opacity: variantNames.length ? 1 : 0.5 }}>{busy ? "Adding…" : variantNames.length ? `Add ${variantNames.length} variant${variantNames.length === 1 ? "" : "s"}` : "Add variants"}</button>}
        </div>
      </div>
    </div>
  );
}
