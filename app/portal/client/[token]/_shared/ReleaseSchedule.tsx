"use client";
// THE SCHEDULE — the client's releases (Nov 27 2026: the bottom half of the
// Planner tab, under the board; the /releases page renders it alone for
// clients with no board). Was the Releases page: the client release planner (Jul 21 2026; renamed from Drops
// Aug 11; lineup-decides model Aug 12). A release gathers lines from THREE
// sources — studio ideas, pipeline items, catalog re-runs — into one dated
// drop. No stock/pre-order choice at the door: an all-pipeline lineup
// launches, anything else sells/cuts (lib/release-lanes). Post-sale this is
// also where per-line production numbers get entered. 'releases' grant.
// Accepts ?add=<itemId> from the Catalog tab: the item lands on the one
// building release (created if none; chooser if several).
import { useEffect, useMemo, useRef, useState } from "react";
import { useClientPortal } from "./context";
import { C, fmtDate } from "./theme";
import { SizeStrip } from "@/components/LineSheetView";
import { CHAIN_DEFAULTS } from "@/lib/portal/drop-chain";
import { lineUnits, lineState, LINE_LABELS, type LineTone } from "@/lib/release-lanes";
import { todayPacific } from "@/lib/dates";

const thumbSrc = (id: string, size = 300) => `/api/files/thumbnail?id=${id}&thumb=1&size=${size}`;
// Honest landing copy: a past ETA reads "was due", never a confident future.
const landsWord = (eta: string) => `${eta < todayPacific() ? "was due" : "lands"} ${fmtDate(eta)}`;
const TONE: Record<LineTone, string> = { green: C.green, amber: C.amber, blue: C.blue, purple: C.purple };

