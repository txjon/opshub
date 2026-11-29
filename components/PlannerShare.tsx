"use client";
// SHARE SOMETHING → THE PLANNER (Jon, Nov 28 2026). The client's door for
// pictures: one card on his Planner, live at once. No note → Concepts; a
// note → Changes asked (api/portal/client/[token]/line-sheet/share). Home and
// the Planner both open it. A bottom sheet on a phone, a small dialog on a
// desktop.
import { useEffect, useRef, useState } from "react";
import { uploadFileToDriveSession } from "@/lib/upload-drive-client";
import { LS as C } from "@/components/LineSheetView";

type Picked = { file: File; url: string | null };

export function PlannerShare({ token, onShared, variant = "hero" }: {
  token: string;
  onShared: (landed: "change" | "concepts") => void;
  variant?: "hero" | "quiet";     // hero = Home's big white button; quiet = the Planner's
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement | null>(null);
  const api = `/api/portal/client/${token}/line-sheet/share`;

  // previews are object URLs: let them go when the pictures do
  const urls = useRef<string[]>([]);
  useEffect(() => () => { urls.current.forEach(u => URL.revokeObjectURL(u)); }, []);
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) setOpen(false); };
    window.addEventListener("keydown", esc);
    return () => { document.body.style.overflow = prev; window.removeEventListener("keydown", esc); };
  }, [open, busy]);

  const add = (files: FileList | null) => {
    const next = Array.from(files || []).filter(f => (f.type.startsWith("image/") && f.type !== "image/svg+xml") || f.type === "application/pdf").map(f => {
      const url = f.type.startsWith("image/") ? URL.createObjectURL(f) : null;
      if (url) urls.current.push(url);
      return { file: f, url };
    });
    setPicked(p => [...p, ...next].slice(0, 12));
    setErr("");
  };
  const reset = () => { setPicked([]); setTitle(""); setNote(""); setErr(""); };

  async function send() {
    if (!picked.length || busy) return;
    setErr("");
    const files: { driveId: string; name: string }[] = [];
    try {
      for (let i = 0; i < picked.length; i++) {
        const f = picked[i].file;
        setBusy(picked.length > 1 ? `Uploading ${i + 1} of ${picked.length}…` : "Uploading…");
        const s = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ upload: { file_name: f.name, mime_type: f.type } }) });
        const sj = await s.json().catch(() => ({}));
        if (!s.ok || !sj.uploadUrl) throw new Error(sj.error || "upload");
        const { drive_file_id } = await uploadFileToDriveSession(sj.uploadUrl, f);
        files.push({ driveId: drive_file_id, name: f.name });
      }
      setBusy("Adding to your Planner…");
      const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, note, files }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "save");
      reset(); setOpen(false);
      onShared(j.landed === "change" ? "change" : "concepts");
    } catch (e: any) {
      const m = String(e?.message || "");
      setErr(m && m !== "upload" && m !== "save" ? m : "That didn't send. Check your connection and try again.");
    } finally { setBusy(""); }
  }

  const trigger = variant === "hero"
    ? { background: "#fff", color: C.bg, border: "none", padding: "12px 26px", fontSize: 11.5 }
    : { background: "transparent", color: C.text, border: `1px solid ${C.line}`, padding: "9px 16px", fontSize: 10.5 };
  const hasNote = !!note.trim();

  return (
    <>
      <button onClick={() => setOpen(true)} style={{ ...trigger, borderRadius: 999, fontWeight: 800, letterSpacing: "0.09em", textTransform: "uppercase", cursor: "pointer", fontFamily: C.font }}>
        + Share something
      </button>
      {open && (
        <div className="psh-wrap" role="dialog" aria-modal="true" aria-label="Share something" onClick={() => { if (!busy) setOpen(false); }}>
          <style dangerouslySetInnerHTML={{ __html: `
            .psh-wrap{position:fixed;inset:0;z-index:400;background:rgba(0,0,0,.6);display:flex;align-items:flex-end;justify-content:center}
            .psh-panel{width:100%;max-height:92vh;overflow-y:auto;background:${C.panel};border-top:1px solid ${C.line};border-radius:18px 18px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));box-sizing:border-box}
            @media(min-width:640px){.psh-wrap{align-items:center}.psh-panel{width:520px;border:1px solid ${C.line};border-radius:16px;padding:20px}}
            .psh-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
          ` }} />
          <div className="psh-panel" onClick={e => e.stopPropagation()} style={{ fontFamily: C.font, color: C.text }}>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 14 }}>
              <div style={{ flex: 1, fontSize: 18, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em" }}>Share something</div>
              <button onClick={() => setOpen(false)} disabled={!!busy} aria-label="Close" style={{ width: 34, height: 34, borderRadius: 999, border: `1px solid ${C.line}`, background: "transparent", color: C.text, fontSize: 18, cursor: "pointer", lineHeight: 1 }}>×</button>
            </div>

            <input ref={input} type="file" multiple accept="image/png,image/jpeg,image/webp,image/heic,image/heif,image/gif,application/pdf" style={{ display: "none" }} onChange={e => { add(e.target.files); e.target.value = ""; }} />
            {picked.length === 0 ? (
              <button onClick={() => input.current?.click()} disabled={!!busy}
                style={{ width: "100%", height: 150, borderRadius: 14, border: `1.5px dashed ${C.line}`, background: C.surface, color: C.text, cursor: "pointer", fontFamily: C.font, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8 }}>
                <svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></svg>
                <span style={{ fontSize: 12, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase" }}>Add pictures</span>
                <span style={{ fontSize: 11.5, color: C.faint }}>Photos, screenshots, PDFs</span>
              </button>
            ) : (
              <div className="psh-grid">
                {picked.map((p, i) => (
                  <div key={i} style={{ position: "relative", aspectRatio: "1", borderRadius: 10, overflow: "hidden", background: "#fff", display: "grid", placeItems: "center" }}>
                    {p.url ? <img src={p.url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                      : <span style={{ fontFamily: C.mono, fontSize: 11, fontWeight: 700, color: "#555" }}>PDF</span>}
                    <button onClick={() => setPicked(ps => ps.filter((_, x) => x !== i))} disabled={!!busy} aria-label="Remove"
                      style={{ position: "absolute", top: 5, right: 5, width: 26, height: 26, borderRadius: 999, border: "none", background: "rgba(10,10,10,.8)", color: "#fff", fontSize: 15, cursor: "pointer", lineHeight: 1 }}>×</button>
                  </div>
                ))}
                {picked.length < 12 && (
                  <button onClick={() => input.current?.click()} disabled={!!busy} aria-label="Add more pictures"
                    style={{ aspectRatio: "1", borderRadius: 10, border: `1.5px dashed ${C.line}`, background: C.surface, color: C.dim, fontSize: 26, cursor: "pointer" }}>+</button>
                )}
              </div>
            )}
            {picked.length > 1 && <div style={{ fontSize: 11, color: C.faint, marginTop: 6 }}>These go on one card together (front and back, say).</div>}

            <input value={title} onChange={e => setTitle(e.target.value)} maxLength={140} placeholder="Name it (optional)" aria-label="Name"
              style={{ display: "block", width: "100%", boxSizing: "border-box", marginTop: 14, background: "transparent", border: "none", borderBottom: `1px solid ${C.line}`, outline: "none", color: C.text, fontSize: 16, fontWeight: 800, fontFamily: C.font, padding: "8px 0" }} />
            <textarea value={note} onChange={e => setNote(e.target.value)} maxLength={500} rows={3} aria-label="Note"
              placeholder="Want something changed? Say what. Leave it blank to just share it."
              style={{ display: "block", width: "100%", boxSizing: "border-box", marginTop: 12, background: C.surface, border: `1px solid ${hasNote ? C.amber : C.line}`, borderRadius: 10, outline: "none", color: C.text, fontSize: 16, fontFamily: C.font, padding: "10px 12px", resize: "none", lineHeight: 1.35 }} />
            {/* where it lands, said before it's sent: word first, never colour alone */}
            <div style={{ fontSize: 11.5, color: C.dim, marginTop: 8 }}>
              Lands on your Planner under <b style={{ color: C.text }}>{hasNote ? "Changes asked" : "Concepts"}</b>{hasNote ? ", so we get to work on it." : "."}
            </div>

            {err && <div role="alert" style={{ marginTop: 10, border: `1px solid ${C.red}`, borderRadius: 8, padding: "8px 10px", fontSize: 12.5 }}>{err}</div>}
            <button onClick={send} disabled={!picked.length || !!busy}
              style={{ width: "100%", marginTop: 14, padding: "14px 0", borderRadius: 999, border: "none", background: "#fff", color: C.bg, fontSize: 12, fontWeight: 800, letterSpacing: "0.09em", textTransform: "uppercase", fontFamily: C.font, cursor: !picked.length || busy ? "default" : "pointer", opacity: !picked.length || busy ? 0.5 : 1 }}>
              {busy || (picked.length ? "Send to my Planner" : "Add a picture to send")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
