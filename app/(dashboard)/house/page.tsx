"use client";
// THE HOUSE (rebuilt Dec 1 2026): the Action list on screen. The same rows as
// the 9am email (lib/action-list), live, for the person looking: a few
// numbers at a glance, a big button per department with its count, and the
// list itself, most urgent first, each row saying what, who and where to do
// it. The sidebar's numbers are this list's counts (/api/inbox), so every
// number in the app agrees. The old magazine page (tiles, inbox, wire) and
// its counting rules (lib/house-counts) are gone.
import { useCallback, useEffect, useMemo, useState } from "react";
import { H, HUB_PAGE } from "@/components/hub/theme";
import { SECTIONS, type ActionRow, type Dept, type Owner } from "@/lib/action-types";

type House = {
  rows: ActionRow[]; onHold: { count: number; oldestDays: number };
  depts: { key: Dept; label: string; href: string; count: number }[];
  total: number; me: Owner | null;
  kpis: { activeJobs: number; unitsWaiting: number; unitsInProduction: number; unitsProduced: number };
};
const APP = "https://app.housepartydistro.com";
// the list's links are absolute (they ride in the email); in the app, stay in the app
const local = (href: string) => href.startsWith(APP) ? href.slice(APP.length) || "/" : href;
const label: React.CSSProperties = { fontSize: 9.5, fontWeight: 800, letterSpacing: "0.14em", textTransform: "uppercase", color: H.faint };

