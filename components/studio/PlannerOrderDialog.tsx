"use client";
// CREATE ORDER FOR SELECTED (Dec 3 2026; logic in lib/planner-order). One
// screen: for each picked card, name the product (that name carries through
// production and the web product), then untick the files that aren't going
// to production. The bottom line says exactly what happens, including any
// working files going to Drive's trash, and one button does it. Nothing here
// is decided twice: the page's ⋯ menu opens it, the server re-checks it.
import { useEffect, useState } from "react";
import { H, primaryBtn, ghostBtn, inp, lbl, tag } from "@/lib/studio-theme";
import FileThumb from "@/components/studio/FileThumb";
import { productFileNames, cleanName } from "@/lib/planner-order-names";

type DFile = { driveId: string; thumbId: string; name: string; face: boolean };
type DLine = { slotId: string; releaseId: string; release: string; sizes: string[] | null; retail: number | null };
type DCard = { id: string; itemNo: number | null; name: string; picture: string | null; line: DLine | null; blocked: string | null; folderId: string | null; files: DFile[]; othersUsingFolder: number };
const thumb = (id: string) => `/api/files/thumbnail?id=${encodeURIComponent(id)}&thumb=1&size=300`;
const s = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export function PlannerOrderDialog({ sheetId, cardIds, releaseId = null, clientName, onClose, onDone }: {
  sheetId: string; cardIds: string[]; clientName: string;
  releaseId?: string | null;   // started from a release's section: its lines win
  onClose: () => void; onDone: () => void;
}) {
  const [cards, setCards] = useState<DCard[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [off, setOff] = useState<Record<string, Set<string>>>({});   // card → unticked driveIds
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [made, setMade] = useState<{ jobId: string; jobNumber: string; trashed: number; warnings: string[] } | null>(null);

  useEffect(() => {
    fetch(`/api/studio/line-sheets/${sheetId}/order?cards=${cardIds.join(",")}${releaseId ? `&release=${releaseId}` : ""}`).then(r => r.json()).then(j => {
      if (j.error) { setErr(j.error); return; }
      setCards(j.cards);
      setNames(Object.fromEntries((j.cards as DCard[]).map(c => [c.id, c.name])));
      setOff({});
    }).catch(() => setErr("Couldn't load the cards"));
  }, [sheetId, cardIds, releaseId]);

  const ready = (cards || []).filter(c => !c.blocked);
  const left = (cards || []).filter(c => c.blocked);
  const picked = (c: DCard) => c.files.filter(f => !off[c.id]?.has(f.driveId));
  const toggle = (cid: string, driveId: string) => setOff(prev => {
    const next = new Set(prev[cid] || []);
    next.has(driveId) ? next.delete(driveId) : next.add(driveId);
    return { ...prev, [cid]: next };
  });
  // a folder's unticked files go only when no other card still uses it; two
  // picked cards from one folder keep what either of them ticked
  const trashN = (() => {
    const byFolder = new Map<string, { kept: Set<string>; all: DFile[]; held: boolean }>();
    for (const c of ready) {
      if (!c.folderId) continue;
      const f = byFolder.get(c.folderId) || { kept: new Set<string>(), all: [], held: false };
      picked(c).forEach(x => f.kept.add(x.driveId));
      c.files.filter(x => !x.face).forEach(x => { if (!f.all.some(y => y.driveId === x.driveId)) f.all.push(x); });
      f.held ||= c.othersUsingFolder > 0;
      byFolder.set(c.folderId, f);
    }
    let n = 0;
    byFolder.forEach(f => { if (!f.held) n += f.all.filter(x => !f.kept.has(x.driveId)).length; });
    return n;
  })();
  const fileN = ready.reduce((n, c) => n + picked(c).length, 0);
  const unnamed = ready.some(c => !cleanName(names[c.id] || ""));

  async function create() {
    setBusy(true); setErr("");
    try {
      const body = { cards: ready.map(c => ({ id: c.id, name: names[c.id] || "", files: picked(c).map(f => f.driveId) })), release: releaseId };
      const r = await fetch(`/api/studio/line-sheets/${sheetId}/order`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(x => x.json()).catch(() => ({ error: "Couldn't create the order" }));
      if (r.error) { setErr(r.error); return; }
      setMade({ jobId: r.jobId, jobNumber: r.jobNumber, trashed: r.trashed || 0, warnings: r.warnings || [] });
      onDone();
    } finally { setBusy(false); }
  }

  return (
    <div onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }} style={{ position: "fixed", inset: 0, zIndex: 300, background: "rgba(0,0,0,.8)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div style={{ background: "#161616", border: `1px solid ${H.line}`, borderRadius: 18, width: "100%", maxWidth: 680, maxHeight: "calc(100vh - 24px)", display: "flex", flexDirection: "column", fontFamily: H.font, color: H.text }}>
        <div style={{ padding: "18px 20px 12px" }}>
          <div style={tag(H.faint, 10)}>{clientName} · new order</div>
          <div style={{ fontSize: 17, fontWeight: 900, textTransform: "uppercase", marginTop: 4 }}>{made ? `${made.jobNumber} created` : "Create order"}</div>
        </div>

        <div style={{ overflowY: "auto", padding: "0 20px", flex: 1 }}>
          {made ? (
            <div style={{ fontSize: 13, lineHeight: 1.6, color: H.dim, paddingBottom: 14 }}>
              <div>{s(ready.length, "product")} on {made.jobNumber}, named and with {fileN === 1 ? "its file" : "their files"}. Quantities, blanks, pricing and proofs come next, on the order.</div>
              {made.trashed > 0 && <div>{s(made.trashed, "leftover working file")} went to Drive's trash (recoverable for 30 days).</div>}
              {made.warnings.map((w, i) => <div key={i} style={{ color: H.amber }}>{w}</div>)}
            </div>
          ) : !cards ? (
            <div style={{ fontSize: 12, color: err ? H.red : H.faint, padding: "20px 0" }}>{err || "Loading…"}</div>
          ) : (<>
            {left.length > 0 && (
              <div style={{ fontSize: 12, color: H.amber, lineHeight: 1.5, marginBottom: 12 }}>
                Left out: {left.map(c => c.blocked).join(" · ")}
              </div>
            )}
            {!ready.length && <div style={{ fontSize: 13, color: H.dim, paddingBottom: 14 }}>Nothing here can be ordered yet. Only As is cards go on an order.</div>}
            {ready.map(c => {
              const p = picked(c);
              const newNames = productFileNames(names[c.id] || "", p);
              const loose = c.files.filter(f => !f.face && off[c.id]?.has(f.driveId)).length;
              return (
                <div key={c.id} style={{ borderTop: `1px solid ${H.line2}`, padding: "14px 0" }}>
                  <label style={lbl}>Product name{c.itemNo != null ? ` · card #${String(c.itemNo).padStart(2, "0")}` : ""}</label>
                  <input value={names[c.id] || ""} onChange={e => setNames(n => ({ ...n, [c.id]: e.target.value }))} placeholder="e.g. Fantasy Hat"
                    style={{ ...inp, fontSize: 15, fontWeight: 700, borderColor: cleanName(names[c.id] || "") ? H.line : H.amber }} />
                  <div style={{ fontSize: 11, color: H.faint, marginTop: 5 }}>This name carries through production and the web product. The card and its files take it too{c.line ? `, and ${c.line.release} sells it under it` : ""}.</div>
                  {c.line && (
                    <div style={{ fontSize: 11.5, color: H.dim, marginTop: 8 }}>
                      From {c.line.release}: <span style={{ fontFamily: H.mono, color: c.line.sizes ? H.text : H.amber }}>{c.line.sizes ? c.line.sizes.join(" ") : "no sizes yet"}</span>
                      {" · "}<span style={{ color: c.line.retail != null ? H.text : H.amber }}>{c.line.retail != null ? `$${c.line.retail.toFixed(2)} retail` : "no retail yet"}</span>
                    </div>
                  )}
                  <div style={{ ...lbl, marginTop: 14 }}>Files for production · tap to leave one out</div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(104px, 1fr))", gap: 10 }}>
                    {c.files.map(f => {
                      const on = !off[c.id]?.has(f.driveId);
                      const k = p.findIndex(x => x.driveId === f.driveId);
                      return (
                        <button key={f.driveId} onClick={() => toggle(c.id, f.driveId)} aria-pressed={on} title={f.name}
                          style={{ display: "block", padding: 0, background: "none", border: "none", cursor: "pointer", textAlign: "left", minWidth: 0, fontFamily: H.font }}>
                          <span style={{ position: "relative", display: "block", aspectRatio: "1", borderRadius: 10, overflow: "hidden", background: "#f3f2ee", border: `2.5px solid ${on ? H.amber : "transparent"}`, opacity: on ? 1 : 0.4 }}>
                            <FileThumb src={thumb(f.thumbId)} name={f.name} fit="contain" />
                            {on && <span style={{ position: "absolute", top: 6, left: 6, width: 22, height: 22, borderRadius: 999, background: H.amber, color: H.ink, fontSize: 13, fontWeight: 900, display: "grid", placeItems: "center" }}>✓</span>}
                          </span>
                          <span style={{ display: "block", fontSize: 10, color: on ? H.text : H.faint, marginTop: 5, lineHeight: 1.35, wordBreak: "break-word", textDecoration: on ? "none" : "line-through" }}>{on ? newNames[k] : f.name}</span>
                          <span style={{ display: "block", ...tag(on ? H.dim : H.faint, 8.5), marginTop: 2 }}>{on ? (f.face ? "Mockup" : "Art") : "Left out"}</span>
                        </button>
                      );
                    })}
                  </div>
                  {c.othersUsingFolder > 0 && loose > 0 && (
                    <div style={{ fontSize: 11.5, color: H.dim, marginTop: 10 }}>{s(c.othersUsingFolder, "other card")} still {c.othersUsingFolder === 1 ? "uses" : "use"} this folder, so files left out stay in it.</div>
                  )}
                </div>
              );
            })}
          </>)}
        </div>

        <div style={{ borderTop: `1px solid ${H.line}`, padding: "14px 20px" }}>
          {!made && ready.length > 0 && (
            <div style={{ fontSize: 12.5, lineHeight: 1.5, marginBottom: 12 }}>
              <span>{s(ready.length, "product")} · {s(fileN, "file")} to the order.</span>
              {(() => { const rel = Array.from(new Set(ready.map(c => c.line?.release || ""))); return rel.length === 1 && rel[0] ? <span> It goes on {rel[0]}: sizes and retail carry over.</span> : null; })()}
              {trashN > 0 && <span style={{ color: H.red }}> {s(trashN, "other working file")} {trashN === 1 ? "goes" : "go"} to Drive's trash (recoverable for 30 days).</span>}
            </div>
          )}
          {err && cards && <div style={{ color: H.red, fontSize: 12, marginBottom: 10 }}>{err}</div>}
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            {made ? (<>
              <button onClick={onClose} style={{ ...ghostBtn, border: "none", color: H.faint }}>Done</button>
              <a href={`/jobs/${made.jobId}`} style={{ ...primaryBtn, marginLeft: "auto", padding: "12px 22px", textDecoration: "none" }}>Open {made.jobNumber} →</a>
            </>) : (<>
              <button disabled={busy} onClick={onClose} style={{ ...ghostBtn, border: "none", color: H.faint }}>Cancel</button>
              {ready.length > 0 && (
                <button disabled={busy || unnamed} onClick={create} title={unnamed ? "Name every product first" : undefined}
                  style={{ ...primaryBtn, marginLeft: "auto", padding: "12px 22px", opacity: busy || unnamed ? 0.5 : 1 }}>{busy ? "Creating…" : "Create order"}</button>
              )}
            </>)}
          </div>
        </div>
      </div>
    </div>
  );
}