// ONE health line per release (Phase 5 vocabulary, Aug 24 2026 — Jon:
// "simpler is better"). The sentence IS the status: whose move it is and
// what happens next. No chips, no counters, no logistics.
const healthLine = (d: any): { text: string; color: string } => {
  switch (d.status) {
    case "building": return { text: "Not final", color: C.amber };
    case "ready": return { text: "Final", color: C.green };
    case "live": return { text: d.window_close_date ? `Selling now. Closes ${fmtDate(d.window_close_date)}.` : "Selling now.", color: "#fd3aa3" };
    case "closed": return { text: "Closed.", color: C.faint };
    case "cut":
      if (d.payable?.state === "ready") return { text: `In production. Invoice${d.payable.invoiceNumber ? ` #${d.payable.invoiceNumber}` : ""} ready to pay.`, color: C.amber };
      if (d.payable?.state === "paid") return { text: "In production \u00b7 paid.", color: C.green };
      return { text: "In production.", color: C.green };
    case "done": return { text: "Delivered. Every line landed.", color: C.green };
    case "shelved": return { text: "Shelved.", color: C.faint };
    default: return { text: d.status, color: C.faint };
  }
};

// embedded = inside the Planner: a "Schedule" heading, no page hero, and the
// board (above it) is the line sheet. reloadKey: the planner bumps it after
// adding a card; onChanged: a release changed here, so the board's release
// chips refresh.
export function ReleaseSchedule({ embedded, reloadKey, onChanged }: { embedded?: boolean; reloadKey?: number; onChanged?: () => void } = {}) {
  const { data, token } = useClientPortal();
  const feats: string[] = (data as any)?.features || [];
  const hasReleases = feats.includes("releases");
  const hasStudio = feats.includes("studio") && !(data as any)?.has_line_sheet;
  const [drops, setDrops] = useState<any[] | null>(null);
  // Every item they own, one fetch — split below into the pipeline lane
  // (active runs: slot rides along) and the catalog lane (produced history:
  // slot = re-run). Also the date engine's landing source.
  const [allItems, setAllItems] = useState<any[] | null>(null);
  const [mockups, setMockups] = useState<any[]>([]);
  const [open, setOpen] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [pageErr, setPageErr] = useState("");
  const [chooser, setChooser] = useState<{ itemId: string } | null>(null);
  const addHandled = useRef(false);

  async function load(openId?: string) {
    try {
      const res = await fetch(`/api/portal/client/${token}/releases`);
      const body = await res.json();
      setCommitted(new Set((body.committedBriefIds || []) as string[]));
      setBoardCards(body.boardCards || []);
      setDrops(body.drops || []);
      if (openId) setOpen((body.drops || []).find((d: any) => d.id === openId) || null);
      else if (open) setOpen((body.drops || []).find((d: any) => d.id === open.id) || null);
      return (body.drops || []) as any[];
    } catch { setDrops([]); return [] as any[]; }
  }
  async function loadItems() {
    try {
      const b = await fetch(`/api/portal/client/${token}/items`).then(r => r.json());
      setAllItems(b.items || []);
      setMockups(b.mockups || []);
    } catch { setAllItems(prev => prev || []); }
  }
  useEffect(() => {
    load();
    loadItems();
    // eslint-disable-next-line
  }, [token, reloadKey]);
  // Stale-panel guard: refetch when the tab regains focus so an open sheet
  // never shows yesterday's statuses or numbers.
  useEffect(() => {
    const onFocus = () => { load(); loadItems(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // eslint-disable-next-line
  }, [token]);

  const [committed, setCommitted] = useState<Set<string>>(new Set());
  // his board's As is cards (mig 217): the picker's "From the board" tab
  const [boardCards, setBoardCards] = useState<any[]>([]);
  const pipeItems = useMemo(() =>
    (allItems || []).filter((it: any) => !["complete", "archived", "cancelled", "on_hold"].includes(it.status)),
    [allItems]);
  // Catalog lane: produced pieces not currently in flight, one card per
  // piece (same name|sku dedupe as the Catalog tab, newest instance wins).
  const catalogItems = useMemo(() => {
    const activeIds = new Set(pipeItems.map((it: any) => it.id));
    const byKey = new Map<string, any>();
    const sorted = [...(allItems || [])].sort((a: any, b: any) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    for (const it of sorted) {
      if (it.run === false || it.status === "cancelled" || activeIds.has(it.id)) continue;
      const key = `${(it.name || "").trim().toLowerCase()}|${(it.blank_sku || "").trim().toLowerCase()}`;
      if (!byKey.has(key)) byKey.set(key, it);
    }
    return Array.from(byKey.values());
  }, [allItems, pipeItems]);
  // Catalog mockups not already on an open release (product lane, Phase 5).
  const mockupCands = useMemo(() => {
    const slotted = new Set<string>();
    for (const d of (drops || [])) {
      if (d.status === "cut" || d.status === "done") continue;
      for (const s of (d.slots || [])) if (s.product && s.lineId) slotted.add(String(s.lineId).slice(8));
    }
    return (mockups || []).filter((m: any) => !slotted.has(m.productId));
  }, [mockups, drops]);
  const itemsById = useMemo(() => {
    const m: Record<string, any> = {};
    for (const it of (allItems || [])) m[it.id] = it;
    return m;
  }, [allItems]);

  // Add an item to a release — pipeline items ride along, produced history
  // goes on as a RE-RUN (server re-validates the lane).
  async function addItemToRelease(releaseId: string, itemId: string): Promise<boolean> {
    const target = (drops || []).find((d: any) => d.id === releaseId);
    const isProduct = itemId.startsWith("p:");
    if (target && !isProduct && (target.slots || []).some((s: any) => s.itemId === itemId)) { await load(releaseId); return true; }
    const isActive = !isProduct && pipeItems.some((it: any) => it.id === itemId);
    const res = await fetch(`/api/portal/client/${token}/releases/${releaseId}/slots`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(isProduct ? { productId: itemId.slice(2) } : isActive ? { itemId } : { itemId, rerun: true }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { setPageErr(out.error || "Couldn't add that to the release."); return false; }
    await load(releaseId);
    return true;
  }

  // ?add=<itemId> — the Catalog tab's "Add to a release" hand-off.
  useEffect(() => {
    if (addHandled.current || drops === null || allItems === null) return;
    const params = new URLSearchParams(window.location.search);
    const addId = params.get("add");
    addHandled.current = true;
    if (!addId) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (!addId.startsWith("p:") && !itemsById[addId]) { setPageErr("Couldn't find that piece."); return; }
    (async () => {
      const building = drops.filter((d: any) => d.status === "building");
      if (building.length > 1) { setChooser({ itemId: addId }); return; }
      let target: string | undefined = building[0]?.id;
      if (!target) target = (await createDrop()) || undefined;
      if (target) await addItemToRelease(target, addId);
    })();
    // eslint-disable-next-line
  }, [drops, allItems]);

  if (data && !hasReleases) {
    return <div style={{ padding: "60px 0", textAlign: "center", color: C.muted, fontSize: 13 }}>This page isn&rsquo;t enabled for your account. Reach out to your rep if you&rsquo;d like release planning here.</div>;
  }
  if (!data) return null;

  // A brand-new client has no designs and no pipeline yet — the empty
  // state below routes them to the Studio instead of a dead end.
  const briefLineCount = (((data as any)?.briefs as any[]) || []).length;
  const noSources = briefLineCount === 0 && pipeItems.length === 0 && catalogItems.length === 0;

  const listDrops = drops;

  // One tap creates it — auto-named ("Release 03"), rename anytime in the
  // sheet. No decisions at the door: the lineup decides what it becomes.
  async function createDrop(): Promise<string | null> {
    setBusy(true);
    try {
      const n = (drops || []).length + 1;
      const title = `Release ${String(n).padStart(2, "0")}`;
      const res = await fetch(`/api/portal/client/${token}/releases`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const body = await res.json();
      if (res.ok) { await load(body.dropId); onChanged?.(); return body.dropId as string; }
      return null;
    } finally { setBusy(false); }
  }

  return (
    <div style={{ paddingTop: "clamp(8px, 3vw, 28px)" }}>
      <style dangerouslySetInnerHTML={{ __html: `
        .dx-back{position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:120;display:flex;align-items:flex-start;justify-content:center;padding:24px 12px;overflow-y:auto}
        .dx-sheet{background:${C.card};border:1px solid ${C.border};border-radius:18px;max-width:760px;width:100%;overflow:hidden}
        .dx-handle{display:none}
        @media(max-width:640px){
          .dx-back{align-items:flex-end;padding:0;overflow-y:hidden}
          .dx-sheet{border-radius:18px 18px 0 0;border-bottom:none;max-height:92dvh;overflow-y:auto;animation:dxUp .3s cubic-bezier(.32,.72,0,1)}
          .dx-handle{display:block;width:38px;height:4px;border-radius:999px;background:rgba(255,255,255,0.25);margin:10px auto 0}
        }
        @media(max-width:640px){.lsx-strip{grid-template-columns:repeat(4,1fr)!important}.lsx-wide{display:none!important}}
        .lsx-hero{transition:border-color .15s}.lsx-hero:hover{border-color:rgba(255,255,255,.3)!important}
        @keyframes dxUp{from{transform:translateY(100%)}to{transform:translateY(0)}}
        @media(prefers-reduced-motion:reduce){.dx-sheet{animation:none}}
      ` }} />

      {embedded ? (
        <div style={{ maxWidth: 760, margin: "0 auto 18px" }}>
          <h2 style={{ fontSize: "clamp(22px,4vw,32px)", fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.02em", margin: 0 }}>Schedule</h2>
          <div style={{ fontSize: 12.5, color: C.muted, marginTop: 6, lineHeight: 1.5 }}>Your releases. Fill them from the board above and set the sizes each piece comes in. Mark one final when it&rsquo;s ready for the store; changes are still fine until it goes live.</div>
        </div>
      ) : (<>
      <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.16em", textTransform: "uppercase", color: C.faint, textAlign: "center" }}>Releases</div>
      <h1 style={{ fontSize: "clamp(30px,6.5vw,60px)", fontWeight: 900, lineHeight: 0.98, letterSpacing: "-0.02em", textTransform: "uppercase", margin: "8px 0 12px", textAlign: "center" }}>
        Plan the release.
      </h1>
      <div style={{ fontSize: 14, color: C.muted, maxWidth: "52ch", lineHeight: 1.6, margin: "0 auto 26px", textAlign: "center" }}>
        Fill a release from your planner and set the sizes each piece comes in. Mark it final when it&rsquo;s ready for the store; changes are still fine until it goes live.
      </div>
      </>)}

      <div style={{ display: "flex", justifyContent: "center", marginBottom: 34 }}>
        <button onClick={() => createDrop()} disabled={busy}
          style={{ background: "#fff", color: C.bg, border: "none", borderRadius: 999, padding: "13px 26px", fontSize: 11.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", opacity: busy ? 0.6 : 1, fontFamily: C.font }}>
          + Add Event
        </button>
      </div>

      {pageErr && <div style={{ color: C.red, fontSize: 12.5, fontWeight: 700, textAlign: "center", marginBottom: 16 }}>{pageErr}</div>}

      {listDrops === null ? (
        <div style={{ color: C.faint, fontSize: 13, textAlign: "center", padding: "30px 0" }}>Loading your releases…</div>
      ) : listDrops.length === 0 ? (
        // First run — a new client has nothing to pull yet, so point them at
        // the door that feeds this page instead of shrugging at them.
        noSources ? (
          <div style={{ textAlign: "center", padding: "10px 0 40px", maxWidth: "46ch", margin: "0 auto" }}>
            <div style={{ color: C.muted, fontSize: 13.5, lineHeight: 1.65 }}>
              {hasStudio
                ? "Your first release starts in the Studio. Drop an idea there, and once the design is approved it lands here, ready to build into a release."
                : "As your designs get approved and your goods hit the pipeline, they show up here, ready to build into a release."}
            </div>
            {hasStudio && (
              <a href={`/portal/client/${token}/studio`}
                style={{ display: "inline-block", marginTop: 18, border: `1px solid ${C.border}`, borderRadius: 999, padding: "12px 22px", fontSize: 10.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: C.text, textDecoration: "none" }}>
                Open the Studio
              </a>
            )}
          </div>
        ) : (
          <div style={{ color: C.muted, fontSize: 13, textAlign: "center", padding: "10px 0 40px" }}>No releases yet. Start one and pull your greenlit designs onto it.</div>
        )
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 760, margin: "0 auto" }}>
          {listDrops.map((d: any) => {
            const h = healthLine(d);
            return (
              <div key={d.id}>
                <button onClick={() => { setOpen(d); load(d.id); }}
                  style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 16, width: "100%", padding: "16px 18px", cursor: "pointer", textAlign: "left", fontFamily: C.font, color: C.text }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 17, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em" }}>{d.title}</span>
                    {d.target_live_date && <span style={{ fontSize: 10.5, fontFamily: C.mono, color: C.faint }}>live {fmtDate(d.target_live_date)}</span>}
                    <span style={{ marginLeft: "auto", fontSize: 10.5, fontFamily: C.mono, color: C.muted }}>{d.slots.length} piece{d.slots.length === 1 ? "" : "s"}</span>
                  </div>
                  <div style={{ fontSize: 12, color: h.color, fontWeight: 700, marginTop: 5 }}>{h.text}</div>
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Which release? — only when several are building and an item arrives from the Catalog */}
      {chooser && (
        <div className="dx-back">
          <div className="dx-sheet">
            <div className="dx-handle" />
            <div style={{ padding: "18px 20px 20px" }}>
              <div style={{ fontSize: 15, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em" }}>Add it to which release?</div>
              <div style={{ fontSize: 12, color: C.muted, marginTop: 4, lineHeight: 1.5 }}>{itemsById[chooser.itemId]?.name || "This piece"} is ready to go on.</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 14 }}>
                {(drops || []).filter((d: any) => d.status === "building").map((d: any) => (
                  <button key={d.id} disabled={busy}
                    onClick={async () => { setChooser(null); await addItemToRelease(d.id, chooser.itemId); }}
                    style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "13px 16px", cursor: "pointer", textAlign: "left", fontFamily: C.font, color: C.text, fontSize: 13, fontWeight: 800, textTransform: "uppercase" }}>
                    {d.title} <span style={{ color: C.faint, fontWeight: 600, textTransform: "none", fontSize: 11 }}>· {d.slots.length} line{d.slots.length === 1 ? "" : "s"}</span>
                  </button>
                ))}
                <button disabled={busy}
                  onClick={async () => { const c = chooser; setChooser(null); const id = await createDrop(); if (id && c) await addItemToRelease(id, c.itemId); }}
                  style={{ background: "transparent", border: `1px solid ${C.border}`, borderRadius: 12, padding: "13px 16px", cursor: "pointer", textAlign: "left", fontFamily: C.font, color: C.muted, fontSize: 12, fontWeight: 800, textTransform: "uppercase" }}>
                  + Start a new release with it
                </button>
                <button onClick={() => setChooser(null)}
                  style={{ background: "none", border: "none", color: C.faint, fontSize: 12, cursor: "pointer", fontFamily: C.font, padding: "6px 0" }}>cancel</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {open && <DropSheet drop={open} token={token} briefs={(data?.briefs as any[]) || []} committed={committed} boardCards={boardCards} pipeItems={pipeItems} catalogItems={catalogItems} mockupCands={mockupCands} itemsById={itemsById} onChanged={(id?: string) => { load(id); onChanged?.(); }} onClose={() => setOpen(null)} />}
    </div>
  );
}

// Inline slot spec — format + retail live ON the slot, edited in place
// while the release is building (dotted-underline convention).
function SlotSpecEdit({ slot, suggested, retailOnly, onSave }: { slot: any; suggested?: number | null; retailOnly?: boolean; onSave: (patch: { format?: string; retail?: number | null }) => Promise<void> }) {
  const [format, setFormat] = useState<string>(slot.format || "");
  const [retail, setRetail] = useState<string>(slot.retail != null ? String(slot.retail) : "");
  const dotted: any = { background: "transparent", border: "none", borderBottom: `1px dashed ${C.faint}`, color: C.text, fontFamily: C.mono, fontSize: 11, outline: "none", padding: "2px 1px" };
  return (
    <span style={{ display: "flex", gap: 10, alignItems: "baseline", width: "100%", marginTop: 4 }}>
      {!retailOnly && <input value={format} onChange={e => setFormat(e.target.value)} placeholder="Tee, Hoodie…"
        onBlur={() => { if ((format.trim() || null) !== (slot.format || null)) onSave({ format: format.trim() }); }}
        style={{ ...dotted, width: 110 }} />}
      <span style={{ display: "inline-flex", alignItems: "baseline", gap: 2 }}>
        <span style={{ fontSize: 11, color: C.faint, fontFamily: C.mono }}>$</span>
        <input value={retail} onChange={e => setRetail(e.target.value.replace(/[^0-9.]/g, ""))} placeholder={suggested != null ? String(suggested) : "retail"} inputMode="decimal"
          onBlur={() => { const v = retail === "" ? null : Math.round(Number(retail) * 100) / 100; if (v !== (slot.retail ?? null)) onSave({ retail: v }); }}
          style={{ ...dotted, width: 64 }} />
      </span>
    </span>
  );
}

function DropSheet({ drop, token, briefs, committed, boardCards, pipeItems, catalogItems, mockupCands, itemsById, onChanged, onClose }: {
  drop: any; token: string; briefs: any[]; committed: Set<string>; boardCards: any[]; pipeItems: any[]; catalogItems: any[]; mockupCands: any[]; itemsById: Record<string, any>; onChanged: (id?: string) => void; onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [adding, setAdding] = useState(false);
  // In-sheet confirm strip (no browser confirm() on the storefront skin).
  const [confirming, setConfirming] = useState<"submit" | "remove" | null>(null);
  const building = drop.status === "building";
  // Final is the starting gun for the store, not a lock (Dec 5 2026): his
  // lineup stays editable until it's live; changes reach us flagged
  const editable = building || drop.status === "ready";
  // Lineup decides: numbers only matter for lines that need a run (ideas +
  // re-runs); an all-pipeline lineup is a launch, not a sale.
  // Drop value (Jon, Aug 24 — hybrid pipeline + pre-order drops): retail ×
  // run qty per line, summed. Lines missing a retail or quantities are
  // counted out loud, never silently.
  const dropValue = useMemo(() => {
    let total = 0, gaps = 0;
    for (const sl of (drop.slots || [])) {
      const pit = sl.itemId ? itemsById[sl.itemId] : null;
      const qty = lineUnits(sl, pit, drop.status === "cut" || drop.status === "done").total;
      const retail = sl.retail != null ? Number(sl.retail) : null;
      if (qty > 0 && retail != null) total += qty * retail;
      else gaps++;
    }
    return { total, gaps };
    // eslint-disable-next-line
  }, [drop.slots, drop.status, itemsById]);
  // Sold value at closed/cut: retail × sold per line (sold lands from our
  // sales-report import).
  const soldValue = useMemo(() => {
    let total = 0, gaps = 0;
    for (const sl of (drop.slots || [])) {
      const sold = Number(sl.soldUnits) || 0;
      const retail = sl.retail != null ? Number(sl.retail) : null;
      if (sold > 0 && retail != null) total += sold * retail;
      else if (sold > 0) gaps++;
    }
    return { total, gaps };
  }, [drop.slots]);

  const needsRun = (s: any) => !s.itemId || s.rerun;
  const pipelineOnly = drop.slots.length > 0 && !drop.slots.some(needsRun);
  // Numbers are OURS now (Jon, Aug 24): sold counts land via the sales-report
  // import on our side and the ledger cuts the buys. Clients see the sold
  // totals; they never type quantities here.
  const showSold = ["closed", "cut", "done"].includes(drop.status);
  const h = healthLine(drop);
  const ready = drop.slots.filter((s: any) => s.ideaApproved).length;
  const allReady = drop.slots.length > 0 && ready === drop.slots.length;
  const noSizes = drop.slots.filter((s: any) => !s.open && !(s.sizes || []).length).length;

  // Candidate lines: every product line across their ideas not already slotted.
  const slotted = new Set(drop.slots.map((s: any) => `${s.briefId}|${s.lineId}`));
  const slottedItems = new Set(drop.slots.map((s: any) => s.itemId).filter(Boolean));
  // Timeline order: landed goods first (ready now), then soonest landing,
  // then date-TBD stragglers — the picker reads as "now, next, later".
  const itemCands = pipeItems.filter((it: any) => !slottedItems.has(it.id)).sort((a: any, b: any) => {
    const rank = (it: any) => it.status === "in_stock" ? 0 : it.eta ? 1 : 2;
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.eta && b.eta) return a.eta.localeCompare(b.eta);
    return (a.name || "").localeCompare(b.name || "");
  });
  const rerunCands = catalogItems.filter((it: any) => !slottedItems.has(it.id));
  const itemById = (id: string) => itemsById[id];
  // Suggested live date = latest landing across PIPELINE slots + prep
  // (re-run sources are past runs — their dates say nothing about this one).
  const slotEtas = drop.slots.map((s: any) => s.itemId && !s.rerun && itemById(s.itemId)?.eta).filter(Boolean) as string[];
  const suggested = slotEtas.length
    ? new Date(new Date(slotEtas.sort().slice(-1)[0] + "T00:00").getTime() + CHAIN_DEFAULTS.webPrepDays * 86400000).toISOString().slice(0, 10)
    : null;
  // Studio designs pull on DIRECTLY — no product-spec prerequisite. The
  // committed set (open release slots anywhere, open studio orders, born
  // items) keeps one design on one lane; format/retail get set on the slot.
  const slottedBriefs = new Set(drop.slots.map((s: any) => s.briefId).filter(Boolean));
  const candidates = useMemo(() =>
    briefs.filter((b: any) => !slottedBriefs.has(b.id) && !committed.has(b.id)),
    // eslint-disable-next-line
    [briefs, committed, drop.slots]);

  const briefThumb = (b: any): string | null => {
    const t = (b.thumbs || []).find((x: any) => x.preview_drive_file_id || x.drive_file_id);
    const id = t?.preview_drive_file_id || t?.drive_file_id;
    return id ? thumbSrc(id) : null;
  };
  const briefById = (id: string) => briefs.find((b: any) => b.id === id);

  async function call(method: string, path: string, body?: any) {
    setErr("");
    const res = await fetch(`/api/portal/client/${token}/releases/${drop.id}${path}`, {
      method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(out.error || "Couldn't do that."); return false; }
    return true;
  }

  return (
    <div className="dx-back">{/* hard exit only — × closes, backdrop does not */}
      <div className="dx-sheet">
        <div className="dx-handle" />
        {/* ── Header (Dec 2026, the Planner's look): name, where it stands,
            the two dates that matter. ── */}
        <div style={{ padding: "18px 22px 0" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.12em", textTransform: "uppercase", color: h.color }}>{h.text}</div>
              <input defaultValue={drop.title} readOnly={!editable} aria-label="Name"
                onBlur={e => { const v = e.target.value.trim(); if (v && v !== drop.title) call("PATCH", "", { title: v }).then(ok => ok && onChanged(drop.id)); }}
                style={{ display: "block", marginTop: 4, fontSize: 22, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em", lineHeight: 1.15, background: "transparent", border: "none", borderBottom: editable ? `1px dashed ${C.faint}` : "none", outline: "none", color: C.text, width: "100%", fontFamily: C.font, padding: "0 0 2px" }} />
            </div>
            <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", color: C.muted, fontSize: 26, cursor: "pointer", lineHeight: 1, flexShrink: 0, padding: 0 }}>×</button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 16 }}>
            {([["target_live_date", "Opens", false], ["window_close_date", "Closes", true]] as const).map(([key, label, optional]) => (
              <label key={key} style={{ display: "block", minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 9.5, fontWeight: 800, letterSpacing: "0.12em", textTransform: "uppercase", color: C.faint, marginBottom: 6 }}>{label}{optional && <span style={{ fontWeight: 600, letterSpacing: 0, textTransform: "none" }}> (optional)</span>}</span>
                {editable ? (
                  <input type="date" defaultValue={drop[key] || ""} key={drop[key] || "none"}
                    min={key === "window_close_date" ? drop.target_live_date || undefined : undefined}
                    onBlur={e => { if (e.target.value !== (drop[key] || "")) call("PATCH", "", { [key]: e.target.value || null }).then(ok => ok && onChanged(drop.id)); }}
                    style={{ width: "100%", boxSizing: "border-box", height: 44, padding: "0 12px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, outline: "none", color: C.text, fontFamily: C.font, fontSize: 14, colorScheme: "dark" }} />
                ) : (
                  <span style={{ display: "block", fontSize: 15, fontWeight: 800 }}>{drop[key] ? fmtDate(drop[key]) : <span style={{ color: C.faint }}>Not set</span>}</span>
                )}
              </label>
            ))}
          </div>
          {building && suggested && suggested !== drop.target_live_date && (
            <button onClick={async () => { if (await call("PATCH", "", { target_live_date: suggested })) onChanged(drop.id); }}
              style={{ marginTop: 8, background: "none", border: "none", padding: 0, color: C.muted, fontSize: 11.5, cursor: "pointer", fontFamily: C.font, textAlign: "left" }}>
              Open it <b style={{ color: C.text, borderBottom: `1px dotted ${C.faint}` }}>{fmtDate(suggested)}</b>? Your last landing + {CHAIN_DEFAULTS.webPrepDays} days to prep.
            </button>
          )}
          {(["closed", "cut", "done"].includes(drop.status) && soldValue.total > 0) ? (
            <div style={{ marginTop: 10, fontSize: 11, fontFamily: C.mono, color: C.green, fontWeight: 700 }}>
              ${Math.round(soldValue.total).toLocaleString()} sold{soldValue.gaps > 0 ? ` \u00b7 ${soldValue.gaps} line${soldValue.gaps === 1 ? "" : "s"} unpriced` : ""}
            </div>
          ) : dropValue.total > 0 ? (
            <div style={{ marginTop: 10, fontSize: 11, fontFamily: C.mono, color: C.muted }}>
              ~${Math.round(dropValue.total).toLocaleString()} at retail{dropValue.gaps > 0 ? ` \u00b7 ${dropValue.gaps} line${dropValue.gaps === 1 ? "" : "s"} not counted` : ""}
            </div>
          ) : null}
        </div>

        {/* ── The lineup: picture tiles, like the Planner ── */}
        <div style={{ padding: "22px 22px 0" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 12 }}>
            <h3 style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "0.02em", margin: 0 }}>Lineup</h3>
            <span style={{ fontFamily: C.mono, fontSize: 11, color: C.faint }}>{drop.slots.length}</span>
            {editable && drop.slots.length > 0 && <span style={{ marginLeft: "auto", fontSize: 10, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: allReady ? C.green : C.amber }}>{ready} of {drop.slots.length} approved</span>}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 14 }}>
            {drop.slots.map((s: any) => {
              const pit = s.itemId ? itemById(s.itemId) : null;
              const b = s.briefId ? briefById(s.briefId) : null;
              const src = s.cardThumb ? thumbSrc(s.cardThumb) : pit?.thumb_id ? thumbSrc(pit.thumb_id) : (b ? briefThumb(b) : null);
              const cut = drop.status === "cut" || drop.status === "done";
              const lu = lineUnits(s, pit, cut);
              const lastRunPcs = s.rerun && !cut ? (pit?.qty || 0) : 0;
              const st = lineState(s, pit, { releaseCut: cut, briefState: s.briefState, cardVerdict: s.cardVerdict });
              const meta = LINE_LABELS.client[st];
              const removed = (s.briefState === "killed" || s.briefState === "shelved") && !s.itemId;
              // one quiet line. Post-handoff: just sold (production logistics
              // are our altitude, Jon Aug 20).
              const sub = s.open ? (s.notes || "Waiting on a design")
                : !editable ? (showSold && s.soldUnits > 0 ? `sold ${Number(s.soldUnits).toLocaleString()}` : "")
                : s.rerun ? (lu.total > 0 ? `this run ${lu.total.toLocaleString()} pcs` : lastRunPcs > 0 ? `last run ${lastRunPcs.toLocaleString()} pcs` : "")
                : s.itemId ? [lu.total > 0 ? `${lu.total.toLocaleString()} pcs` : "", pit?.eta ? landsWord(pit.eta) : ""].filter(Boolean).join(" \u00b7 ")
                : s.ideaTitle || "";
              return (
                <div key={s.id} style={{ position: "relative", minWidth: 0 }}>
                  {s.open ? (
                    <span style={{ aspectRatio: "1", border: `2px dashed ${C.border}`, borderRadius: 12, display: "flex", alignItems: "center", justifyContent: "center", padding: 10, textAlign: "center", fontSize: 13, fontWeight: 900, textTransform: "uppercase", boxSizing: "border-box" }}>{s.format || "Open"}</span>
                  ) : (
                    <span style={{ display: "block", aspectRatio: "1", background: "#fff", borderRadius: 12, overflow: "hidden" }}>
                      {src && <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} onError={(e: any) => { e.target.style.display = "none"; }} />}
                    </span>
                  )}
                  {!s.open && <div style={{ marginTop: 7, fontSize: 12, fontWeight: 900, textTransform: "uppercase", lineHeight: 1.25, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.format || ""}>{s.format || "Item"}</div>}
                  {removed ? <div style={{ marginTop: 4, fontSize: 9.5, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: C.red }}>Removed in studio</div>
                    : editable ? <div style={{ marginTop: 4, fontSize: 9.5, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: TONE[meta.tone] }}>{meta.label}{s.addedBy === "hpd" ? <span style={{ color: C.faint }}>{" \u00b7 HPD"}</span> : null}</div> : null}
                  {sub && <div style={{ marginTop: 3, fontSize: 10.5, color: C.muted, lineHeight: 1.35 }}>{sub}</div>}
                  {/* retail: his to set while it's not final; read-only after */}
                  {editable && !s.open ? <SlotSpecEdit slot={s} retailOnly={(!!s.itemId && !s.rerun) || !!s.cardId}
                    suggested={s.retail == null && pit?.cost != null ? Number(pit.cost) : null}
                    onSave={async (patch) => { if (await call("PATCH", "/slots", { slotId: s.id, ...patch })) onChanged(drop.id); }} />
                    : s.retail != null ? <div style={{ marginTop: 3, fontSize: 11, fontFamily: C.mono, color: C.muted }}>${s.retail}</div> : null}
                  {editable && !s.open && <SizeStrip sizes={s.sizes} editable onSave={async next => (await call("PATCH", "/slots", { slotId: s.id, sizes: next })) ? (onChanged(drop.id), null) : "That didn't save"} />}
                  {!editable && s.sizes?.length ? <div style={{ marginTop: 3, fontSize: 10.5, fontFamily: C.mono, color: C.muted }}>{s.sizes.join(" ")}</div> : null}
                  {editable && !s.open && (
                    <button disabled={busy === s.id} onClick={async () => { setBusy(s.id); if (await call("DELETE", `/slots?slotId=${s.id}`)) onChanged(drop.id); setBusy(null); }}
                      aria-label={`Take ${s.format || "it"} off`} title="Take it off"
                      style={{ position: "absolute", top: 6, right: 6, width: 24, height: 24, borderRadius: 999, border: "none", background: "rgba(10,10,10,.75)", color: "#fff", fontSize: 14, cursor: "pointer", lineHeight: 1 }}>×</button>
                  )}
                </div>
              );
            })}
            {editable && !adding && (
              <button onClick={() => setAdding(true)}
                style={{ aspectRatio: "1", width: "100%", border: `2px dashed ${C.border}`, borderRadius: 12, background: "transparent", color: C.muted, fontFamily: C.font, fontSize: 11, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer" }}>+ Add</button>
            )}
          </div>
          {!drop.slots.length && !editable && <div style={{ fontSize: 12.5, color: C.faint }}>Nothing on it.</div>}
        </div>

        {/* ── Add lines ── */}
        {editable && adding && (
          <div style={{ padding: "16px 22px 0" }}>
            <ReleasePicker
              board={boardCards.filter((c: any) => !drop.slots.some((sl: any) => sl.cardId === c.id))}
              mockups={mockupCands} reruns={rerunCands} pipeline={itemCands} studio={boardCards.length ? [] : candidates}
              briefThumb={briefThumb} hasSlots={drop.slots.length > 0} busy={busy}
              onAdd={async (body: any, id: string) => { setBusy(id); if (await call("POST", "/slots", body)) onChanged(drop.id); setBusy(null); }}
              onDone={() => setAdding(false)} />
          </div>
        )}

        {err && <div style={{ padding: "10px 20px 0", color: C.red, fontSize: 12.5, fontWeight: 700 }}>{err}</div>}

        {/* ── Actions ── */}
        <div style={{ margin: "22px 0 0", padding: "16px 22px 20px", borderTop: `1px solid ${C.border}`, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          {building && confirming === "submit" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
              <span style={{ fontSize: 12.5, color: C.text, fontWeight: 700, lineHeight: 1.5 }}>Mark &ldquo;{drop.title}&rdquo; final? We start setting up the store. You can still make changes until it goes live.</span>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button disabled={!!busy}
                  onClick={async () => { setBusy("submit"); if (await call("PATCH", "", { submit: true })) onChanged(drop.id); setBusy(null); setConfirming(null); }}
                  style={{ background: "#fff", color: C.bg, border: "none", borderRadius: 999, padding: "13px 24px", fontSize: 11.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", opacity: busy ? 0.6 : 1, fontFamily: C.font }}>
                  Yes, it&rsquo;s final
                </button>
                <button onClick={() => setConfirming(null)}
                  style={{ background: "transparent", color: C.text, border: `1px solid ${C.border}`, borderRadius: 999, padding: "13px 22px", fontSize: 11.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", fontFamily: C.font }}>
                  Keep building
                </button>
              </div>
            </div>
          )}
          {building && confirming === "remove" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
              <span style={{ fontSize: 12.5, color: C.text, fontWeight: 700, lineHeight: 1.5 }}>Delete {drop.title}? This can&rsquo;t be undone.</span>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button disabled={!!busy}
                  onClick={async () => { setBusy("del"); if (await call("DELETE", "")) { onChanged(); onClose(); } setBusy(null); setConfirming(null); }}
                  style={{ background: "transparent", color: C.red, border: `1px solid ${C.red}`, borderRadius: 999, padding: "13px 22px", fontSize: 11.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", opacity: busy ? 0.6 : 1, fontFamily: C.font }}>
                  Delete it
                </button>
                <button onClick={() => setConfirming(null)}
                  style={{ background: "transparent", color: C.text, border: `1px solid ${C.border}`, borderRadius: 999, padding: "13px 22px", fontSize: 11.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", fontFamily: C.font }}>
                  Keep it
                </button>
              </div>
            </div>
          )}
          {building && !confirming && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1 }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button onClick={() => setConfirming("remove")}
                  style={{ background: "none", border: "none", color: C.faint, fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", fontFamily: C.font, padding: 0 }}>
                  Delete
                </button>
                <button onClick={onClose}
                  style={{ marginLeft: "auto", background: "transparent", color: C.text, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 18px", fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", fontFamily: C.font }}>
                  Done
                </button>
                <button disabled={!allReady || !!busy}
                  onClick={() => setConfirming("submit")}
                  title={allReady ? "" : "Every piece needs an approved design first"}
                  style={{ background: "#fff", color: C.bg, border: "none", borderRadius: 10, padding: "12px 20px", fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: allReady ? "pointer" : "default", opacity: allReady ? 1 : 0.4, fontFamily: C.font }}>
                  It&rsquo;s final
                </button>
              </div>
              <span style={{ fontSize: 11, color: C.faint, lineHeight: 1.5 }}>
                Saves as you go. Mark it final when it&rsquo;s ready for the store; changes are still fine after that, until it goes live.{!allReady && drop.slots.length > 0 ? " Every piece needs an approved design first." : ""}{noSizes > 0 ? ` ${noSizes} piece${noSizes === 1 ? " has" : "s have"} no sizes yet.` : ""}
              </span>
            </div>
          )}
          {drop.status === "ready" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1 }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <span style={{ fontSize: 12.5, color: C.muted, lineHeight: 1.5, flex: 1 }}>Final. We&rsquo;re setting up the store from this. Changes are still fine: we see each one.</span>
                <button onClick={onClose}
                  style={{ background: "transparent", color: C.text, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 18px", fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", fontFamily: C.font }}>
                  Done
                </button>
              </div>
            </div>
          )}
          {drop.status === "cut" && (
            drop.payable?.state === "paid" ? (
              <span style={{ fontSize: 12.5, fontWeight: 800, color: C.green, letterSpacing: "0.04em" }}>Paid in full. It&rsquo;s in production. Thank you!</span>
            ) : drop.payable?.state === "ready" && drop.payable.paymentLink ? (
              <>
                <a href={drop.payable.paymentLink} target="_blank" rel="noopener noreferrer"
                  style={{ background: "#fff", color: C.bg, borderRadius: 999, padding: "13px 26px", fontSize: 11.5, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", textDecoration: "none", fontFamily: C.font }}>
                  Pay Now{drop.payable.total ? ` · $${Math.round(drop.payable.total - (drop.payable.paid || 0)).toLocaleString()}` : ""}
                </a>
                <span style={{ fontSize: 11.5, color: C.muted }}>Invoice {drop.payable.invoiceNumber ? `#${drop.payable.invoiceNumber}` : ""} is ready. It&rsquo;s in production.</span>
              </>
            ) : (
              <span style={{ fontSize: 12, color: C.muted, lineHeight: 1.5 }}>It&rsquo;s in production. Your invoice is on its way.</span>
            )
          )}
        </div>
      </div>
    </div>
  );
}

const DEFAULT_SIZES = ["S", "M", "L", "XL", "2XL", "3XL"];

// ── The add-lines browser (Aug 24 2026 — Jon: "this catalog list is
//    painful… needs to feel like the catalog"). Shop-style: search, source
//    tabs (catalog / pipeline / studio), image-first grid, newest-first
//    with A–Z toggle. Tap a card to add it. ────────────────────────────
function ReleasePicker({ board, mockups, reruns, pipeline, studio, briefThumb, hasSlots, busy, onAdd, onDone }: {
  board: any[]; mockups: any[]; reruns: any[]; pipeline: any[]; studio: any[];
  briefThumb: (b: any) => string | null; hasSlots: boolean; busy: string | null;
  onAdd: (body: any, id: string) => Promise<void>; onDone: () => void;
}) {
  // "From the board" (mig 217) leads when he has a board; it replaces Studio
  type Tab = "board" | "catalog" | "pipeline" | "studio";
  const [tab, setTab] = useState<Tab>(board.length ? "board" : "catalog");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"recent" | "az">("recent");

  const all = useMemo(() => {
    const rows: { id: string; name: string; thumb: string | null; meta: string; metaColor: string; date: string; tab: string; body: any }[] = [];
    for (const c of board) rows.push({ id: c.id, name: c.name || (c.itemNo != null ? `#${String(c.itemNo).padStart(2, "0")}` : "Untitled"), thumb: c.thumb ? thumbSrc(c.thumb) : null, meta: c.itemNo != null ? `#${String(c.itemNo).padStart(2, "0")} · as is` : "as is", metaColor: C.green, date: String(1e6 - (c.itemNo || 0)).padStart(7, "0"), tab: "board", body: { cardId: c.id } });
    for (const m of mockups) rows.push({ id: m.productId, name: m.name, thumb: m.thumb_id ? thumbSrc(m.thumb_id) : null, meta: "never run", metaColor: C.amber, date: m.created_at || "", tab: "catalog", body: { productId: m.productId } });
    for (const it of reruns) rows.push({ id: it.id, name: it.name, thumb: it.thumb_id ? thumbSrc(it.thumb_id) : null, meta: it.qty ? `last run ${it.qty.toLocaleString()}` : "past run", metaColor: C.muted, date: it.created_at || "", tab: "catalog", body: { itemId: it.id, rerun: true } });
    for (const it of pipeline) rows.push({ id: it.id, name: it.name, thumb: it.thumb_id ? thumbSrc(it.thumb_id) : null, meta: it.status === "in_stock" ? "ready now" : it.eta ? landsWord(it.eta) : "in flight", metaColor: it.status === "in_stock" ? C.green : C.muted, date: it.created_at || "", tab: "pipeline", body: { itemId: it.id } });
    for (const b of studio) rows.push({ id: b.id, name: b.title || "Untitled", thumb: briefThumb(b), meta: "from the studio", metaColor: C.blue, date: b.last_activity_at || b.updated_at || "", tab: "studio", body: { briefId: b.id } });
    return rows;
  }, [board, mockups, reruns, pipeline, studio]);

  const counts: Record<Tab, number> = { board: all.filter(r => r.tab === "board").length, catalog: all.filter(r => r.tab === "catalog").length, pipeline: all.filter(r => r.tab === "pipeline").length, studio: all.filter(r => r.tab === "studio").length };
  // tabs with something in them (Board / Studio only when they have cards)
  const tabs = (["board", "catalog", "pipeline", "studio"] as Tab[]).filter(t => t === "catalog" || t === "pipeline" || counts[t] > 0);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let rows = all.filter(r => r.tab === tab && (!needle || r.name.toLowerCase().includes(needle)));
    rows = sort === "az"
      ? [...rows].sort((a, b) => a.name.localeCompare(b.name))
      : [...rows].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return rows;
  }, [all, tab, q, sort]);

  if (!all.length) {
    return <div style={{ fontSize: 12, color: C.faint }}>{hasSlots ? "Everything you can add is already on it." : "Nothing to add yet. Cards you mark As is on your board land here."}</div>;
  }
  const chip = (on: boolean): any => ({ borderRadius: 999, border: on ? "1px solid #fff" : `1px solid ${C.border}`, background: on ? "#fff" : "transparent", color: on ? C.bg : C.muted, fontFamily: C.mono, fontSize: 10.5, fontWeight: 700, padding: "7px 13px", cursor: "pointer", whiteSpace: "nowrap" as const });
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {tabs.map(t => (
          <button key={t} onClick={() => setTab(t)} style={chip(tab === t)}>
            {t === "board" ? "From the board" : t === "catalog" ? "Catalog" : t === "pipeline" ? "Pipeline" : "Studio"} {counts[t] > 0 ? `· ${counts[t]}` : ""}
          </button>
        ))}
        <button onClick={() => setSort(sort === "recent" ? "az" : "recent")} style={{ ...chip(false), marginLeft: "auto" }}>{sort === "recent" ? "newest ↓" : "A–Z"}</button>
        <button onClick={onDone} style={{ background: "none", border: "none", color: C.faint, fontSize: 16, cursor: "pointer", lineHeight: 1 }} aria-label="Close picker">×</button>
      </div>
      <input value={q} onChange={e => setQ(e.target.value)} autoFocus placeholder="Search your stuff…"
        style={{ width: "100%", boxSizing: "border-box", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, color: C.text, fontSize: 13, padding: "11px 13px", outline: "none", fontFamily: C.font }} />
      {shown.length === 0 ? (
        <div style={{ fontSize: 12, color: C.faint, padding: "8px 0" }}>Nothing {q ? `matching \u201C${q}\u201D` : "here"}{tab !== "catalog" ? ` in the ${tab}` : ""}.</div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(128px, 1fr))", gap: 10, maxHeight: 380, overflowY: "auto", paddingRight: 2 }}>
          {shown.map(r => (
            <button key={r.id} disabled={busy === r.id} onClick={() => onAdd(r.body, r.id)}
              style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 0, overflow: "hidden", cursor: "pointer", textAlign: "left", fontFamily: C.font, color: C.text, opacity: busy === r.id ? 0.5 : 1 }}>
              <div style={{ background: "#fff", aspectRatio: "1", display: "flex", alignItems: "center", justifyContent: "center" }}>
                {r.thumb
                  ? <img src={r.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" style={{ width: "100%", height: "100%", objectFit: "cover" }} onError={(e: any) => { e.target.style.display = "none"; }} />
                  : <span style={{ color: "#bbb", fontSize: 10 }}>No preview</span>}
              </div>
              <div style={{ padding: "8px 10px 10px" }}>
                <div style={{ fontSize: 11.5, fontWeight: 800, textTransform: "uppercase", lineHeight: 1.25, overflow: "hidden", display: "-webkit-box", WebkitBoxOrient: "vertical" as any, WebkitLineClamp: 2 }}>{r.name}</div>
                <div style={{ fontSize: 9.5, fontFamily: C.mono, color: r.metaColor, marginTop: 4, fontWeight: 700 }}>{r.meta}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