export default function HousePage() {
  const [house, setHouse] = useState<House | null>(null);
  const [err, setErr] = useState("");
  const [dept, setDept] = useState<Dept | "all">("all");
  const [mineOnly, setMineOnly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (fresh = false) => {
    try {
      const r = await fetch(`/api/house${fresh ? "?fresh=1" : ""}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "The House couldn't load");
      setHouse(d); setErr("");
    } catch (e: any) { setErr(e.message || "The House couldn't load"); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // a proof revision someone handled outside OpsHub (lib/inbox clears)
  const clear = async (key: string) => {
    setBusy(key);
    try {
      const r = await fetch("/api/inbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Couldn't clear it");
      await load(true);
    } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  };

  const shown = useMemo(() => {
    if (!house) return [];
    return house.rows
      .map(r => ({ ...r, flags: r.flags.filter(f => (dept === "all" || f.dept === dept) && (!mineOnly || f.owner === house.me)) }))
      .filter(r => r.flags.length)
      .map(r => ({ ...r, rank: r.flags[0].rank }));
  }, [house, dept, mineOnly]);

  const kpi = (n: number, what: string) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: "clamp(26px,3.4vw,40px)", fontWeight: 900, lineHeight: 1, fontFamily: H.font, fontVariantNumeric: "tabular-nums" }}>{n.toLocaleString()}</div>
      <div style={{ ...label, marginTop: 6 }}>{what}</div>
    </div>
  );

  const row = (r: ActionRow) => {
    const top = r.flags[0];
    const go = local(top.href || r.href);
    return (
      <div key={r.key} className="hs-row">
        <a href={go} className="hs-thumb" aria-hidden tabIndex={-1}>
          {r.thumb ? <img src={r.thumb} alt="" /> : null}
        </a>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 15, fontWeight: 800, lineHeight: 1.25 }}>{r.client}</div>
          {(r.jobNumber || r.title) && <div style={{ fontSize: 12, color: H.faint, margin: "2px 0 8px", fontFamily: r.jobNumber ? H.mono : H.font }}>{[r.jobNumber, r.title].filter(Boolean).join(" · ")}</div>}
          {r.flags.map((f, i) => (
            <div key={i} style={{ margin: "0 0 6px", fontSize: 13, lineHeight: 1.45, color: H.dim }}>
              <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.1em", color: f.rank === 0 ? H.amber : H.text }}>{f.rank === 0 ? "● " : ""}{f.tag}</span>
              <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.1em", color: house?.me === f.owner ? H.text : H.faint }}> → {f.owner.toUpperCase()}{house?.me === f.owner ? " (YOU)" : ""}</span>
              <br />{f.line}
              {f.clearKey && <> · <button onClick={() => clear(f.clearKey!)} disabled={busy === f.clearKey} style={{ background: "none", border: "none", padding: 0, color: H.dim, fontSize: 12.5, cursor: "pointer", textDecoration: "underline", fontFamily: H.font }}>{busy === f.clearKey ? "Clearing…" : "handled outside OpsHub"}</button></>}
            </div>
          ))}
          <a href={go} style={{ display: "inline-block", marginTop: 4, padding: "8px 15px", borderRadius: 999, background: r.rank === 0 ? "#fff" : "transparent", color: r.rank === 0 ? H.ink : H.text, border: `1px solid ${r.rank === 0 ? "#fff" : H.line}`, fontSize: 11, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", textDecoration: "none" }}>{top.button || "Open the job"} →</a>
        </div>
      </div>
    );
  };

  return (
    <div style={HUB_PAGE}>
      <style dangerouslySetInnerHTML={{ __html: `
        .hs-depts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
        @media(min-width:760px){.hs-depts{grid-template-columns:repeat(3,minmax(0,1fr))}}
        @media(min-width:1100px){.hs-depts{grid-template-columns:repeat(6,minmax(0,1fr))}}
        .hs-dept{display:flex;flex-direction:column;justify-content:space-between;min-height:104px;padding:14px 15px;border-radius:12px;border:1px solid rgba(255,255,255,.13);background:#131313;color:#fff;text-align:left;cursor:pointer;font:inherit}
        .hs-dept:hover{border-color:rgba(255,255,255,.4)}
        .hs-dept[aria-pressed=true]{background:#fff;color:#0a0a0a;border-color:#fff}
        .hs-kpis{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
        @media(min-width:760px){.hs-kpis{grid-template-columns:repeat(4,minmax(0,1fr))}}
        .hs-row{display:flex;gap:14px;padding:16px 0;border-top:1px solid rgba(255,255,255,.1)}
        .hs-thumb{flex:0 0 64px;width:64px;height:64px;border-radius:8px;overflow:hidden;background:#fff;border:1px solid rgba(255,255,255,.13);display:block}
        .hs-thumb img{width:100%;height:100%;object-fit:cover;display:block}
      ` }} />
      <div style={{ maxWidth: 1000, margin: "0 auto", padding: "26px 0 80px" }}>
        <div style={{ ...label, fontSize: 11, letterSpacing: "0.16em" }}>{new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "America/Los_Angeles" })}</div>
        <h1 style={{ fontSize: "clamp(34px,5vw,64px)", fontWeight: 900, lineHeight: 0.98, letterSpacing: "-0.02em", textTransform: "uppercase", margin: "6px 0 18px" }}>The house.</h1>

        {err && <div style={{ color: H.red, fontSize: 13, margin: "0 0 14px" }}>{err} · <button onClick={() => load(true)} style={{ background: "none", border: "none", color: H.text, textDecoration: "underline", cursor: "pointer", padding: 0, font: "inherit" }}>try again</button></div>}
        {!house ? (!err && <div style={{ color: H.faint, fontSize: 13, padding: "40px 0" }}>Reading the building…</div>) : (
          <>
            {/* at a glance (Jon, Dec 1) */}
            <div className="hs-kpis" style={{ borderTop: `1px solid ${H.line}`, borderBottom: `1px solid ${H.line}`, padding: "18px 0" }}>
              {kpi(house.kpis.activeJobs, "Active jobs")}
              {kpi(house.kpis.unitsWaiting, "Units not started")}
              {kpi(house.kpis.unitsInProduction, "Units in production")}
              {kpi(house.kpis.unitsProduced, "Units produced to date")}
            </div>

            {/* a big button per department; tap to show its rows, tap again for all */}
            <div style={{ display: "flex", alignItems: "baseline", gap: 12, margin: "28px 0 12px", flexWrap: "wrap" }}>
              <h2 style={{ margin: 0, fontSize: 19, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em" }}>{(() => { const n = shown.reduce((a, r) => a + r.flags.length, 0); return n ? `${n} thing${n === 1 ? "" : "s"} to do${mineOnly ? " for you" : ""}.` : "Nothing waiting."; })()}</h2>
              <span style={{ flex: 1 }} />
              {house.me && (
                <div role="group" aria-label="Whose" style={{ display: "inline-flex", background: H.surface, borderRadius: 10, padding: 3 }}>
                  {[false, true].map(m => (
                    <button key={String(m)} onClick={() => setMineOnly(m)} aria-pressed={mineOnly === m}
                      style={{ border: "none", borderRadius: 8, padding: "7px 13px", fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: H.font, background: mineOnly === m ? "#fff" : "transparent", color: mineOnly === m ? H.ink : H.dim }}>{m ? `Mine (${house.me})` : "Everyone"}</button>
                  ))}
                </div>
              )}
              <button onClick={() => load(true)} style={{ background: "none", border: "none", color: H.dim, fontSize: 12, cursor: "pointer", textDecoration: "underline", fontFamily: H.font, padding: 0 }}>refresh</button>
            </div>
            <div className="hs-depts">
              {house.depts.map(d => {
                const n = house.rows.reduce((a, r) => a + r.flags.filter(f => f.dept === d.key && (!mineOnly || f.owner === house.me)).length, 0);
                return (
                  <button key={d.key} className="hs-dept" aria-pressed={dept === d.key} onClick={() => setDept(cur => cur === d.key ? "all" : d.key)}>
                    <span style={{ fontSize: "clamp(28px,3.6vw,40px)", fontWeight: 900, lineHeight: 1, fontVariantNumeric: "tabular-nums", opacity: n ? 1 : 0.35 }}>{n}</span>
                    <span style={{ fontSize: 12, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase" }}>{d.label}</span>
                  </button>
                );
              })}
            </div>
            {dept !== "all" && (() => { const d = house.depts.find(x => x.key === dept); return d ? (
              <div style={{ marginTop: 10, fontSize: 12.5, color: H.dim }}>Showing {d.label} only · <button onClick={() => setDept("all")} style={{ background: "none", border: "none", color: H.text, textDecoration: "underline", cursor: "pointer", padding: 0, font: "inherit" }}>show everything</button> · <a href={d.href} style={{ color: H.text }}>open {d.label} →</a></div>
            ) : null; })()}

            {/* the list, by urgency */}
            {!shown.length ? (
              <div style={{ color: H.dim, fontSize: 14, padding: "36px 0" }}>
                {house.rows.length ? "Nothing here for this filter." : "Nothing waiting. When a job needs something (a PO, an invoice, a reply), it shows up here and in the 9am email."}
              </div>
            ) : SECTIONS.map((title, rank) => {
              const mine = shown.filter(r => r.rank === rank);
              const hold = rank === 3 && dept === "all" && !mineOnly && house.onHold.count > 0;
              if (!mine.length && !hold) return null;
              return (
                <section key={title} style={{ marginTop: 34 }}>
                  <div style={{ ...label, fontSize: 11, color: rank === 0 ? H.amber : H.text, marginBottom: 4 }}>{title} <span style={{ color: H.faint }}>· {mine.length}</span></div>
                  {mine.map(row)}
                  {hold && <div style={{ borderTop: `1px solid ${H.line}`, padding: "14px 0", fontSize: 13, color: H.dim }}>{house.onHold.count} job{house.onHold.count === 1 ? "" : "s"} on hold, the oldest for {house.onHold.oldestDays} days. Cancel the dead ones so they stop counting.</div>}
                </section>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
