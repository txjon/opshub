"use client";
import { useEffect, useState } from "react";
import { H, primaryBtn, ghostBtn, inp, lbl, tag, fmtStamp } from "@/lib/studio-theme";

// PLANNERS — design's home (Dec 5 2026, Jon: "every time I go to do work on
// an open thing, I go straight to the planner for that client"). One row per
// client saying what's waiting there (lib/planner-waiting), busiest first;
// tap it and you're on that Planner. Rides the /studio grant. The old Studio
// (designer lane, pre-Planner designs) stays one link away until it retires.
export default function LineSheetsPage() {
  const [sheets, setSheets] = useState<any[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [archived, setArchived] = useState(false);   // mig 211: archived sheets only, on demand
  useEffect(() => {
    setSheets([]);
    fetch(`/api/studio/line-sheets${archived ? "?archived=1" : ""}`).then(r => r.json()).then(j => setSheets(j.sheets || [])).catch(() => {});
  }, [archived]);
  return (
    <div style={{ maxWidth: 1240, margin: "0 auto", padding: "26px 20px 90px", background: H.ink, minHeight: "100vh", color: H.text, fontFamily: H.font }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap", margin: "6px 0 26px" }}>
        <h1 style={{ fontSize: "clamp(34px,5vw,60px)", fontWeight: 900, lineHeight: 0.98, letterSpacing: "-0.02em", textTransform: "uppercase", margin: 0 }}>Planners.</h1>
        <button onClick={() => setShowNew(true)} style={{ ...primaryBtn, padding: "12px 22px" }}>+ New planner</button>
        <a href="/studio" title="The designer lane and designs from before the Planner" style={{ marginLeft: "auto", fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: H.faint, textDecoration: "none" }}>Old studio</a>
        <button onClick={() => setArchived(a => !a)} style={ghostBtn}>{archived ? "‹ Active planners" : "Show archived"}</button>
      </div>
      {archived && <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.14em", textTransform: "uppercase", color: H.faint, marginBottom: 12 }}>Archived · open one to unarchive</div>}
      {archived && sheets.length === 0 && <div style={{ color: H.faint, fontSize: 13 }}>No archived planners.</div>}
      {!archived && sheets.length === 0 && <div style={{ color: H.faint, fontSize: 13 }}>Nothing yet. A planner is a client&rsquo;s board of designs, presented like a webstore: they say As is, Change or Pass on each, then pull what&rsquo;s As is into a release.</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 14 }}>
        {[...sheets].sort((a, b) => Number(!!b.waiting?.busy) - Number(!!a.waiting?.busy)).map(s => {
          const w = s.waiting;
          const lines = w ? waitingLines(w) : [];
          return (
            <a key={s.id} href={`/studio/line-sheets/${s.id}`} style={{ background: H.panel, border: `1px solid ${w?.busy ? "rgba(244,178,43,.45)" : H.line}`, borderRadius: 14, padding: "16px 18px", color: H.text, textDecoration: "none", display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline" }}>
                <span style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em" }}>{s.client_name}</span>
                <span style={{ fontFamily: H.mono, fontSize: 10.5, color: H.faint }}>{fmtStamp(s.updated_at)}</span>
              </div>
              {archived ? null : lines.length ? (
                <div style={{ display: "grid", gap: 5 }}>
                  {lines.map((l, k) => <div key={k} style={{ fontSize: 12.5, color: l.color, lineHeight: 1.35 }}>{l.text}</div>)}
                </div>
              ) : <div style={{ fontSize: 12.5, color: H.faint }}>Nothing waiting</div>}
              <div style={{ fontSize: 10.5, color: H.faint, display: "flex", gap: 12, marginTop: "auto" }}>
                <span>{s._counts.items} on the board</span>
                {s.current_version ? <span>v{s.current_version} live</span> : <span style={{ color: H.amber }}>Not published</span>}
              </div>
            </a>
          );
        })}
      </div>
      {showNew && <NewSheet onClose={() => setShowNew(false)} onCreated={(id: string) => { window.location.href = `/studio/line-sheets/${id}`; }} />}
    </div>
  );
}

// what's waiting, most urgent first: amber = HPD's move, green = ready to go, faint = in someone else's hands
const n = (k: number, one: string, many = one + "s") => `${k} ${k === 1 ? one : many}`;
function waitingLines(w: any): { text: string; color: string }[] {
  const out: { text: string; color: string }[] = [];
  const f = w.fromClient;
  const moves = [f.shares && n(f.shares, "share"), f.notes && n(f.notes, "note"), f.answers && n(f.answers, "answer"), f.releases && n(f.releases, "release change")].filter(Boolean);
  if (moves.length) out.push({ text: `New from the client: ${moves.join(" · ")}`, color: H.amber });
  if (w.designer.unread) out.push({ text: `Designer: ${n(w.designer.unread, "order")} with something new`, color: H.amber });
  for (const t of w.changed) out.push({ text: `${t} changed since Final`, color: H.amber });
  if (w.revisions) out.push({ text: n(w.revisions, "revision") + " to make", color: H.amber });
  if (w.noSizes) out.push({ text: `${n(w.noSizes, "release line")} without sizes`, color: H.amber });
  if (w.toOrder) out.push({ text: `${w.toOrder} As is, not in a release or order`, color: H.green });
  if (w.designer.out) out.push({ text: `${n(w.designer.out, "order")} with the designer`, color: H.faint });
  return out;
}

function NewSheet({ onClose, onCreated }: any) {
  const [q, setQ] = useState(""); const [results, setResults] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(async () => {
      const r = await fetch(`/api/lab/real-clients?q=${encodeURIComponent(q.trim())}`).then(x => x.json()).catch(() => ({}));
      setResults(r.clients || []);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  // one tap: the planner is the client's, so picking the client is all there is
  async function go(client: any) {
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/studio/line-sheets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientId: client.id }) }).then(x => x.json());
      if (r.sheetId) { onCreated(r.sheetId); return; }   // already has one: open it
      if (r.error) { setErr(r.error); return; }
      onCreated(r.sheet.id);
    } catch { setErr("Couldn't start it. Try again."); }
    finally { setBusy(false); }
  }
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 210, background: "rgba(0,0,0,.7)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "48px 16px", overflowY: "auto" }}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#161616", border: `1px solid ${H.line}`, borderRadius: 18, width: "100%", maxWidth: 440, padding: "20px 22px", color: H.text, fontFamily: H.font }}>
        <div style={{ fontSize: 15, fontWeight: 900, textTransform: "uppercase", marginBottom: 14 }}>New planner</div>
        <label style={lbl}>Whose?</label>
        <input value={q} onChange={e => setQ(e.target.value)} autoFocus placeholder="Search clients…" style={inp} />
        {results.map((c: any) => (
          <button key={c.id} disabled={busy} onClick={() => go(c)} style={{ display: "block", width: "100%", textAlign: "left", background: H.surface, border: `1px solid ${H.line2}`, borderRadius: 9, padding: "9px 12px", marginTop: 6, cursor: "pointer", fontFamily: H.font, color: H.text, fontSize: 12.5, fontWeight: 800, textTransform: "uppercase" }}>{c.name}</button>
        ))}
        {busy && <div style={{ color: H.faint, fontSize: 12, marginTop: 8 }}>Starting…</div>}
        {err && <div style={{ color: H.red, fontSize: 12, marginTop: 8 }}>{err}</div>}
      </div>
    </div>
  );
}
