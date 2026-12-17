"use client";
// ── JOB DETAIL V2 (parallel scaffold, Jul 25 2026) ────────────────────────────
// A tabless, stage-ordered job canvas — the Track-2 rebuild. Reached via ?v2=1 on
// the job detail so it's fully isolated from the live page (page.tsx branches to
// it after the data is loaded; same job/items/payments/contacts, new shell).
//
// Model: header (state + money + route/address/created) → spine → 4 workflow
// blocks (Products gallery · Client · Production · Logistics). Tapping a gallery
// card opens the ITEM WORKSHEET — a proof-editor-style overlay you flip between
// items with ‹ › (mount-one-show-one, never unmounts), with the task you came to
// do (Build · Cost · Art · Blank) as sub-tabs. Editing panels are read views in
// this scaffold; the real editors (ProductBuilder / CostingTab / ArtTab) wire in
// next. See memory: project_cost_qty_single_source_plan.
import React, { useState, useEffect } from "react";
import { T, font, mono, sortSizes } from "@/lib/theme";
import { createClient } from "@/lib/supabase/client";
import { isCostingLocked } from "@/lib/costing-lock";
import { logJobActivity } from "@/components/JobActivityPanel";
import { resolveRecipientEmails } from "@/lib/recipients";
import { findRouteMismatchedBoxes, relabelBoxesInbound } from "@/lib/handoff";
import { calcCostProduct, blankCostTotals, buildPrintersMap, lookupPrintPrice as sharedLookupPrintPrice, lookupTagPrice as sharedLookupTagPrice, effectiveShipRate, needsBlankBuy } from "@/lib/pricing";
import { DecorationPanel as DecorationPanelRaw } from "./DecorationPanel";
import { ProofModal as ProofModalRaw } from "./ArtTab";
import {
  SSPicker as SSPickerRaw, ASColourPicker as ASColourPickerRaw, LAApparelPicker as LAApparelPickerRaw,
  FavoritesPicker as FavoritesPickerRaw, OtherPicker as OtherPickerRaw, CottonCollectivePicker as CottonCollectivePickerRaw,
  applyBlankToItem, fleeceFlag, FLEECE_GARMENTS, distribute, DEFAULT_CURVE,
} from "./BuySheetTab";
import { parsePsd } from "./ProcessingTab";
import { EditSizesModal as EditSizesModalRaw } from "./EditSizesModal";
import SizeGrid from "@/components/SizeGrid";
import RfqModalRaw from "@/components/RfqModal";
import ItemWorkOrders from "@/components/studio/ItemWorkOrders";
import MoveItemDialog from "@/components/MoveItemDialog";
import { parseSizeMatrix } from "@/lib/size-grid";
import { uploadToDrive, registerFileInDb } from "@/lib/drive-upload-client";
import { sendQuoteAndProofs, defaultRecipient } from "@/lib/job/quote-actions";
import { pushInvoiceToQB, recordPayment, cyclePaymentStatus, deletePayment, refreshPayLink, unlinkQBCustomer } from "@/lib/job/invoice-actions";
import { QBCustomerChooser } from "@/components/QBCustomerChooser";
import { InvoiceVarianceReviewModal } from "@/components/InvoiceVarianceReviewModal";
import { deriveInvoice } from "@/lib/job/invoice-derive";
import { invoiceLineQtys, sumForwarded } from "@/lib/job/billable-qtys";
import { DestinationsPanel } from "@/components/DestinationsPanel";
import { loadJobShipTo, type ShipTo } from "@/lib/destinations";
import { BlankRepOrderModal } from "@/components/BlankRepOrderModal";
import { loadBlankRepOrders, type BlankRepOrder } from "@/lib/blank-rep-order";
import { applyPoSentToVendorItems, revertPoSentFromVendorItems } from "@/lib/po-actions";
import { recalcJobPhase } from "@/lib/job-phase-recalc";
import { PROOF_RENDERER_VERSION } from "@/lib/proof-client";
import { clientShippingRoutes } from "@/lib/tenants";
import { useIsMobile } from "@/lib/useIsMobile";
import { backOrigin } from "@/lib/back-nav";
import { patchJobTypeMeta } from "@/lib/job-type-meta";
import { useConfirm } from "@/components/useConfirm";
import { similarClients } from "@/lib/client-match";
import { calculatePriority, todayStr } from "@/lib/dates";
import { PRODUCTION_STAGES, releaseFor, itemDrift } from "@/lib/po-release";
import { SHIP_METHODS } from "@/lib/ship-methods";
import { proofCounts, needsProof, carriedApproved, carriedFrom, hasApprovedProof } from "@/lib/proof-gate";
import { suggestPoField, poSuggestionsFor, type PoFieldKey } from "@/lib/po-suggest";
import { findCostProd, findCostProdIndex } from "@/lib/cost-prod-match";

// Single-source S3 (Sep 5 2026): quantities are NEVER persisted into
// costing_data — buy_sheet_lines owns them and every money surface overlays
// from there (a stored copy frozen at write time was the 2608-023 drift
// class). Stored blankCosts remain (fallback-only) until their retirement.
const stripQtyCopies = (cps: any[]) => (cps || []).map(({ qtys, totalQty, ...rest }: any) => rest);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DecorationPanel: any = DecorationPanelRaw; // .jsx — bypass narrow inferred prop types
const ProofModal: any = ProofModalRaw;           // .jsx — same
const EditSizesModal: any = EditSizesModalRaw;   // .jsx — same
const RfqModal: any = RfqModalRaw;               // .jsx — same
const SSPicker: any = SSPickerRaw, ASColourPicker: any = ASColourPickerRaw, LAApparelPicker: any = LAApparelPickerRaw,
  FavoritesPicker: any = FavoritesPickerRaw, OtherPicker: any = OtherPickerRaw, CottonCollectivePicker: any = CottonCollectivePickerRaw;
// Same source labels/colors as the classic add-item modal (ProductBuilder).
const PICKER_SOURCES: [string, string, string, string][] = [
  ["ss", "S&S Activewear", "#b65722", "#fff"], ["as", "AS Colour", "#000", "#fff"], ["la", "LA Apparel", "#fff", "#000"],
  ["cc", "Cotton Collective", "#2d6b4f", "#fff"], ["fav", "House Party Favorites", "", ""], ["other", "Other", "", ""],
];

// Money shows CENTS — internal totals must read identical to QB/the hub
// (whole-dollar rounding made matching numbers look like mismatches).
const fmtMoney = (n: number) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDT = (iso: string) => iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
// thumbByItem holds a Drive file_id (not a URL) — build the thumbnail endpoint URL.
// &pv=2: the PSD embedded-preview fallback (Dec 14 2026) — busts browser
// caches still holding the old 10-minute "No preview" answer.
const thumbSrc = (id: string, full = false) => id ? `/api/files/thumbnail?id=${id}${full ? "" : "&thumb=1&pv=2"}` : "";
// Stack an address into mailing-label lines: name / street+suite / city, ST ZIP.
// Respects existing newlines; also splits a one-line comma address on the trailing "ST ZIP".
const addrLines = (addr: string): string[] => {
  if (!addr) return [];
  const out: string[] = [];
  for (let raw of (addr.includes("\n") ? addr.split("\n") : [addr])) {
    raw = raw.trim(); if (!raw) continue;
    const parts = raw.split(",").map(p => p.trim()).filter(Boolean);
    if (parts.length >= 3 && /^[A-Za-z]{2}\s+\d{5}/.test(parts[parts.length - 1])) {
      const stateZip = parts.pop(); const city = parts.pop();
      out.push(parts.join(", ")); out.push(`${city}, ${stateZip}`);
    } else out.push(raw);
  }
  return out;
};
const sumQ = (o: any) => Object.values(o || {}).reduce((a: number, v: any) => a + (Number(v) || 0), 0);
const qtyOf = (it: any) => Number(it?.totalQty) || sumQ(it?.qtys);

const PHASE_HERO: Record<string, { eyebrow: string; title: string; sub: string }> = {
  intake:      { eyebrow: "In intake",       title: "Setting up",         sub: "Building the order — products, sizes, and pricing." },
  pending:     { eyebrow: "With the client", title: "Waiting on client",  sub: "Quote and proofs are out. Production starts once approved and paid." },
  ready:       { eyebrow: "Cleared to make", title: "Ready to make",      sub: "Approved and paid. Order blanks and send the POs." },
  production:  { eyebrow: "At the presses",  title: "In production",      sub: "At the vendor. The House watches the clocks; the dock takes it at landing." },
  receiving:   { eyebrow: "Inbound",         title: "Coming to the dock", sub: "Shipped from the vendor — receiving confirms quantities." },
  fulfillment: { eyebrow: "On the floor",    title: "Fulfillment",        sub: "Received at HPD — staging, packing, shipping." },
  complete:    { eyebrow: "Closed",          title: "Complete",           sub: "Delivered." },
  on_hold:     { eyebrow: "Locked",          title: "On hold",            sub: "Manually held. Resume to recalculate the phase." },
};
const ROUTE_LABEL: Record<string, string> = { drop_ship: "Drop ship", ship_through: "Ship-through", stage: "Stage" };
const ROUTE_SUB: Record<string, string> = { drop_ship: "Vendor → client", ship_through: "→ HPD → client", stage: "→ HPD → fulfillment" };
// Blank purchasing is a job-level action — it lives in Purchasing & Production
// (per-item or bulk), not per-item here. The modal is per-product work only.
const TASKS = [["build", "Build"], ["cost", "Cost"], ["art", "Art"]] as const;
// Minimal add-product options (manual entry; full catalog pickers stay in the Studio/classic).
const ADD_SIZES = ["S", "M", "L", "XL", "2XL", "3XL", "OSFA"];
// Full garment-type list — classic ProductBuilder's dropdown + accessory
// (all valid per mig 020; drives the QB Product/Service mapping).
const GARMENT_TYPES = ["accessory", "bandana", "banner", "beanie", "crewneck", "custom", "flag", "hat", "hoodie", "jacket", "koozie", "lighter", "longsleeve", "pants", "patch", "pin", "poster", "samples", "shorts", "socks", "sticker", "tee", "tote", "towel", "water_bottle"];
const ADD_GARMENTS: [string, string][] = GARMENT_TYPES.map(t => [t, t.replace(/_/g, " ")]);

export function JobDetailV2({ job: jobProp, items: itemsProp = [], payments: paymentsProp = [], contacts = [], thumbByItem = {}, shipTo: shipToProp = null }: any) {
  // Local state so edits reflect live; reseeds if the parent reloads. Note:
  // costing_data mutations are shown via the decoState overlay (not job here),
  // so cpFor(job) stays the DB baseline — don't mutate job.costing_data locally.
  const [job, setJob] = useState<any>(jobProp);
  useEffect(() => { setJob(jobProp); }, [jobProp]);
  const [items, setItems] = useState<any[]>(itemsProp);
  useEffect(() => { setItems(itemsProp); }, [itemsProp]);
  // The project's ship-to (client address book, mig 180). Logistics edits it.
  const [shipTo, setShipTo] = useState<ShipTo | null>(shipToProp);
  useEffect(() => { setShipTo(shipToProp); }, [shipToProp]);
  const [payments, setPayments] = useState<any[]>(paymentsProp);
  useEffect(() => { setPayments(paymentsProp); }, [paymentsProp]);
  // Once the shipped-qty review is finalized, the invoice bills delivered
  // quantities (lib/job/billable-qtys). Warehouse routes need the ledger's
  // forwards for that, so load them; null = not loaded yet.
  const varianceFinal = !!(job?.type_meta?.qb_variance_pushed_at || job?.type_meta?.stripe_variance_pushed_at);
  const [fwdByItem, setFwdByItem] = useState<Record<string, Record<string, number>> | null>(null);
  useEffect(() => {
    if (!varianceFinal || !job?.id) { setFwdByItem(null); return; }
    let live = true;
    (createClient().from("movements") as any).select("item_id, type, qtys").eq("job_id", job.id).eq("type", "forward")
      .then(({ data, error }: any) => {
        if (!live) return;
        // A failed read bills without forwards (received → shipped → ordered)
        // rather than leaving the card stuck on a false "in sync".
        const grouped: Record<string, any[]> = {};
        for (const m of (error ? [] : data) || []) (grouped[m.item_id] ||= []).push(m);
        const out: Record<string, Record<string, number>> = {};
        for (const [iid, ms] of Object.entries(grouped)) out[iid] = sumForwarded(ms);
        setFwdByItem(out);
      }, () => { if (live) setFwdByItem({}); });
    return () => { live = false; };
  }, [varianceFinal, job?.id]);
  const [localContacts, setLocalContacts] = useState<any[]>(contacts);
  // The contacts PROP is the classic page's FLAT shape ({...contact, role_on_job})
  // — no job_contacts id, so × can't target the join row and the list renders
  // "no email". Re-hydrate the nested shape (jc row + contacts(*)) on mount;
  // addContact already refreshes in this same shape.
  useEffect(() => {
    if (!job?.id) return;
    createClient().from("job_contacts").select("*, contacts(*)").eq("job_id", job.id).then(({ data }: any) => { if (data) setLocalContacts(data); });
  }, [job?.id]);
  useEffect(() => { setLocalContacts(contacts); }, [contacts]);
  const locked = isCostingLocked(job);
  // Revise COSTS on an invoiced job without touching what was invoiced (Dec
  // 2026: ICON re-quoted screens on HPD-2612-019 after the invoice went out).
  // Every cost edit re-derives sell from cost + margin, so opening costs alone
  // would have moved the invoiced prices. Entering this mode pins each item's
  // sell at its current value (costProd.sellOverride, the existing invoice-truth
  // control) and then lets decoration, blank and shipping-buffer COSTS change.
  // Margin, qty, names and prices stay locked; only the margin moves.
  const [costRevise, setCostRevise] = useState(false);
  const costsLocked = locked && !costRevise;

  // Decorator pricing → printers map, for the shared cost engine (decoration cost).
  const [printers, setPrinters] = useState<Record<string, any>>({});
  const [decoratorRecords, setDecoratorRecords] = useState<any[]>([]);
  useEffect(() => {
    createClient().from("decorators").select("*").order("name").then(({ data }: any) => { if (data) { setPrinters(buildPrintersMap(data)); setDecoratorRecords(data); } });
  }, []);
  const lookupPrint = (pk: string, qty: number, colors: number) => sharedLookupPrintPrice(printers, pk, qty, colors);
  const lookupTag = (pk: string, qty: number) => sharedLookupTagPrice(printers, pk, qty);

  // Decoration edits (vendor, print locations, share groups, finishing/setup/
  // specialty) live in costing_data.costProds. decoState overlays the DB copy so
  // edits show instantly; the debounced flush writes them back surgically +
  // recomputes items.sell_per_unit. Never touches qty/blankCost drift-wise —
  // those come from buy_sheet_lines / items via the assembler.
  const [decoState, setDecoState] = useState<Record<string, any>>({});
  const [pullingPsds, setPullingPsds] = useState(false);
  const psdAutoRan = React.useRef(false);
  const persistTimer = React.useRef<any>(null);
  const pendingRef = React.useRef<Record<string, any>>({});
  // Refs mirror live state so the debounced flush (a stale render closure) reads
  // the CURRENT deco edits + items, not the snapshot from when it was scheduled.
  const decoStateRef = React.useRef(decoState); decoStateRef.current = decoState;
  const isMobile = useIsMobile();
  // origin resolved once on mount (sessionStorage; see lib/back-nav)
  const [back, setBack] = useState<{ label: string; go: () => void }>({ label: "Projects", go: () => { window.location.href = "/projects"; } });
  useEffect(() => { setBack(backOrigin("/projects", "Projects", { exclude: /^\/jobs\// })); }, []);
  // ── GUIDE MODE (Jon, for the team cutover): every section explains itself
  // on first landing. 'Got it' hides all guides; the ? pill in the header
  // brings them back any time. Persisted per browser.
  const [guide, setGuide] = useState(true);
  useEffect(() => { try { if (localStorage.getItem("jobv2_guide") === "off") setGuide(false); } catch {} }, []);
  const setGuidePersist = (on: boolean) => { setGuide(on); try { localStorage.setItem("jobv2_guide", on ? "on" : "off"); } catch {} };
  const tip = (text: React.ReactNode) => guide ? (
    <div style={{ borderLeft: `3px solid ${T.border}`, padding: "6px 12px", margin: "2px 0 14px", fontSize: 12.5, color: T.muted, lineHeight: 1.55 }}>{text}</div>
  ) : null;
  const itemsRef = React.useRef(items); itemsRef.current = items;

  // ── NO SILENT SAVE FAILURES (house rule): every write path surfaces a red
  // toast on error. Saves stay silent on success. ──
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const saveErrTimer = React.useRef<any>(null);
  // DESIGN.md: no browser confirm()/alert() — styled confirm + the save toast
  const [confirmDlg, confirmEl] = useConfirm();
  const failed = (msg: string, e?: any) => {
    console.error("[JobV2] " + msg, e);
    setSaveErr(msg);
    clearTimeout(saveErrTimer.current);
    saveErrTimer.current = setTimeout(() => setSaveErr(null), 6000);
  }
  // Summary refresh — THE idiom for every pricing-input write (12 sites). It
  // used to be fire-and-forget with .catch(() => {}); a lapsed-session 401 or
  // a blip vanished silently and grossRev sat stale until the cron caught it
  // (HPD-2608-037, Aug 27). Now: retry once, then SHOW the failure.
  const refreshFinancials = async () => {
    for (let i = 0; i < 2; i++) {
      try { const r = await fetch(`/api/jobs/${job.id}/refresh-financials`, { method: "POST", keepalive: true }); if (r.ok) return; } catch { /* retry */ }
      await new Promise(res => setTimeout(res, 1500));
    }
    failed("Pricing summary didn't refresh — reload the job to check the totals");
  };
;

  // Job activity feed (read-only).
  const [activity, setActivity] = useState<any[]>([]);
  useEffect(() => {
    if (!job?.id) return;
    createClient().from("job_activity").select("message, created_at, type").eq("job_id", job.id).order("created_at", { ascending: false }).limit(40).then(({ data }: any) => { if (data) setActivity(data); });
  }, [job?.id]);

  // Item files (art / mockups / proofs / print-ready) for the Art tab — live
  // (non-superseded) only, grouped by item. Full rows: ProofModal needs id /
  // mime_type / drive_link; the revised-proof nudge needs revision_pending_send.
  const FILE_COLS = "id, item_id, file_name, stage, drive_file_id, drive_link, mime_type, approval, revision_pending_send, created_at";
  const [filesByItem, setFilesByItem] = useState<Record<string, any[]>>({});
  // The proof each item is currently on: approved if there is one, else the
  // latest sent (lib/proof-versions). The PDF is rendered from this on demand.
  const [proofByItem, setProofByItem] = useState<Record<string, any>>({});
  const reloadAllFiles = () => {
    // Read CURRENT items (ref), not itemsProp — items created this session
    // (PSD drop / pickers) must keep their files across reloads.
    const ids = (itemsRef.current || itemsProp || []).map((i: any) => i.id).filter(Boolean);
    if (!ids.length) return;
    createClient().from("proof_versions").select("id, item_id, version, state, approved_at, approval_source, sent_at, mockup_drive_file_id")
      .in("item_id", ids).in("state", ["approved", "sent", "draft"]).is("superseded_at", null)
      .order("version", { ascending: false })
      .then(({ data }: any) => {
        const m: Record<string, any> = {};
        // The newest live version is the one that counts — a retired one is
        // history, and showing it next to a "not started" header is how the
        // screen ends up contradicting itself.
        for (const v of (data || [])) if (!m[v.item_id]) m[v.item_id] = v;
        setProofByItem(m);
      });
    createClient().from("item_files").select(FILE_COLS).in("item_id", ids).is("superseded_at", null).order("created_at").then(({ data }: any) => {
      if (!data) return;
      const m: Record<string, any[]> = {};
      data.forEach((f: any) => { (m[f.item_id] ||= []).push(f); });
      setFilesByItem(m);
    });
  };
  useEffect(() => { reloadAllFiles(); }, [itemsProp]);

  // Frozen forward packing slips = this job's outbound shipments (v2 shipping).
  const [forwardSlips, setForwardSlips] = useState<{ id: string; tracking: string | null; createdAt: string }[]>([]);
  useEffect(() => {
    if (!job?.id) return;
    createClient().from("shipment_lines").select("shipment_id, shipments(id, tracking, created_at, direction)").eq("job_id", job.id).then(({ data }: any) => {
      const m = new Map<string, any>();
      (data || []).forEach((l: any) => { const s = l.shipments; if (s?.direction === "outbound" && !m.has(s.id)) m.set(s.id, { id: s.id, tracking: s.tracking, createdAt: s.created_at }); });
      setForwardSlips(Array.from(m.values()).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || "")));
    });
  }, [job?.id]);

  // Tenant warehouse address (ship-to for ship_through/stage routes).
  const [warehouseAddr, setWarehouseAddr] = useState("");
  useEffect(() => {
    if (!job?.company_id) return;
    createClient().from("companies").select("name, warehouse_address").eq("id", job.company_id).single().then(({ data }: any) => {
      if (data?.warehouse_address) setWarehouseAddr((data.name ? data.name + "\n" : "") + data.warehouse_address);
    });
  }, [job?.company_id]);

  // Art upload → Google Drive via /api/files (per item, per stage). On success,
  // re-pull the item's files so the grid updates.
  // Art drop zone: which item's zone has a drag over it, and "2 of 5" progress.
  const [artDragOver, setArtDragOver] = useState<string | null>(null);
  const [uploadProg, setUploadProg] = useState<{ done: number; total: number } | null>(null);
  // Dropped files show as tiles IMMEDIATELY (waiting → % → the real file, or
  // Failed), so an upload is never invisible (Jon, Dec 14 2026).
  type PendingUp = { key: string; name: string; stage: string; pct: number | null; error?: string };
  const [pendingUp, setPendingUp] = useState<Record<string, PendingUp[]>>({});
  const [uploadingItem, setUploadingItem] = useState<string | null>(null);
  const uploadArt = async (item: any, stage: string, file: File, onProgress?: (pct: number) => void): Promise<string | null> => {
    if (!file) return "No file";
    setUploadingItem(item.id);
    try {
      // Chunked Drive session upload (same path as PSD drops) — the old
      // single-POST /api/files hit Vercel's ~4.5MB body cap, so any real
      // print file failed with "Art upload failed" on prod (Taylor, Jul 29).
      // /api/drive/register keeps full /api/files parity: same-stage
      // supersede, proof approval carry, item drive_link auto-set.
      const driveFile: any = await (uploadToDrive as any)({
        blob: file, fileName: file.name, mimeType: file.type || "application/octet-stream",
        itemId: item.id, clientName: job?.clients?.name || "", projectTitle: job?.title || "", itemName: item.name || "",
        onProgress,
      });
      await registerFileInDb({
        ...driveFile, itemId: item.id, stage,
        fileName: file.name, mimeType: file.type || "application/octet-stream", fileSize: file.size,
      });
      const { data }: any = await createClient().from("item_files").select(FILE_COLS).eq("item_id", item.id).is("superseded_at", null).order("created_at");
      setFilesByItem(m => ({ ...m, [item.id]: data || [] }));
      return null;
    } catch (e: any) { failed(`Upload failed: ${file.name}`, e); return e?.message || "Upload failed"; }
    finally { setUploadingItem(null); }
  };
  // Drop art, the stage is GUESSED from the file (Jon, Dec 14 2026: no more
  // pick-a-type-then-upload). Extension first, then the name: PSD/TIFF print,
  // AI/EPS/SVG vector, a PDF is a vector unless it's named proof/mockup, an
  // image is the mockup when named so (or it's the only image and the item has
  // none yet), else client art. Wrong guesses are fixed on the tile's label.
  const guessStage = (name: string, ctx: { hasMockup: boolean; imagesInDrop: number }) => {
    const n = name.toLowerCase();
    const ext = (/\.([a-z0-9]+)$/.exec(n)?.[1]) || "";
    const says = (re: RegExp) => re.test(n);
    if (["psd", "psb", "tif", "tiff"].includes(ext)) return "print_ready";
    if (["ai", "eps", "svg"].includes(ext)) return "vector";
    if (ext === "pdf") return says(/proof/) ? "proof" : says(/mock/) ? "mockup" : "vector";
    if (["png", "jpg", "jpeg", "webp", "gif", "heic"].includes(ext)) {
      if (says(/mock/)) return "mockup";
      if (says(/print|sep|film|final/)) return "print_ready";
      if (says(/client|ref|inspo|sketch/)) return "client_art";
      return !ctx.hasMockup && ctx.imagesInDrop === 1 ? "mockup" : "client_art";
    }
    return "client_art";
  };
  const uploadMany = async (item: any, list: File[]) => {
    const files = list.filter(Boolean);
    if (!files.length) return;
    if (uploadingItem) { failed("Still uploading - drop the next files when this finishes"); return; }
    const isImg = (f: File) => /\.(png|jpe?g|webp|gif|heic)$/i.test(f.name);
    const ctx = { hasMockup: (filesByItem[item.id] || []).some((f: any) => f.stage === "mockup"), imagesInDrop: files.filter(isImg).length };
    // One mockup per item (a new one replaces the old), so only the first
    // file guessed as a mockup in a drop takes it; the rest land as client art.
    let mockupTaken = false;
    const plan = files.map((f, i) => {
      let stage = guessStage(f.name, ctx);
      if (stage === "mockup") { if (mockupTaken) stage = "client_art"; mockupTaken = true; }
      return { file: f, stage, key: `${Date.now()}-${i}-${f.name}` };
    });
    const patch = (key: string, p: Partial<PendingUp> | null) => setPendingUp(m => ({
      ...m, [item.id]: (m[item.id] || []).flatMap(x => x.key !== key ? [x] : p === null ? [] : [{ ...x, ...p }]),
    }));
    // Every file shows now, waiting its turn; failures from an earlier drop clear.
    setPendingUp(m => ({ ...m, [item.id]: plan.map(p => ({ key: p.key, name: p.file.name, stage: p.stage, pct: null })) }));
    setUploadProg({ done: 0, total: plan.length });
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      patch(p.key, { pct: 0 });
      const err = await uploadArt(item, p.stage, p.file, pct => patch(p.key, { pct }));
      patch(p.key, err ? { error: err, pct: null } : null);   // done → the real tile replaces it
      setUploadProg({ done: i + 1, total: plan.length });
    }
    setUploadProg(null);
  };
  const retagFile = async (item: any, f: any, stage: string) => {
    if (stage === f.stage) return;
    const mockup = stage === "mockup" ? (filesByItem[item.id] || []).find((x: any) => x.stage === "mockup" && x.id !== f.id) : null;
    if (mockup && !await confirmDlg({ title: "Replace the mockup?", message: `An item has one mockup. "${mockup.file_name}" comes off this item and "${f.file_name}" becomes the mockup.`, confirmLabel: "Replace mockup" })) return;
    try {
      const res = await fetch("/api/files/stage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fileId: f.id, stage }) });
      if (!res.ok) { failed("File type not changed", (await res.json().catch(() => ({})))?.error || res.status); return; }
      const { data }: any = await createClient().from("item_files").select(FILE_COLS).eq("item_id", item.id).is("superseded_at", null).order("created_at");
      setFilesByItem(m => ({ ...m, [item.id]: data || [] }));
    } catch (e) { failed("File type not changed", e); }
  };
  // Delete a file from the worksheet strip — removes the item_files row and the
  // Drive file (the API keeps the Drive copy if another item still references
  // it, e.g. duplicated items sharing art).
  const deleteFile = async (item: any, f: any) => {
    if (!await confirmDlg({ title: "Delete this file?", message: `"${f.file_name}" comes off this item and out of the Drive folder.`, confirmLabel: "Delete file" })) return;
    try {
      const res = await fetch("/api/files", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fileId: f.id, driveFileId: f.drive_file_id }) });
      if (!res.ok) { failed("File delete failed", await res.text().catch(() => "")); return; }
      const { data }: any = await createClient().from("item_files").select(FILE_COLS).eq("item_id", item.id).is("superseded_at", null).order("created_at");
      setFilesByItem(m => ({ ...m, [item.id]: data || [] }));
    } catch (e) { failed("File delete error", e); }
  };

  const [wsIndex, setWsIndex] = useState<number | null>(null);   // open item worksheet index (null = closed)
  const [wsTask, setWsTask] = useState<string>("build");
  // While an item worksheet is open, a file dropped anywhere OFF the Art panel
  // must not fall through to the browser (Chrome downloads/opens it and the
  // upload silently never happens). Say where to drop instead.
  useEffect(() => {
    if (wsIndex == null) return;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes("Files");
    const inPanel = (e: DragEvent) => !!(e.target as HTMLElement)?.closest?.("[data-art-drop]");
    const over = (e: DragEvent) => { if (hasFiles(e) && !inPanel(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || inPanel(e)) return;
      e.preventDefault();
      failed(wsTask === "art" ? "Drop files on the Art panel to upload them" : "Open the item's Art tab to upload files");
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsIndex, wsTask]);
  // Proof editor (reuses the classic ProofModal — methods/locations/colors/crop/bake).
  const [proofItemId, setProofItemId] = useState<string | null>(null);
  const [proofMode, setProofMode] = useState<"edit" | "preview">("edit");
  // Send-time proof bake: hidden ProofModals mount for stale/never-baked
  // proofs; the send continues once every one reports baked (or timeout).
  const [bakeIds, setBakeIds] = useState<string[] | null>(null);
  const bakeRemainRef = React.useRef<Set<string>>(new Set());
  const bakeResolveRef = React.useRef<(() => void) | null>(null);
  // Bakes run ONE at a time — firing the whole queue at Browserless
  // concurrently rate-limits (429) and every proof past the first few
  // silently never lands (the 12-proof Kill Em case, Aug 7).
  const bakeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const armBakeValve = () => {
    if (bakeTimerRef.current) clearTimeout(bakeTimerRef.current);
    // Valve = 60s of NO PROGRESS (re-armed on every finished bake), so a
    // long queue gets all the time it needs but a wedged render can't
    // stall the send. Firing is LOUD: the gap lands in job activity.
    bakeTimerRef.current = setTimeout(() => {
      if (!bakeResolveRef.current) return;
      const left = bakeRemainRef.current.size;
      console.warn(`[JobV2] proof bake stalled — continuing send without ${left} PDF(s)`);
      try { logJobActivity(job.id, `⚠ ${left} proof PDF${left === 1 ? "" : "s"} failed to bake during send — Drive links may be missing them; sending again re-bakes the missing ones`); } catch {}
      const r = bakeResolveRef.current; bakeResolveRef.current = null; setBakeIds(null); r();
    }, 60000);
  };
  // Approval lives in three places the app reads: the item, its proof file row
  // (what the ordering gate checks) and the proof version. Writing one and not
  // the others is how "Undo approval" left a job still cleared to order.
  const setItemApproval = async (itemId: string, itemName: string, approved: boolean) => {
    const sb = createClient();
    try {
      await (sb.from("items") as any).update({ artwork_status: approved ? "approved" : "not_started" }).eq("id", itemId);
      setItems(prev => prev.map(x => x.id === itemId ? { ...x, artwork_status: approved ? "approved" : "not_started" } : x));
      if (approved) {
        try { await fetch(`/api/items/${itemId}/proof/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "internal" }) }); } catch { /* status still saved */ }
        await (sb.from("item_files") as any).update({ approval: "approved", approved_at: new Date().toISOString() })
          .eq("item_id", itemId).eq("stage", "proof").is("superseded_at", null);
      } else {
        await (sb.from("item_files") as any).update({ approval: "pending", approved_at: null })
          .eq("item_id", itemId).eq("stage", "proof").is("superseded_at", null);
        // Clear the approval fields too. Leaving approved_at behind sent an
        // un-approved proof into the hub payload carrying an approval date.
        await (sb.from("proof_versions") as any)
          .update({ state: "sent", approved_at: null, approved_by: null, approval_source: null })
          .eq("item_id", itemId).eq("state", "approved").is("superseded_at", null);
      }
      const [{ data: v }, { data: fresh }]: any = await Promise.all([
        sb.from("proof_versions").select("id, item_id, version, state, approved_at, approval_source, sent_at, mockup_drive_file_id")
          .eq("item_id", itemId).is("superseded_at", null).order("version", { ascending: false }).limit(1),
        sb.from("item_files").select(FILE_COLS).eq("item_id", itemId).is("superseded_at", null).order("created_at"),
      ]);
      if (v?.[0]) setProofByItem(m => ({ ...m, [itemId]: v[0] }));
      if (fresh) setFilesByItem(m => ({ ...m, [itemId]: fresh }));
      logJobActivity(job.id, approved ? `${itemName} approved internally` : `${itemName} internal approval removed`);
      recalcPhase();
    } catch (e) { failed("Approval not saved", e); }
  };

  // An item with a PROOF VERSION is owned by the version system: its PDF is
  // rendered from the version on demand (approved ones keep their own
  // pdf_drive_file_id), so the legacy "bake a proof file to Drive" never
  // applies. Baking one anyway registered a pending proof file and the server
  // reset artwork approval: FOG's 12-2026 pre-order showed "3 proof PDFs not in
  // Drive" and Bake / the PO send would have un-approved 3 approved proofs
  // (Dec 14 2026).
  const onVersions = (it: any) => !!proofByItem[it.id];
  const bakeProofPdfs = (ids: string[]) => new Promise<void>(resolve => {
    if (!ids.length) return resolve();
    bakeRemainRef.current = new Set(ids);
    bakeResolveRef.current = resolve;
    setBakeIds(ids);
    armBakeValve();
  });
  // Leaving mid-bake kills the remaining renders SILENTLY (the renderers
  // live in this tab). Guard both exits while a bake runs: beforeunload
  // for close/refresh, and a capture-phase click trap for in-app links —
  // those get a styled confirm instead of a quiet half-done state.
  const [leaveTarget, setLeaveTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!bakeIds) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    const onClickCapture = (e: MouseEvent) => {
      const a = (e.target as HTMLElement)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      if (a.target === "_blank" || a.hasAttribute("download")) return; // new-tab/downloads don't unload
      const href = a.getAttribute("href") || "";
      if (!href || href.startsWith("#")) return;
      e.preventDefault(); e.stopPropagation();
      setLeaveTarget(href);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClickCapture, true);
    return () => { window.removeEventListener("beforeunload", onBeforeUnload); document.removeEventListener("click", onClickCapture, true); };
  }, [bakeIds]);
  const confirmLeave = () => {
    const left = bakeRemainRef.current.size;
    try { logJobActivity(job.id, `⚠ Left the page with ${left} proof PDF${left === 1 ? "" : "s"} still baking — Drive is missing them; the next send re-bakes them`); } catch {}
    const href = leaveTarget; setLeaveTarget(null);
    if (href) window.location.assign(href);
  };
  const handleBaked = (id: string) => {
    bakeRemainRef.current.delete(id);
    if (bakeRemainRef.current.size === 0 && bakeResolveRef.current) {
      if (bakeTimerRef.current) clearTimeout(bakeTimerRef.current);
      const r = bakeResolveRef.current; bakeResolveRef.current = null; setBakeIds(null); r();
    } else if (bakeResolveRef.current) {
      armBakeValve();
      // Advance the serial queue — state change mounts the next renderer.
      setBakeIds(prev => prev ? prev.filter(x => bakeRemainRef.current.has(x)) : prev);
    }
  };
  // Catalog picker overlay ("src" = source chooser, else picker key) + assign target.
  const [pickerSrc, setPickerSrc] = useState<string | null>(null);
  const [assignTargetId, setAssignTargetId] = useState<string | null>(null);
  const [clientMenu, setClientMenu] = useState(false); // ⋯ previews/hub menu in the Client block
  // Cost request (RFQ to a decorator / art pricing to a designer) + item ⋯ menu
  const [costReqMenu, setCostReqMenu] = useState(false);
  const [rfqOpen, setRfqOpen] = useState(false);
  const [artReqOpen, setArtReqOpen] = useState(false);
  // ?wo=<id> (the labs@ email's deep link) opens straight onto that order.
  const [artReqWo, setArtReqWo] = useState<string | null>(null);
  useEffect(() => { try { const w = new URLSearchParams(window.location.search).get("wo"); if (w) { setArtReqWo(w); setArtReqOpen(true); } } catch {} }, []);
  const [wsMenu, setWsMenu] = useState(false);
  const [moveItem, setMoveItem] = useState<{ id: string; name: string; mode: "move" | "copy" } | null>(null);
  // Revised-proof re-send (classic nudge: item_files.revision_pending_send).
  const [revisedOpen, setRevisedOpen] = useState(false);
  const [revisedNote, setRevisedNote] = useState("");
  const [revisedSel, setRevisedSel] = useState<Record<string, boolean>>({});
  const [revisedBusy, setRevisedBusy] = useState(false);
  // Every block starts collapsed (Jon, Sep 17 2026) — the hero says what's
  // next; open what you came for. ?tab= deep links and the hero's next-action
  // link still open their block.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (k: string) => setOpen(o => ({ ...o, [k]: !o[k] }));

  // ── Legacy ?tab= deep links (emails, notifications, bookmarks) — map the
  // classic tab names onto V2 blocks: open the block and scroll to it. Old
  // links keep working forever without touching any sender. ──
  useEffect(() => {
    if (typeof window === "undefined") return;
    const tab = new URLSearchParams(window.location.search).get("tab");
    if (!tab) return;
    const map: Record<string, string> = {
      quote: "client", proofs: "client", invoice: "client",
      po: "production", blanks: "production", production: "production",
      builder: "products", costing: "products", art: "products",
    };
    const block = map[tab];
    if (!block) return;
    setOpen(o => ({ ...o, [block]: true }));
    setTimeout(() => document.getElementById(block)?.scrollIntoView({ behavior: "smooth", block: "start" }), 350);
  }, []);

  // Client transaction actions (send quote/proofs, approve, send invoice, record payment).
  const [clientAction, setClientAction] = useState<null | "quote" | "invoice" | "payment">(null);
  const [recips, setRecips] = useState<Record<string, boolean>>({});
  // Manual one-off recipients (Jon, Aug 1) — an invoice sometimes goes to an
  // address that isn't a job contact (client's bookkeeper etc.).
  const [manualEmails, setManualEmails] = useState<string[]>([]);
  const [manualInput, setManualInput] = useState("");
  const [actBusy, setActBusy] = useState(false);
  const [actErr, setActErr] = useState("");
  const [payForm, setPayForm] = useState<{ type: string; amount: string; paid_date: string }>({ type: "full_payment", amount: "", paid_date: "" });
  const [poVendor, setPoVendor] = useState<string | null>(null);
  const [poShipDate, setPoShipDate] = useState("");
  const [poMethod, setPoMethod] = useState("");
  const [expandedVendor, setExpandedVendor] = useState<string | null>(null);
  // vendors ordered online with a card at checkout (mig 227): no PO, one "Ordered" with the card total
  const [online, setOnline] = useState<{ keys: string[]; logged: Record<string, { amount: number; ref: string | null }> }>({ keys: [], logged: {} });
  const [cardIn, setCardIn] = useState<Record<string, { amt: string; ref: string; busy?: boolean; err?: string; editing?: boolean }>>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [contactForm, setContactForm] = useState<{ name: string; email: string; phone: string; role: string } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newProd, setNewProd] = useState<{ name: string; garment_type: string; blank_vendor: string; blank_sku: string; cost: string; qtys: Record<string, string> }>({ name: "", garment_type: "tee", blank_vendor: "", blank_sku: "", cost: "", qtys: {} });

  // Save a single size's qty to buy_sheet_lines (the qty source of truth) and
  // reflect it locally. Blur-triggered, so flipping items never loses an edit.
  const saveQty = async (item: any, size: string, raw: string) => {
    if (isCostingLocked(job)) return;
    const q = parseInt(raw) || 0;
    if (q === Number(item.qtys?.[size] ?? 0)) return; // unchanged
    const newQtys = { ...(item.qtys || {}), [size]: q };
    const updated = { ...item, qtys: newQtys, totalQty: sumQ(newQtys) };
    // qty crosses decoration qty-tiers → recompute + persist sell through the same
    // engine (respects an override) so the stored price never lags the qty.
    const sell = Object.keys(printers).length ? (() => {
      try { const r: any = calcCostProduct(assemble(updated), costMargin, inclShip, inclCC, items.map(x => x.id === item.id ? assemble(updated) : assemble(x)), printers); return r ? Math.round((r.sellPerUnit || 0) * 100) / 100 : null; } catch { return null; }
    })() : null;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, qtys: newQtys, totalQty: sumQ(newQtys), ...(sell != null ? { sell_per_unit: sell } : {}) } : x));
    try {
      await (createClient().from("buy_sheet_lines") as any).upsert({ item_id: item.id, size, qty_ordered: q }, { onConflict: "item_id,size" });
      if (sell != null) await (createClient().from("items") as any).update({ sell_per_unit: sell }).eq("id", item.id);
      refreshFinancials();
    } catch (e) { failed("Qty save failed — not saved", e); }
  };

  // Distribute a total across the item's sizes by its curve (classic
  // distribute() from BuySheetTab) — one upsert per size, sell recomputed once.
  const distributeTotal = async (item: any, raw: string) => {
    if (isCostingLocked(job)) return;
    const total = parseInt(raw) || 0;
    if (!total) return;
    const sizes = Object.keys(item.qtys || {});
    if (!sizes.length) return;
    const newQtys = distribute(total, sizes, item.curve || DEFAULT_CURVE);
    const updated = { ...item, qtys: newQtys, totalQty: sumQ(newQtys) };
    const sell = Object.keys(printers).length ? (() => {
      try { const r: any = calcCostProduct(assemble(updated), costMargin, inclShip, inclCC, items.map(x => x.id === item.id ? assemble(updated) : assemble(x)), printers); return r ? Math.round((r.sellPerUnit || 0) * 100) / 100 : null; } catch { return null; }
    })() : null;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, qtys: newQtys, totalQty: sumQ(newQtys), ...(sell != null ? { sell_per_unit: sell } : {}) } : x));
    try {
      const supabase = createClient();
      for (const [size, q] of Object.entries(newQtys)) {
        await (supabase.from("buy_sheet_lines") as any).upsert({ item_id: item.id, size, qty_ordered: q }, { onConflict: "item_id,size" });
      }
      if (sell != null) await (supabase.from("items") as any).update({ sell_per_unit: sell }).eq("id", item.id);
      refreshFinancials();
    } catch (e) { failed("Distribute failed — not saved", e); }
  };

  // Full size editor (classic EditSizesModal: adult/youth/one-size + the
  // waist×inseam cut-ticket grid). Saves via targeted prune + upsert so
  // ship/receive counters survive, then recomputes sell once.
  const [editSizesFor, setEditSizesFor] = useState<string | null>(null);
  const saveSizesQtys = async (item: any, nextSizes: string[], nextQtysRaw: Record<string, any>) => {
    if (isCostingLocked(job)) return;
    const nextQtys: Record<string, number> = Object.fromEntries(nextSizes.map(sz => [sz, Number(nextQtysRaw?.[sz]) || 0]));
    const updated = { ...item, qtys: nextQtys, totalQty: sumQ(nextQtys) };
    const sell = Object.keys(printers).length ? (() => {
      try { const r: any = calcCostProduct(assemble(updated), costMargin, inclShip, inclCC, items.map(x => x.id === item.id ? assemble(updated) : assemble(x)), printers); return r ? Math.round((r.sellPerUnit || 0) * 100) / 100 : null; } catch { return null; }
    })() : null;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, qtys: nextQtys, totalQty: sumQ(nextQtys), ...(sell != null ? { sell_per_unit: sell } : {}) } : x));
    setEditSizesFor(null);
    try {
      const supabase = createClient();
      const keep = new Set(Object.keys(nextQtys));
      const { data: existing }: any = await supabase.from("buy_sheet_lines").select("size").eq("item_id", item.id);
      const stale = (existing || []).map((r: any) => r.size).filter((s: string) => !keep.has(s));
      if (stale.length) await (supabase.from("buy_sheet_lines") as any).delete().eq("item_id", item.id).in("size", stale);
      for (const [size, q] of Object.entries(nextQtys)) {
        await (supabase.from("buy_sheet_lines") as any).upsert({ item_id: item.id, size, qty_ordered: q }, { onConflict: "item_id,size" });
      }
      if (sell != null) await (supabase.from("items") as any).update({ sell_per_unit: sell }).eq("id", item.id);
      refreshFinancials();
    } catch (e) { failed("Size save failed — not saved", e); }
  };

  // Build-tab edits: rename, add/remove a size, remove the product from the job.
  const renameItem = async (item: any, name: string) => {
    const n = name.trim(); if (!n || n === item.name) return;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, name: n } : x));
    try {
      await (createClient().from("items") as any).update({ name: n }).eq("id", item.id);
      // Rename the Drive folder in place (classic doSave did this) —
      // otherwise the next upload creates a SIBLING folder under the new
      // name and print files/proofs split across two locations.
      if (typeof item.id === "string" && /^[0-9a-f-]{36}$/i.test(item.id)) {
        fetch("/api/drive/rename", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity: "item", id: item.id, name: n }) }).catch(() => {});
      }
    } catch (e) { failed("Rename failed — not saved", e); }
  };
  const saveItemField = async (item: any, fieldK: "garment_type" | "blank_vendor" | "blank_sku", value: string) => {
    const v = (value || "").trim() || null;
    if (v === (item[fieldK] ?? null)) return;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, [fieldK]: v } : x));
    try { await (createClient().from("items") as any).update({ [fieldK]: v }).eq("id", item.id); } catch (e) { failed("Item field save failed — not saved", e); }
  };
  // Garment-type change sets AND clears is_fleece (classic dropdown behavior —
  // fleece drives the decorator upcharge + fleece packaging in costing).
  const saveGarmentType = async (item: any, value: string) => {
    const v = value || null;
    if (v === (item.garment_type ?? null)) return;
    const isFleece = !!(v && FLEECE_GARMENTS.includes(v));
    // Garment type sets the shipping buffer (effectiveShipRate reads garment_type)
    // and the fleece flag — persist both onto the costProd + recompute sell via the
    // deco flush, so the summary isn't left computing on the old garment's numbers.
    const p = { ...assemble({ ...item, garment_type: v }), garment_type: v, isFleece };
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, garment_type: v, is_fleece: isFleece } : x));
    setDecoState(s => ({ ...s, [item.id]: p }));
    schedulePersist(item, p);
    try { await (createClient().from("items") as any).update({ garment_type: v, is_fleece: isFleece }).eq("id", item.id); } catch (e) { failed("Garment type save failed — not saved", e); }
  };
  const toggleFleece = async (item: any) => {
    const next = !item.is_fleece;
    // Fleece drives the vendor upcharge (calcCostProduct reads costProd.isFleece)
    // and the garment shipping buffer — route it through the deco flush like
    // saveShipRate so the costProd, sell_per_unit and summary all move with it.
    const p = { ...assemble(item), isFleece: next };
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, is_fleece: next } : x));
    setDecoState(s => ({ ...s, [item.id]: p }));
    schedulePersist(item, p);
    try { await (createClient().from("items") as any).update({ is_fleece: next }).eq("id", item.id); } catch (e) { failed("Fleece toggle failed — not saved", e); }
  };
  const addSize = async (item: any, sz: string) => {
    if (item.qtys && sz in item.qtys) return;
    const newQtys = { ...(item.qtys || {}), [sz]: 0 };
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, qtys: newQtys, totalQty: sumQ(newQtys) } : x));
    try { await (createClient().from("buy_sheet_lines") as any).upsert({ item_id: item.id, size: sz, qty_ordered: 0, qty_shipped_from_vendor: 0, qty_received_at_hpd: 0, qty_shipped_to_customer: 0 }, { onConflict: "item_id,size" }); } catch (e) { failed("AddSize failed — not saved", e); }
  };
  const removeSize = async (item: any, sz: string) => {
    const newQtys = { ...(item.qtys || {}) }; delete newQtys[sz];
    const updated = { ...item, qtys: newQtys, totalQty: sumQ(newQtys) };
    // Dropping a populated size lowers qty (and can cross a rate tier) → recompute
    // sell + refresh the summary, same as saveQty, so no dollar total lags behind.
    const sell = Object.keys(printers).length ? (() => {
      try { const r: any = calcCostProduct(assemble(updated), costMargin, inclShip, inclCC, items.map(x => x.id === item.id ? assemble(updated) : assemble(x)), printers); return r ? Math.round((r.sellPerUnit || 0) * 100) / 100 : null; } catch { return null; }
    })() : null;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, qtys: newQtys, totalQty: sumQ(newQtys), ...(sell != null ? { sell_per_unit: sell } : {}) } : x));
    try {
      const supabase = createClient();
      await supabase.from("buy_sheet_lines").delete().eq("item_id", item.id).eq("size", sz);
      if (sell != null) await (supabase.from("items") as any).update({ sell_per_unit: sell }).eq("id", item.id);
      refreshFinancials();
    } catch (e) { failed("RemoveSize failed — not saved", e); }
  };
  // ── Client assignment (classic swapJobContactsForClient port) ──
  const [clientPick, setClientPick] = useState(false);
  const [clientQuery, setClientQuery] = useState("");
  const [clientList, setClientList] = useState<any[]>([]);
  const [clientBusy, setClientBusy] = useState(false);
  useEffect(() => {
    if (!clientPick || clientList.length) return;
    createClient().from("clients").select("id, name").order("name").then(({ data }: any) => setClientList(data || []));
  }, [clientPick]);
  const assignClient = async (clientId: string, clientName: string) => {
    if (clientBusy) return;
    if (!await confirmDlg({ title: `Reassign to ${clientName}?`, message: "Contacts, delivery address, and payment terms swap to the new client. The QB invoice link is left as-is.", confirmLabel: "Reassign", confirmColor: T.amber })) return;
    setClientBusy(true);
    const supabase = createClient();
    try {
      await (supabase.from("jobs") as any).update({ client_id: clientId }).eq("id", job.id);
      // Contacts: replace the job's contacts with the new client's.
      await supabase.from("job_contacts").delete().eq("job_id", job.id);
      const { data: cc }: any = await supabase.from("contacts").select("id, is_primary").eq("client_id", clientId);
      if (cc?.length) await (supabase.from("job_contacts") as any).insert(cc.map((c: any) => ({ job_id: job.id, contact_id: c.id, role_on_job: c.is_primary ? "primary" : "cc" })));
      const { data: freshJc }: any = await supabase.from("job_contacts").select("*, contacts(*)").eq("job_id", job.id);
      setLocalContacts(freshJc || []);
      // Terms from the new client's profile; ship-to falls to the new client's default location.
      const { data: row }: any = await supabase.from("clients").select("default_terms").eq("id", clientId).single();
      const updates: any = { ship_to_location_id: null };
      if (row?.default_terms) updates.payment_terms = row.default_terms;
      await (supabase.from("jobs") as any).update(updates).eq("id", job.id);
      setShipTo(await loadJobShipTo(supabase, job.id));
      setJob((j: any) => ({ ...j, client_id: clientId, clients: { ...(j.clients || {}), id: clientId, name: clientName }, ship_to_location_id: null, ...(row?.default_terms ? { payment_terms: row.default_terms } : {}) }));
      logJobActivity(job.id, `Project reassigned to client: ${clientName}`);
      if (row?.default_terms) recalcPhase(); // new client's terms may move the payment gate
      setClientPick(false); setClientQuery("");
    } catch (e) { failed("Client reassign failed — not saved", e); }
    finally { setClientBusy(false); }
  };
  const createNewClient = async (name: string) => {
    const n = name.trim(); if (!n || clientBusy) return;
    setClientBusy(true);
    try {
      const { data: c, error }: any = await (createClient().from("clients") as any).insert({ name: n }).select("id, name").single();
      if (error) throw new Error(error.message);
      setClientList(prev => [...prev, c].sort((a, b) => (a.name || "").localeCompare(b.name || "")));
      setClientBusy(false);
      await assignClient(c.id, c.name);
    } catch (e) { setClientBusy(false); failed("Client create failed — not saved", e); }
  };
  // Pull any client contacts not yet on this job (classic Sync contacts).
  const syncContacts = async () => {
    const supabase = createClient();
    try {
      const { data: cc }: any = await supabase.from("contacts").select("id, is_primary").eq("client_id", job.client_id);
      const have = new Set((localContacts || []).map((jc: any) => jc.contact_id || jc.contacts?.id));
      const missing = (cc || []).filter((c: any) => !have.has(c.id));
      if (!missing.length) { failed("All client contacts are already on this project."); return; }
      await (supabase.from("job_contacts") as any).insert(missing.map((c: any) => ({ job_id: job.id, contact_id: c.id, role_on_job: c.is_primary ? "primary" : "cc" })));
      const { data: freshJc }: any = await supabase.from("job_contacts").select("*, contacts(*)").eq("job_id", job.id);
      setLocalContacts(freshJc || []);
    } catch (e) { failed("Contact sync failed — not saved", e); }
  };

  // ── Job-level (Overview parity) ──
  const saveJobCol = async (col: string, value: any) => {
    setJob((j: any) => ({ ...j, [col]: value }));
    try { await (createClient().from("jobs") as any).update({ [col]: value }).eq("id", job.id); } catch (e) { failed("Save failed — not saved", e); }
    // payment_terms is a phase gate (net auto-meets it; prepaid/deposit need a
    // payment) — recompute so switching terms opens/closes "ready" immediately.
    if (col === "payment_terms") recalcPhase();
  };
  // Every type_meta write on this page goes through patchJobTypeMeta
  // (read-merge-write on the LIVE row). A whole-blob update built from page
  // state silently lost to the mig-176 guard once the server had added a
  // key behind the page's back — PO sends recorded no vendor (Sep 17 2026).
  const saveTypeMeta = async (patch: Record<string, any>) => {
    const meta = { ...(job.type_meta || {}), ...patch };
    setJob((j: any) => ({ ...j, type_meta: meta }));
    const r = await patchJobTypeMeta(createClient(), job.id, tm => ({ ...tm, ...patch }));
    if (!r.ok) failed("SaveTypeMeta failed — not saved", new Error(r.error));
    // invoice_extra_lines feed costing_summary (feeRevenue / passthruTotal) —
    // refresh so KPIs don't lag additional-charge edits. Scoped to that key;
    // other type_meta keys (venue, PO#, notes) don't touch the summary.
    if ("invoice_extra_lines" in patch) refreshFinancials();
  };
  // Recalc jobs.phase after any gate-changing action (payment, approval, PO,
  // blanks) — the boards/dashboard key off phase; without this V2 actions
  // left it stale. Fire-and-forget; refreshes the hero when it lands.
  const recalcPhase = async () => {
    try {
      const sb = createClient();
      await recalcJobPhase(sb, job.id);
      const { data }: any = await sb.from("jobs").select("phase, phase_timestamps").eq("id", job.id).single();
      if (data?.phase) setJob((j: any) => ({ ...j, phase: data.phase, phase_timestamps: data.phase_timestamps }));
    } catch (e) { failed("Phase recalc failed — not saved", e); }
  };
  const setPhase = async (phase: string, recalc = false) => {
    const prev = job.phase;
    setJob((j: any) => ({ ...j, phase }));
    // supabase returns { error } rather than throwing: check it, or a failed
    // save shows the new phase while the DB keeps the old one (Oct 2 2026).
    // phase_timestamps.on_hold is stamped by the DB trigger (mig 196).
    try {
      const { error } = await (createClient().from("jobs") as any).update({ phase }).eq("id", job.id);
      if (error) { setJob((j: any) => ({ ...j, phase: prev })); failed("Phase change failed — not saved", error); }
      else {
        logJobActivity(job.id, `Phase → ${phase}`);
        // Reopening a closed-out job releases the lock for good (lib/lifecycle
        // isClosedOut), or it would silently re-lock the next time it completes.
        if (prev === "complete" && phase !== "complete" && job.type_meta?.closed_out) {
          const r = await patchJobTypeMeta(createClient(), job.id, tm => { const { closed_out, ...rest } = tm; return rest; });
          if (!r.ok) failed("Phase changed, but the closed-out mark was not cleared", r.error);
        }
      }
    } catch (e) { setJob((j: any) => ({ ...j, phase: prev })); failed("Phase change failed — not saved", e); }
    setMenuOpen(false);
  };
  const duplicateJob = async () => {
    setMenuOpen(false);
    if (!await confirmDlg({ title: "Duplicate this project?", message: "Items, costing, and contacts copy to a new project.", confirmLabel: "Duplicate", confirmColor: T.accent })) return;
    try { const r = await fetch(`/api/jobs/${job.id}/duplicate`, { method: "POST" }); const d = await r.json(); const nid = d?.jobId || d?.id; if (r.ok && nid) window.location.href = `/jobs/${nid}?v2=1`; else failed(d?.error || "Duplicate failed"); } catch (e: any) { failed(e.message || "Duplicate failed", e); }
  };
  const deleteJob = async () => {
    setMenuOpen(false);
    if (!await confirmDlg({ title: "Delete this project?", message: `"${job.title}" and everything in it — items, files, payments. This cannot be undone.`, confirmLabel: "Delete project" })) return;
    const supabase = createClient();
    try {
      // Archive the whole project's Drive folder first (classic parity). Non-fatal.
      try { await fetch("/api/files/cleanup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "archive-project", clientName: job?.clients?.name || "", projectTitle: job?.title || "", jobId: job.id }) }); } catch {}
      const ids = items.map((i: any) => i.id);
      if (ids.length) { await supabase.from("buy_sheet_lines").delete().in("item_id", ids); await supabase.from("item_files").delete().in("item_id", ids); await supabase.from("decorator_assignments").delete().in("item_id", ids); }
      await supabase.from("items").delete().eq("job_id", job.id);
      await supabase.from("payment_records").delete().eq("job_id", job.id);
      await supabase.from("job_contacts").delete().eq("job_id", job.id);
      await supabase.from("jobs").delete().eq("id", job.id);
      window.location.href = "/projects";
    } catch (e: any) { failed(e.message || "Delete failed", e); }
  };
  const cancelVoid = async () => {
    setMenuOpen(false);
    if (paid > 0) { failed("Can't void — a payment is recorded. Refund/adjust in QB first."); return; }
    if (!await confirmDlg({ title: "Cancel and void?", message: "The project is cancelled and its QuickBooks invoice is voided.", confirmLabel: "Cancel & void" })) return;
    try { const r = await fetch("/api/qb/void-invoice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobId: job.id }) }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Void failed"); await setPhase("cancelled"); } catch (e: any) { failed(e.message || "Void failed", e); }
  };
  const addContact = async () => {
    if (!contactForm) return;
    const email = contactForm.email.trim().toLowerCase(); const name = contactForm.name.trim();
    if (!email && !name) { setContactForm(null); return; }
    const supabase = createClient();
    try {
      let contactId: string | null = null;
      if (email) { const { data: existing }: any = await supabase.from("contacts").select("id").eq("client_id", job.client_id).eq("email", email).limit(1).maybeSingle(); contactId = existing?.id || null; }
      if (!contactId) { const { data: c }: any = await (supabase.from("contacts") as any).insert({ client_id: job.client_id, name, email: email || null, phone: contactForm.phone.trim() || null }).select("id").single(); contactId = c?.id; }
      await (supabase.from("job_contacts") as any).insert({ job_id: job.id, contact_id: contactId, role_on_job: contactForm.role });
      const { data: fresh }: any = await supabase.from("job_contacts").select("*, contacts(*)").eq("job_id", job.id);
      if (fresh) setLocalContacts(fresh);
      setContactForm(null);
    } catch (e: any) { failed("AddContact failed — not saved", e); }
  };
  const removeContact = async (jcId: string) => {
    try { await createClient().from("job_contacts").delete().eq("id", jcId); setLocalContacts(prev => prev.filter((c: any) => c.id !== jcId)); } catch (e) { failed("Contact remove failed — not saved", e); }
  };
  const cyclePay = async (p: any) => {
    try { const next = await cyclePaymentStatus(job, p); const { data: fresh }: any = await createClient().from("payment_records").select("*").eq("job_id", job.id).order("created_at"); if (fresh) setPayments(fresh); else setPayments(prev => prev.map(x => x.id === p.id ? { ...x, status: next } : x)); recalcPhase(); } catch (e) { failed("Payment status change failed — not saved", e); }
  };
  const delPay = async (id: string) => {
    if (!await confirmDlg({ title: "Delete this payment record?", message: "The record comes off the job. QuickBooks is not touched.", confirmLabel: "Delete" })) return;
    try { await deletePayment(id); setPayments(prev => prev.filter(x => x.id !== id)); recalcPhase(); } catch (e) { failed("Payment delete failed — not saved", e); }
  };

  // A route change doesn't move boxes that already shipped: they keep the
  // direction they were recorded with (lib/handoff findRouteMismatchedBoxes).
  // Offer to fix the open ones so nothing strands between Receiving and
  // Shipping (HPD-2609-022, Oct 2026).
  const reconcileBoxesForRoute = async (itemIds: string[], route: string) => {
    try {
      const supabase = createClient();
      const boxes = await findRouteMismatchedBoxes(supabase, itemIds, route);
      if (!boxes.length) return;
      const toHpd = route !== "drop_ship";
      const fixable = toHpd ? boxes.filter(b => !b.mixed) : [];
      const left = boxes.length - fixable.length;
      if (fixable.length) {
        const one = fixable.length === 1;
        const ok = await confirmDlg({
          title: one ? "Send the shipped box to Receiving?" : `Send ${fixable.length} shipped boxes to Receiving?`,
          message: `${one ? "A box already shipped" : `${fixable.length} boxes already shipped`} straight to the client. With this route ${one ? "it comes" : "they come"} through HPD, so ${one ? "it has" : "they have"} to be received before forwarding.`,
          confirmLabel: "Move to Receiving", confirmColor: T.accent,
        });
        if (ok) {
          const n = await relabelBoxesInbound(supabase, fixable.map(b => b.shipmentId));
          if (!n) { failed("No box was moved to Receiving — it may have changed. Refresh and check."); return; }
          logJobActivity(job.id, `${n} shipped box${n === 1 ? "" : "es"} moved to Receiving after the route change (was vendor to client)`);
        }
      }
      if (left) {
        await confirmDlg({
          title: "A shipped box doesn't match this route",
          message: toHpd
            ? `${left === 1 ? "A box" : `${left} boxes`} already shipped straight to the client also ${left === 1 ? "carries" : "carry"} items that aren't changing route, so ${left === 1 ? "it" : "they"} can't be moved to Receiving from here.`
            : `${left === 1 ? "A box" : `${left} boxes`} already shipped to HPD. ${left === 1 ? "It stays" : "They stay"} on Receiving: receive there, then forward to the client.`,
          confirmLabel: "Got it", confirmColor: T.accent,
        });
      }
    } catch (e) { failed("Couldn't check shipped boxes against the new route", e); }
  };

  const saveRoute = async (route: string) => {
    if (route === (job.shipping_route || "")) return;
    setJob((j: any) => ({ ...j, shipping_route: route }));
    try {
      await (createClient().from("jobs") as any).update({ shipping_route: route }).eq("id", job.id);
      logJobActivity(job.id, `Shipping route set to ${ROUTE_LABEL[route] || route}`);
      recalcPhase(); // route drives receiving vs drop-ship-complete gating
    } catch (e) { failed("Route save failed — not saved", e); return; }
    // items without their own route follow the job's
    if (route) await reconcileBoxesForRoute(items.filter((x: any) => !x.shipping_route).map((x: any) => x.id), route);
  };
  const removeProduct = async (item: any) => {
    if (!await confirmDlg({ title: "Remove this item?", message: `"${item.name}" and its files come off the job.`, confirmLabel: "Remove item" })) return;
    const supabase = createClient();
    try {
      // Archive the item's Drive folder BEFORE deleting rows (classic parity —
      // otherwise the folder orphans in Drive). Non-fatal.
      try { await fetch("/api/files/cleanup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "archive-item", clientName: job?.clients?.name || "", projectTitle: job?.title || "", itemName: item.name, itemId: item.id }) }); } catch {}
      await supabase.from("buy_sheet_lines").delete().eq("item_id", item.id);
      await supabase.from("item_files").delete().eq("item_id", item.id);
      await supabase.from("decorator_assignments").delete().eq("item_id", item.id);
      await supabase.from("items").delete().eq("id", item.id);
      // Prune the item's costProd from costing_data too — a ghost entry keeps
      // feeding share-group quantities into rate lookups on the PO. Fresh
      // read-modify-write so nothing else is clobbered.
      try {
        const { data: fresh }: any = await supabase.from("jobs").select("costing_data").eq("id", job.id).single();
        const cd = fresh?.costing_data;
        if (cd?.costProds?.some((p: any) => p.id === item.id)) {
          await (supabase.from("jobs") as any).update({ costing_data: { ...cd, costProds: stripQtyCopies(cd.costProds.filter((p: any) => p.id !== item.id)), _savedAt: new Date().toISOString() } }).eq("id", job.id);
        }
      } catch (e) { console.error("[JobV2] costProd prune failed", e); }
      setItems(prev => prev.filter(x => x.id !== item.id));
      setWsIndex(null);
      try { logJobActivity(job.id, `Product removed: ${item.name}`); } catch {}
      recalcPhase();
      refreshFinancials();
    } catch (e) { failed("Remove product failed — not saved", e); }
  };

  // Record a blank purchase total → items.blanks_order_cost. Per-item. (The S&S
  // order # field was dropped — we log the credit-card purchase total only.)
  const saveBlankCost = async (item: any, raw: string) => {
    const val = raw === "" ? null : parseFloat(String(raw).replace(/[^0-9.]/g, "")) || 0;
    if (val === (item.blanks_order_cost ?? null)) return;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, blanks_order_cost: val } : x));
    try {
      await (createClient().from("items") as any).update({ blanks_order_cost: val }).eq("id", item.id);
      recalcPhase();
    } catch (e) { failed("Blank cost save failed — not saved", e); }
  };

  // Bulk blank purchase — one CC total split across SELECTED items, proportional
  // to each item's calc cost (cost_per_unit × qty); equal split when calc is
  // missing; last item absorbs rounding drift so the row sum matches the total
  // exactly. Faithful port of BlanksTab.applyBulkOrder.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkTotal, setBulkTotal] = useState("");
  // Blank orders emailed to a supplier rep (mig 183): which items went that way.
  const [repOrders, setRepOrders] = useState<BlankRepOrder[]>([]);
  const [repOrderOpen, setRepOrderOpen] = useState(false);
  useEffect(() => { loadBlankRepOrders(createClient(), job.id).then(setRepOrders).catch(() => {}); }, [job.id]);
  const repOrderFor = (itemId: string) => repOrders.find(o => (o.items || []).some((x: any) => x.item_id === itemId)) || null;
  const toggleSel = (id: string) => setSelectedIds(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const applyBulk = async () => {
    const total = parseFloat(String(bulkTotal).replace(/[^0-9.\-]/g, ""));
    if (bulkTotal === "" || isNaN(total) || total < 0) return;
    const targets = items.filter((it: any) => selectedIds.has(it.id));
    if (!targets.length) return;
    // Split by each item's per-size list cost — what the supplier actually
    // charged for it. (Splitting by cost_per_unit × qty misallocated mixed size
    // runs: HPD-2608-013's LA order put ~$12.64 on the wrong item.)
    const calcs = targets.map((it: any) => { const raw = blankFor(it).raw; return raw > 0 ? raw : null; });
    const calcSum = calcs.reduce((a: number, v: any) => a + (v || 0), 0);
    const allKnown = calcs.every((v: any) => v != null && v > 0);
    const cents = Math.round(total * 100);
    const shares = targets.map((_: any, i: number) => allKnown && calcSum > 0 ? Math.round((calcs[i]! / calcSum) * cents) : Math.round(cents / targets.length));
    shares[shares.length - 1] += cents - shares.reduce((a: number, v: number) => a + v, 0);
    const supabase = createClient();
    const summaries: string[] = [];
    await Promise.all(targets.map(async (it: any, i: number) => {
      const dollars = shares[i] / 100;
      setItems(prev => prev.map(x => x.id === it.id ? { ...x, blanks_order_cost: dollars } : x));
      await (supabase.from("items") as any).update({ blanks_order_cost: dollars }).eq("id", it.id);
      summaries.push(`${it.name} · $${dollars.toFixed(2)}`);
    }));
    try { logJobActivity(job.id, `Bulk blanks order: $${total.toFixed(2)} across ${targets.length} item${targets.length !== 1 ? "s" : ""} — ${summaries.join(", ")}`); } catch {}
    setBulkTotal(""); setSelectedIds(new Set());
    recalcPhase();
  };

  // Esc + arrow keys for the worksheet — the proof-editor feel. Suspended while
  // the ProofModal is open on top (it owns the keyboard then).
  useEffect(() => {
    if (wsIndex === null || proofItemId || pickerSrc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setWsIndex(null);
      if (e.key === "ArrowLeft") setWsIndex(i => i === null || !items.length ? i : (i - 1 + items.length) % items.length);
      if (e.key === "ArrowRight") setWsIndex(i => i === null || !items.length ? i : (i + 1) % items.length);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [wsIndex, items.length, proofItemId, pickerSrc]);

  const client = job?.clients?.name || "";
  const units = items.reduce((a: number, it: any) => a + qtyOf(it), 0);
  // Order value = Σ sell×qty + invoice extra lines — the SAME billable formula
  // as scripts/qb-reconcile.cjs, so the grew/re-invoice signal matches it.
  const extraLines: any[] = Array.isArray(job?.type_meta?.invoice_extra_lines) ? job.type_meta.invoice_extra_lines : [];
  const extrasTotal = extraLines.reduce((a, l: any) => a + (Number(l?.amount) || 0), 0);
  const tm = job?.type_meta || {};
  // Finalized reconcile: bill what a push would bill now (delivered − samples,
  // then the reviewer's overrides), the same invoiceLineQtys the QB push and
  // the PDF use. Ordered qtys here flagged every short-shipped job as
  // "added since invoicing" (#4511, Oct 2026). Unknown until forwards load.
  const overrides: Record<string, number> = (tm.qb_variance_pushed_at ? tm.qb_variance_billable_qtys : tm.stripe_variance_billable_qtys) || {};
  // Ordered qtys from it.qtys when present: local adds/edits update qtys but
  // not the loaded buy_sheet_lines.
  const withLines = (it: any) => it.qtys ? { ...it, buy_sheet_lines: Object.entries(it.qtys).map(([size, q]) => ({ size, qty_ordered: Number(q) || 0 })) } : it;
  const billedQty = (it: any) => varianceFinal
    ? invoiceLineQtys({ item: withLines(it), jobRoute: job?.shipping_route, forwardedMap: fwdByItem?.[it.id] || null, override: it.id in overrides ? Number(overrides[it.id]) : null }).totalQty
    : qtyOf(it);
  const orderKnown = !varianceFinal || fwdByItem !== null;
  const orderTotal = items.reduce((a: number, it: any) => a + (Number(it.sell_per_unit) || 0) * qtyOf(it), 0) + extrasTotal;
  const billedTotal = items.reduce((a: number, it: any) => a + (Number(it.sell_per_unit) || 0) * billedQty(it), 0) + extrasTotal;
  // invoiced total incl. tax (QB or Stripe). invoicedSub = pre-tax, to compare
  // against billedTotal (also pre-tax) for the "order grew" delta.
  const invoiced = Number(tm.qb_total_with_tax) || (Number(tm.stripe_total_cents) ? Number(tm.stripe_total_cents) / 100 : 0);
  const invoicedSub = Math.max(0, invoiced - (Number(tm.qb_tax_amount) || 0));
  const invNum = job.qb_invoice_number || tm.stripe_invoice_number || "";
  const paid = payments.filter((p: any) => p.status === "paid").reduce((a: number, p: any) => a + (Number(p.amount) || 0), 0);
  const toInvoice = orderKnown ? Math.round((billedTotal - invoicedSub) * 100) / 100 : 0;
  const route = job?.shipping_route || "";
  // Ship-to resolves by route: drop_ship → client; ship_through/stage → HPD
  // warehouse (goods land with us first). Per-vendor defaults can still route
  // individual vendors to HPD on a drop_ship job — the PO handles that per vendor.
  const clientAddr = shipTo?.address || "";
  const address = route === "drop_ship" ? clientAddr : (route ? (warehouseAddr || "HPD warehouse") : clientAddr);
  const created = job?.created_at ? new Date(job.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—";
  const inHands = job?.target_ship_date ? new Date(job.target_ship_date + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—";
  const hero = PHASE_HERO[job?.phase] || PHASE_HERO.intake;

  // ── client-action handlers (reuse the shared libs) ──
  const flatContacts = (localContacts || []).map((c: any) => ({ email: c.contacts?.email || c.email, name: c.contacts?.name || c.name || "", role_on_job: c.role_on_job, doc_routing: c.contacts?.doc_routing || null })).filter((c: any) => c.email);
  const openSend = (kind: "quote" | "invoice") => {
    // Pre-check the ROUTED contacts for this document category (Aug 3):
    // quote & proofs → Approvals people, invoice → Invoices people.
    // Unrouted contacts are admins and stay checked; still fully editable.
    const routed = new Set(resolveRecipientEmails(kind === "quote" ? "approvals" : "invoices", flatContacts));
    const sel: Record<string, boolean> = {};
    flatContacts.forEach((c: any) => { sel[c.email] = routed.has(String(c.email).toLowerCase()); });
    setRecips(sel); setManualEmails([]); setManualInput(""); setActErr(""); setClientAction(kind);
  };
  // An address typed in the box but never Added still counts on Send. Before
  // this it was dropped silently: two invoices went out without the client's
  // AP contact on them (Nov 2026). Returns null when the box holds a non-email.
  const typedEmails = (): string[] | null => {
    const v = manualInput.trim().toLowerCase();
    if (!v) return manualEmails;
    if (!EMAIL_RE.test(v)) return null;
    return manualEmails.includes(v) ? manualEmails : [...manualEmails, v];
  };
  const selectedEmails = (): string[] | null => {
    const typed = typedEmails();
    if (!typed) { setActErr("The email in the box isn't a valid address. Fix it or clear it."); return null; }
    return [...flatContacts.filter((c: any) => recips[c.email]).map((c: any) => c.email), ...typed];
  };
  const addManualEmail = () => {
    const v = manualInput.trim().toLowerCase();
    if (!EMAIL_RE.test(v)) { setActErr("That doesn't look like an email address."); return; }
    if (!manualEmails.includes(v)) setManualEmails(m => [...m, v]);
    setManualInput(""); setActErr("");
  };
  const refetchTypeMeta = async () => { const { data }: any = await createClient().from("jobs").select("type_meta, qb_invoice_number, qb_invoice_id, quote_approved, quote_approved_at").eq("id", job.id).single(); if (data) setJob((j: any) => ({ ...j, quote_approved: data.quote_approved, quote_approved_at: data.quote_approved_at, type_meta: { ...j.type_meta, ...data.type_meta } })); };
  const doSendQuote = async () => {
    const emails = selectedEmails(); if (!emails) return; if (!emails.length) { setActErr("Select a recipient."); return; }
    setActBusy(true); setActErr("");
    try {
      const [to, ...cc] = emails;
      const hasReady = items.some((it: any) => it.proof_spec && needsProof(it) && !carriedApproved(it));
      // Bake stale/never-baked proof PDFs into Drive BEFORE the send — the
      // vendor folder + portal + client hub all read that file.
      // An approved proof is frozen — never re-baked (lib/proof-gate).
      const needBake = items.filter((it: any) => !onVersions(it) && needsProof(it) && !carriedApproved(it) && (!hasApprovedProof(filesByItem[it.id]) || it.proof_spec?.specDirty) && it.proof_spec && ((it.proof_spec.bakedRendererVersion == null) || it.proof_spec.bakedRendererVersion < PROOF_RENDERER_VERSION || it.proof_spec.specDirty)).map((x: any) => x.id);
      if (needBake.length) await bakeProofPdfs(needBake);
      await sendQuoteAndProofs(job, { to, cc, includeProofs: hasReady, proofsOnly: !!job.quote_approved });
      // The client approves the PACKAGE, so every proof in it was just sent —
      // including revised ones that went out before. Stamping only the
      // never-sent items left a revised proof reading 'not sent' after it had
      // gone (Jon, Sep 2026).
      // Everything in the package that is still awaiting the client. An
      // already-approved proof is not re-sent, so its date must not move.
      // The VERSION decides, not the item's status. Excluding every
      // artwork_status==='approved' item meant a job whose quote was approved
      // BEFORE the art existed (the usual order) never marked its proofs sent:
      // the version stayed a draft, so the client was shown no proof at all
      // while the hub read "Approved · preparing" — after the proofs email had
      // already gone out. An already-approved VERSION is still skipped, so a
      // signed-off proof never has its date moved.
      const sentIds = items.filter((it: any) => needsProof(it) && !carriedApproved(it) && it.proof_spec
        && proofByItem[it.id]?.state !== "approved").map((it: any) => it.id);
      for (const id of sentIds) {
        try {
          // Name the version that was on screen when the email went, so a
          // freeze landing in between can't be stamped as the sent document.
          await fetch(`/api/items/${id}/proof/versions`, {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ versionId: proofByItem[id]?.id || null }),
          });
        } catch { /* the send still counts */ }
      }
      if (sentIds.length) {
        const nowP = new Date().toISOString();
        await (createClient().from("items") as any).update({ proof_sent_at: nowP }).in("id", sentIds);
        setItems(prev => prev.map(x => sentIds.includes(x.id) ? { ...x, proof_sent_at: nowP } : x));
        // Pull the stamped versions back so the item lines read 'sent' at once.
        const { data: fresh }: any = await createClient().from("proof_versions")
          .select("id, item_id, version, state, approved_at, approval_source, sent_at, mockup_drive_file_id")
          .in("item_id", sentIds).is("superseded_at", null).order("version", { ascending: false });
        if (fresh) setProofByItem(m => { const next = { ...m }; for (const v of fresh) if (!next[v.item_id] || next[v.item_id].version < v.version) next[v.item_id] = v; return next; });
      }
      await refetchTypeMeta();
      setClientAction(null);
      recalcPhase();
    } catch (e: any) { setActErr(e.message || "Send failed"); } finally { setActBusy(false); }
  };
  const doSendInvoice = async (pushOpts: { qbCustomerId?: string; forceCreate?: boolean } = {}) => {
    const emails = selectedEmails(); if (!emails) return; if (!emails.length) { setActErr("Select a recipient."); return; }
    setActBusy(true); setActErr("");
    try {
      // Ambiguous QB customer match (409) → chooser; its action re-runs this
      // with the picked id / forceCreate. Same flow as classic InvoiceSurface.
      const pr = await pushInvoiceToQB(job, pushOpts);
      if (!pr.ok) { setChooserCandidates(pr.ambiguous); setChooserOpen(true); setActBusy(false); return; }
      const [to, ...cc] = emails;
      const r = await fetch("/api/email/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "invoice", jobId: job.id, recipientEmail: to, ccEmails: cc }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Invoice email failed");
      await refetchTypeMeta();
      setClientAction(null);
    } catch (e: any) { setActErr(e.message || "Invoice send failed"); } finally { setActBusy(false); }
  };
  // QB customer chooser (opened on ambiguous push) + pay-link refresh.
  const [chooserOpen, setChooserOpen] = useState(false);
  const [chooserCandidates, setChooserCandidates] = useState<any>(undefined);
  const [refreshingLink, setRefreshingLink] = useState(false);
  const [showVariance, setShowVariance] = useState(false); // reconcile-at-ship review modal
  const [reopenArm, setReopenArm] = useState(false); // two-tap un-finalize
  const [linkErr, setLinkErr] = useState("");
  const doRefreshLink = async () => {
    if (refreshingLink) return;
    setRefreshingLink(true); setLinkErr("");
    try {
      const link = await refreshPayLink(job);
      const meta = { ...(job.type_meta || {}), qb_payment_link: link };
      setJob((j: any) => ({ ...j, type_meta: meta }));
    } catch (e: any) { setLinkErr(e.message || "Refresh failed"); }
    finally { setRefreshingLink(false); }
  };
  const handleChooserAction = async (a: any) => {
    if (a.type === "select") { setChooserOpen(false); await doSendInvoice({ qbCustomerId: a.qbCustomerId }); return; }
    if (a.type === "create_new") { setChooserOpen(false); await doSendInvoice({ forceCreate: true }); return; }
    if (a.type === "unlink") {
      try { await unlinkQBCustomer(job); } catch (e: any) { setActErr(e.message || "Unlink failed"); }
    }
  };
  const doApprove = async () => {
    if (actBusy) return; setActBusy(true);
    try {
      const now = new Date().toISOString();
      await (createClient().from("jobs") as any).update({ quote_approved: true, quote_approved_at: now }).eq("id", job.id);
      setJob((j: any) => ({ ...j, quote_approved: true, quote_approved_at: now }));
      try { logJobActivity(job.id, "Quote approved (internal)"); } catch {}
      recalcPhase();
    } finally { setActBusy(false); }
  };
  // Re-sync QB — push current pricing/qtys to the EXISTING QB invoice in place,
  // no client email (the QB half of Send revised invoice). Until now the only
  // way to clear a stale invoice was to re-send it. ⋯ menu item.
  const doResyncQb = async () => {
    if (actBusy) return; setActBusy(true); setActErr(""); setClientMenu(false);
    try {
      const pr = await pushInvoiceToQB(job);
      if (!pr.ok) { setActErr("Multiple QB customers match — run Send invoice once to pick, or resolve in QB."); return; }
      await refetchTypeMeta();
    } catch (e: any) { setActErr(e?.message || "QB re-sync failed"); } finally { setActBusy(false); }
  };
  // Quiet QB create — mints the invoice NUMBER only (no pay link, zero
  // emails, no AR row); Send invoice later makes it real. ⋯ menu item.
  const doQuietQb = async () => {
    if (actBusy) return; setActBusy(true); setActErr(""); setClientMenu(false);
    try {
      const r = await fetch("/api/qb/invoice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobId: job.id, quiet: true }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error || j.needsCustomerChoice) {
        setActErr(j.needsCustomerChoice ? "Multiple QB customers match — run Send invoice once to pick, or resolve in QB." : (j.error || "QB create failed"));
        return;
      }
      await refetchTypeMeta();
    } catch (e: any) { setActErr(e?.message || "QB create failed"); } finally { setActBusy(false); }
  };
  const doRevoke = async () => {
    if (actBusy) return; setActBusy(true);
    try {
      await (createClient().from("jobs") as any).update({ quote_approved: false, quote_approved_at: null }).eq("id", job.id);
      setJob((j: any) => ({ ...j, quote_approved: false, quote_approved_at: null }));
      try { logJobActivity(job.id, "Quote approval revoked"); } catch {}
      recalcPhase();
    } finally { setActBusy(false); }
  };
  const doRecordPayment = async () => {
    const amt = parseFloat(String(payForm.amount).replace(/[^0-9.]/g, "")) || 0;
    if (amt <= 0) { setActErr("Enter an amount."); return; }
    setActBusy(true); setActErr("");
    try {
      await recordPayment(job, { type: payForm.type, amount: amt, invoice_number: invNum || null, paid_date: payForm.paid_date || todayStr() });
      const { data: freshPay }: any = await createClient().from("payment_records").select("*").eq("job_id", job.id).order("created_at");
      if (freshPay) setPayments(freshPay);
      setPayForm({ type: "full_payment", amount: "", paid_date: "" });
      setClientAction(null);
      recalcPhase();
    } catch (e: any) { setActErr(e.message || "Failed"); } finally { setActBusy(false); }
  };

  // Create a product on this job (minimal manual entry) → items + buy_sheet_lines.
  const createProduct = async () => {
    if (!newProd.name.trim()) { setActErr("Name is required."); return; }
    setActBusy(true); setActErr("");
    try {
      const cost = parseFloat(String(newProd.cost).replace(/[^0-9.]/g, "")) || 0;
      const sizes = Object.entries(newProd.qtys).filter(([, q]) => (parseInt(q) || 0) > 0);
      const blank_costs = Object.fromEntries(sizes.map(([sz]) => [sz, cost]));
      const supabase = createClient();
      const maxSort = items.reduce((m, it: any) => Math.max(m, Number(it.sort_order) || 0), 0);
      const { data: item, error }: any = await (supabase.from("items") as any).insert({
        job_id: job.id, name: newProd.name.trim(), blank_vendor: newProd.blank_vendor.trim() || null, blank_sku: newProd.blank_sku.trim() || null,
        garment_type: newProd.garment_type, blank_costs: sizes.length ? blank_costs : null, cost_per_unit: cost || null,
        sort_order: maxSort + 10, status: "tbd", artwork_status: "not_started",
      }).select("*").single();
      if (error) throw new Error(error.message);
      if (sizes.length) await (supabase.from("buy_sheet_lines") as any).insert(sizes.map(([size, q]) => ({ item_id: item.id, size, qty_ordered: parseInt(q) || 0, qty_shipped_from_vendor: 0, qty_received_at_hpd: 0, qty_shipped_to_customer: 0 })));
      const qtys = Object.fromEntries(sizes.map(([sz, q]) => [sz, parseInt(q) || 0]));
      setItems(prev => [...prev, { ...item, qtys, totalQty: sumQ(qtys), blankCosts: blank_costs }]);
      try { logJobActivity(job.id, `Product added: ${newProd.name.trim()}`); } catch {}
      setNewProd({ name: "", garment_type: "tee", blank_vendor: "", blank_sku: "", cost: "", qtys: {} });
      setAddOpen(false);
    } catch (e: any) { setActErr(e.message || "Failed to add product."); } finally { setActBusy(false); }
  };

  // ── Catalog pickers (classic S&S / AS / LA / CC / Favorites / Other) — two
  // modes: add a new product, or assign/swap the blank on an existing item.
  // (pickerSrc/assignTargetId state is declared up with the worksheet state —
  // the worksheet key handler's dep array reads it.) ──
  const [favorites, setFavorites] = useState<any[]>([]);
  useEffect(() => { createClient().from("favorites").select("*").order("style_name").then(({ data }: any) => setFavorites(data || [])); }, []);
  const isFav = (supplier: string, styleCode: string) => favorites.some((f: any) => f.supplier === supplier && f.style_code === styleCode);
  const toggleFav = async (supplier: string, styleCode: string, styleName: string, sourceCategory: string) => {
    const supabase = createClient();
    if (isFav(supplier, styleCode)) {
      await supabase.from("favorites").delete().eq("supplier", supplier).eq("style_code", styleCode);
      setFavorites(f => f.filter((x: any) => !(x.supplier === supplier && x.style_code === styleCode)));
    } else {
      const { data }: any = await (supabase.from("favorites") as any).insert({ supplier, style_code: styleCode, style_name: styleName, category: sourceCategory || "Other" }).select().single();
      if (data) setFavorites(f => [...f, data]);
    }
  };
  const closePicker = () => { setPickerSrc(null); setAssignTargetId(null); };
  // Assign/swap: shared classic transform → persist. Targeted line prune +
  // upsert (never delete-all — ship/receive counters live on those rows).
  const persistBlankAssign = async (item: any, blankData: any) => {
    const patch = applyBlankToItem({ ...item, qtys: item.qtys || {}, sizes: item.sizes || Object.keys(item.qtys || {}) }, blankData);
    // New blank cost → recompute sell through the engine (respects override),
    // same as every other cost-edit path — sell_per_unit must never lag.
    const nextItem = { ...item, ...patch, blank_costs: patch.blankCosts && Object.keys(patch.blankCosts).length ? patch.blankCosts : null };
    const rSell = Object.keys(printers).length ? (() => { try { return calcCostProduct(assemble(nextItem), costMargin, inclShip, inclCC, items.map((x: any) => x.id === item.id ? assemble(nextItem) : assemble(x)), printers); } catch { return null; } })() : null;
    const sell = rSell ? Math.round(((rSell as any).sellPerUnit || 0) * 100) / 100 : null;
    const supabase = createClient();
    try {
      await (supabase.from("items") as any).update({
        blank_vendor: patch.blank_vendor || null, blank_sku: patch.blank_sku || null,
        blank_supplier: patch.blank_supplier || null,   // which catalog it came from (mig 184)
        cost_per_unit: patch.cost_per_unit || null,
        blank_costs: patch.blankCosts && Object.keys(patch.blankCosts).length ? patch.blankCosts : null,
        garment_type: patch.garment_type || null, is_fleece: !!(item.is_fleece || patch.is_fleece),
        ...(sell != null ? { sell_per_unit: sell } : {}),
      }).eq("id", item.id);
      const currentSizes = new Set(Object.keys(patch.qtys || {}));
      const { data: existing }: any = await supabase.from("buy_sheet_lines").select("size").eq("item_id", item.id);
      const stale = (existing || []).map((r: any) => r.size).filter((s: string) => !currentSizes.has(s));
      if (stale.length) await (supabase.from("buy_sheet_lines") as any).delete().eq("item_id", item.id).in("size", stale);
      for (const [size, qty] of Object.entries(patch.qtys || {})) {
        await (supabase.from("buy_sheet_lines") as any).upsert({ item_id: item.id, size, qty_ordered: qty }, { onConflict: "item_id,size" });
      }
      // Local mirror must update blank_costs (snake) — the per-size grid and
      // the assembler read item.blank_costs, not the transform's blankCosts.
      setItems(prev => prev.map((x: any) => x.id === item.id ? { ...x, ...patch, is_fleece: !!(item.is_fleece || patch.is_fleece), blankCosts: patch.blankCosts, blank_costs: patch.blankCosts && Object.keys(patch.blankCosts).length ? patch.blankCosts : null, ...(sell != null ? { sell_per_unit: sell } : {}) } : x));
      logJobActivity(job.id, `Blank assigned to ${item.name}: ${patch.blank_vendor || ""} ${patch.blank_sku || ""}`.trim());
      refreshFinancials();
    } catch (e) { failed("PersistBlankAssign failed — not saved", e); }
  };
  // Add a new product straight from a picker payload.
  const createProductFromPicker = async (pi: any) => {
    const supabase = createClient();
    try {
      const maxSort = items.reduce((m, it: any) => Math.max(m, Number(it.sort_order) || 0), 0);
      const { data: item, error }: any = await (supabase.from("items") as any).insert({
        job_id: job.id, name: pi.name, blank_vendor: pi.blank_vendor || null, blank_sku: pi.blank_sku || null,
        cost_per_unit: pi.cost_per_unit || null,
        blank_costs: pi.blankCosts && Object.keys(pi.blankCosts).length ? pi.blankCosts : null,
        garment_type: pi.garment_type || null, is_fleece: !!fleeceFlag(pi.garment_type).is_fleece,
        status: "tbd", artwork_status: "not_started", sort_order: maxSort + 10,
      }).select("*").single();
      if (error) throw new Error(error.message);
      if (pi.sizes?.length) await (supabase.from("buy_sheet_lines") as any).insert(
        pi.sizes.map((sz: string) => ({ item_id: item.id, size: sz, qty_ordered: pi.qtys?.[sz] || 0, qty_shipped_from_vendor: 0, qty_received_at_hpd: 0, qty_shipped_to_customer: 0 })));
      const qtys = Object.fromEntries((pi.sizes || []).map((sz: string) => [sz, pi.qtys?.[sz] || 0]));
      setItems(prev => [...prev, { ...item, qtys, totalQty: sumQ(qtys), blankCosts: pi.blankCosts || {} }]);
      logJobActivity(job.id, `Product added: ${pi.name}`);
      refreshFinancials();
    } catch (e: any) { failed(e.message || "Failed to add product", e); }
  };
  const handlePickerAdd = (pi: any) => {
    const target = assignTargetId ? items.find((x: any) => x.id === assignTargetId) : null;
    if (target) { persistBlankAssign(target, pi); }
    else { createProductFromPicker(pi); }
    closePicker();
  };

  // ── PSD / mockup drop → items (classic processFileDrop, adapted to V2 state).
  // Groups files by base name; PSD parses print locations → print_ready file,
  // matching image → mockup. Item created per group. ──
  const [psdProcessing, setPsdProcessing] = useState<any>(null);
  const [localThumbs, setLocalThumbs] = useState<Record<string, string>>({});
  const thumbOf = (id: string) => localThumbs[id] || thumbByItem[id];
  // Letter designator — canonical across surfaces: position in the full
  // sort_order-ordered list (items state is already in that order).
  const letterOf = (id: string) => { const i = items.findIndex((x: any) => x.id === id); return i >= 0 ? String.fromCharCode(65 + i) : "?"; };
  const baseNameOf = (fileName: string) => fileName
    .replace(/\.psd$/i, "").replace(/[-_ ]?mockup[-_ ]?/i, "").replace(/[-_ ]?mock[-_ ]?/i, "")
    .replace(/\.(png|jpg|jpeg|gif|webp)$/i, "").trim().toLowerCase();
  const processFileDrop = async (fileList: FileList | File[]) => {
    if (isCostingLocked(job)) return;
    const allF = Array.from(fileList);
    const psds = allF.filter(f => f.name.toLowerCase().endsWith(".psd"));
    const images = allF.filter(f => /\.(png|jpg|jpeg|gif|webp)$/i.test(f.name));
    if (!psds.length && !images.length) { setActErr(""); setAddOpen(true); return; }
    const groups: Record<string, any> = {};
    for (const f of psds) {
      const base = baseNameOf(f.name);
      if (!groups[base]) groups[base] = { psd: null, mockup: null, displayName: f.name.replace(/\.psd$/i, "").trim() };
      groups[base].psd = f;
    }
    for (const f of images) {
      const base = baseNameOf(f.name);
      if (groups[base]) groups[base].mockup = f;
      else {
        const displayName = f.name.replace(/[-_ ]?mockup[-_ ]?/i, "").replace(/\.(png|jpg|jpeg|gif|webp)$/i, "").trim();
        groups[base] = { psd: null, mockup: f, displayName: displayName || f.name };
      }
    }
    const groupList = Object.values(groups);
    setPsdProcessing({ status: `Processing ${groupList.length} item${groupList.length !== 1 ? "s" : ""}…`, done: 0, total: groupList.length });
    const supabase = createClient();
    const clientName = job?.clients?.name || "Unknown Client";
    const projectTitle = job?.title || job?.job_number || "Untitled Project";
    const failed: string[] = [];
    let maxSort = items.reduce((m, it: any) => Math.max(m, Number(it.sort_order) || 0), 0);
    for (let g = 0; g < groupList.length; g++) {
      const group: any = groupList[g];
      const itemName = group.displayName;
      setPsdProcessing({ status: `${g + 1}/${groupList.length} — ${itemName}`, done: g, total: groupList.length });
      try {
        let locations: any[] = []; let hasTag = false;
        if (group.psd) {
          try { const parsed: any = await parsePsd(await group.psd.arrayBuffer()); locations = parsed.locations; hasTag = parsed.hasTag; }
          catch (e) { console.warn("PSD parse error:", e); }
        }
        maxSort += 10;
        const { data: newItem, error }: any = await (supabase.from("items") as any).insert({
          job_id: job.id, name: itemName, status: "tbd", artwork_status: "not_started", sort_order: maxSort,
        }).select("*").single();
        if (error) throw new Error(error.message);
        if (group.psd) {
          const driveFile: any = await uploadToDrive({ blob: group.psd, fileName: group.psd.name, mimeType: "application/octet-stream", itemId: newItem.id, clientName, projectTitle, itemName, onProgress: undefined });
          await registerFileInDb({ ...driveFile, itemId: newItem.id, stage: "print_ready", notes: JSON.stringify({ psd_locations: locations, psd_has_tag: hasTag }) });
        }
        if (group.mockup) {
          const driveFile: any = await uploadToDrive({ blob: group.mockup, fileName: group.mockup.name, mimeType: group.mockup.type || "image/png", itemId: newItem.id, clientName, projectTitle, itemName, onProgress: undefined });
          await registerFileInDb({ ...driveFile, itemId: newItem.id, stage: "mockup" });
          if (driveFile?.fileId) setLocalThumbs(t => ({ ...t, [newItem.id]: driveFile.fileId }));
        }
        setItems(prev => [...prev, { ...newItem, qtys: {}, totalQty: 0 }]);
        const { data: nf }: any = await supabase.from("item_files").select(FILE_COLS).eq("item_id", newItem.id).is("superseded_at", null).order("created_at");
        setFilesByItem(m => ({ ...m, [newItem.id]: nf || [] }));
        const parts: string[] = [];
        if (group.psd) parts.push(`PSD: ${locations.length} location${locations.length !== 1 ? "s" : ""}${hasTag ? " + tag" : ""}`);
        if (group.mockup) parts.push("mockup");
        logJobActivity(job.id, `Item "${itemName}" created — ${parts.join(", ") || "no files"}`);
      } catch (err) { console.error("File drop error:", err); failed.push(itemName); }
    }
    if (failed.length) {
      // A partial/aborted upload must NOT look like success — the item + Drive
      // folder may already exist empty. Same rule as classic.
      setPsdProcessing({ error: `${failed.length} upload${failed.length !== 1 ? "s" : ""} didn't finish: ${failed.join(", ")}. Those items may have empty folders — delete and re-drop.` });
    } else setPsdProcessing(null);
  };

  // ── Drag-reorder gallery cards → items.sort_order ──
  const [dragId, setDragId] = useState<string | null>(null);
  const dropOnCard = async (targetId: string) => {
    if (!dragId || dragId === targetId) { setDragId(null); return; }
    const arr = [...items];
    const from = arr.findIndex((x: any) => x.id === dragId);
    const to = arr.findIndex((x: any) => x.id === targetId);
    if (from < 0 || to < 0) { setDragId(null); return; }
    const [moved] = arr.splice(from, 1);
    arr.splice(to, 0, moved);
    const renumbered = arr.map((x: any, i: number) => ({ ...x, sort_order: (i + 1) * 10 }));
    setItems(renumbered);
    setDragId(null);
    try {
      const supabase = createClient();
      for (let i = 0; i < renumbered.length; i++) {
        if (arr[i].sort_order !== renumbered[i].sort_order) await (supabase.from("items") as any).update({ sort_order: renumbered[i].sort_order }).eq("id", renumbered[i].id);
      }
    } catch (e) { failed("Reorder save failed — not saved", e); }
  };

  // ── PO send (per vendor) — reuses the working classic flow: email the per-vendor
  // PO PDF, then applyPoSentToVendorItems (advance items → in_production + sent
  // date), and record the vendor in type_meta.po_sent_vendors. ──
  const decFor = (vendor: string) => decoratorRecords.find((d: any) => d.name === vendor || d.short_code === vendor);
  const openPoSend = (vendor: string) => {
    const cl = decFor(vendor)?.contacts_list || [];
    const sel: Record<string, boolean> = {};
    cl.forEach((c: any) => { if (c.email) sel[c.email] = true; });
    setRecips(sel);
    setPoShipDate((job.type_meta?.po_ship_dates || {})[vendor] || "");
    setPoMethod((job.type_meta?.po_ship_methods || {})[vendor] || decFor(vendor)?.default_ship_method || "");
    // One-off addresses never carry between sends — the last PO's extra
    // recipient must not ride along on the next vendor's.
    setManualEmails([]); setManualInput("");
    setActErr(""); setPoVendor(vendor);
  };
  // Per-item PO fields (items table).
  const saveItemPO = async (item: any, fieldK: "drive_link" | "incoming_goods" | "production_notes_po" | "packing_notes", value: string) => {
    const v = (value || "").trim() || null;
    if (v === (item[fieldK] ?? null)) return;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, [fieldK]: v } : x));
    try { await (createClient().from("items") as any).update({ [fieldK]: v }).eq("id", item.id); } catch (e) { failed("SaveItemPO failed — not saved", e); }
  };
  const copyPOToAll = async (vendor: string, fieldK: string, value: string) => {
    const targets = (vendorGroups[vendor] || []);
    setItems(prev => prev.map(x => targets.some((t: any) => t.id === x.id) ? { ...x, [fieldK]: value } : x));
    const supabase = createClient();
    for (const t of targets) { try { await (supabase.from("items") as any).update({ [fieldK]: value }).eq("id", t.id); } catch (e) { failed("Copy-to-all failed — not saved", e); } }
  };
  const saveItemRoute = async (item: any, route: string) => {
    const v = route || null;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, shipping_route: v } : x));
    try { await (createClient().from("items") as any).update({ shipping_route: v }).eq("id", item.id); recalcPhase(); } catch (e) { failed("Route save failed — not saved", e); return; }
    const effective = v || job.shipping_route;
    if (effective) await reconcileBoxesForRoute([item.id], effective);
  };
  // Manual mark / unmark a vendor's PO sent (no email) — mirrors classic chips.
  const markPoSent = async (vendor: string): Promise<boolean> => {
    const supabase = createClient();
    try {
      await applyPoSentToVendorItems(supabase, job.id, vendor);
      // Freeze this vendor's expected costs NOW, same as the emailed-PO path —
      // vendors ordered at their checkout (Sticker Mule) never get a PO email,
      // and without the snapshot the billing queue re-priced them off the
      // live rate card (Jon, Sep 17 2026).
      try { await fetch(`/api/jobs/${job.id}/snapshot-po`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vendor }) }); } catch {}
      // LOCAL date. toISOString() is UTC, so a PO sent after 5pm in Las Vegas
      // was stamped with tomorrow (lib/dates todayStr).
      const sentOn = todayStr();
      const r = await patchJobTypeMeta(supabase, job.id, tm => ({ ...tm, po_sent_vendors: Array.from(new Set([...(tm.po_sent_vendors || []), vendor])), po_sent_dates: { ...(tm.po_sent_dates || {}), [vendor]: sentOn } }));
      if (!r.ok) throw new Error(r.error);
      setJob((j: any) => ({ ...j, type_meta: { ...j.type_meta, po_sent_vendors: Array.from(new Set([...(j.type_meta?.po_sent_vendors || []), vendor])), po_sent_dates: { ...(j.type_meta?.po_sent_dates || {}), [vendor]: sentOn } } }));
      setItems(prev => prev.map(x => (cpFor(x)?.printVendor || x.decorator || "Unassigned") === vendor && x.pipeline_stage !== "shipped" ? { ...x, pipeline_stage: "in_production" } : x));
      logJobActivity(job.id, `PO for ${vendor} manually marked sent`);
      recalcPhase();
      return true;
    } catch (e) { failed("MarkPoSent failed — not saved", e); return false; }
  };
  // ORDERED ONLINE: mark the vendor ordered (the Mark sent path, which also
  // freezes the expected cost), then log the card total in billing
  // (api/jobs/[id]/ordered-online) so that line closes on its own.
  const loadOnline = () => fetch(`/api/jobs/${job.id}/ordered-online`).then(r => r.json()).then(d => { if (!d.error) setOnline({ keys: d.online || [], logged: d.logged || {} }); }).catch(() => {});
  useEffect(() => { if (job?.id) loadOnline(); /* eslint-disable-next-line */ }, [job?.id]);
  const ordersOnline = (vendor: string) => online.keys.includes(vendor.toUpperCase().trim());
  const loggedOnline = (vendor: string) => online.logged[vendor.toUpperCase().trim()] || null;
  const orderedOnline = async (vendor: string) => {
    const c = cardIn[vendor] || { amt: "", ref: "" };
    const amount = Math.round((parseFloat(c.amt) || 0) * 100) / 100;
    const set = (p: any) => setCardIn(x => ({ ...x, [vendor]: { ...(x[vendor] || { amt: "", ref: "" }), ...p } }));
    if (amount <= 0) { set({ err: "Enter the card total" }); return; }
    set({ busy: true, err: "" });
    if (!poSentVendors.includes(vendor) && !(await markPoSent(vendor))) { set({ busy: false, err: "Couldn't mark it ordered" }); return; }
    const r = await fetch(`/api/jobs/${job.id}/ordered-online`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vendor, amount, ref: c.ref }) }).then(x => x.json()).catch(() => ({ error: "Couldn't log the card total" }));
    if (r.error) { set({ busy: false, err: r.error }); return; }
    logJobActivity(job.id, `${vendor} ordered online, card total $${amount.toFixed(2)}${c.ref?.trim() ? ` (order ${c.ref.trim()})` : ""}`);
    setCardIn(x => ({ ...x, [vendor]: { amt: "", ref: "" } }));
    loadOnline();
  };
  const unmarkPoSent = async (vendor: string) => {
    const supabase = createClient();
    try {
      await revertPoSentFromVendorItems(supabase, job.id, vendor);
      const r = await patchJobTypeMeta(supabase, job.id, tm => ({ ...tm, po_sent_vendors: (tm.po_sent_vendors || []).filter((v: string) => v !== vendor) }));
      if (!r.ok) throw new Error(r.error);
      setJob((j: any) => ({ ...j, type_meta: { ...j.type_meta, po_sent_vendors: (j.type_meta?.po_sent_vendors || []).filter((v: string) => v !== vendor) } }));
      setItems(prev => prev.map(x => (cpFor(x)?.printVendor || x.decorator || "Unassigned") === vendor && x.pipeline_stage === "in_production" ? { ...x, pipeline_stage: null } : x));
      logJobActivity(job.id, `PO for ${vendor} unmarked`);
      recalcPhase();
    } catch (e) { failed("UnmarkPoSent failed — not saved", e); }
  };
  // Send revised proofs — classic flow: /api/email/notify type proof_revised;
  // the server clears revision_pending_send flags, reload drops the nudge.
  const sendRevised = async () => {
    const recipients = Object.keys(revisedSel).filter(e => revisedSel[e]);
    if (!recipients.length) return;
    setRevisedBusy(true);
    try {
      await fetch("/api/email/notify", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: job.id, type: "proof_revised", recipients, note: revisedNote.trim() || undefined }) });
      logJobActivity(job.id, `Revised proof(s) sent to client (${recipients.length} recipient${recipients.length === 1 ? "" : "s"})`);
      setRevisedOpen(false);
      reloadAllFiles();
    } catch (e) { failed("SendRevised failed — not saved", e); }
    setRevisedBusy(false);
  };
  const doSendPO = async () => {
    if (!poVendor) return;
    const cl = decFor(poVendor)?.contacts_list || [];
    // A typed address counts as a recipient: sending a PO to a vendor's one-off
    // contact, or to ourselves to check it, must not require editing the
    // decorator's contact list (Jon, Sep 2026).
    const typed = typedEmails();
    if (!typed) { setActErr("The email in the box isn't a valid address. Fix it or clear it."); return; }
    const emails = [
      ...cl.filter((c: any) => c.email && recips[c.email]).map((c: any) => c.email),
      ...typed,
    ];
    if (!emails.length) { setActErr("Select a recipient, or type an email address below."); return; }
    if (!poShipDate) { setActErr("Set a ship date."); return; }
    setActBusy(true); setActErr("");
    try {
      // Bake any unbaked proof PDFs for this vendor's items into Drive FIRST —
      // the folder the PO links to must hold the proof docs the client approved.
      // Same send-time bake as the quote path (90s valve inside bakeProofPdfs);
      // was the deferred "decorator PDF bake" on the proof-flow punch list.
      const vendorItems = vendorGroups[poVendor] || [];
      const poNeedBake = vendorItems.filter((it: any) => !onVersions(it) && needsProof(it) && (!hasApprovedProof(filesByItem[it.id]) || it.proof_spec?.specDirty) && it.proof_spec && ((it.proof_spec.bakedRendererVersion == null) || it.proof_spec.bakedRendererVersion < PROOF_RENDERER_VERSION || it.proof_spec.specDirty)).map((x: any) => x.id);
      if (poNeedBake.length) await bakeProofPdfs(poNeedBake);
      const supabase = createClient();
      const [to, ...cc] = emails;
      const alreadySent = ((job.type_meta?.po_sent_vendors) || []).includes(poVendor);
      const r1 = await patchJobTypeMeta(supabase, job.id, tm => ({ ...tm, po_ship_dates: { ...(tm.po_ship_dates || {}), [poVendor]: poShipDate }, po_ship_methods: { ...(tm.po_ship_methods || {}), [poVendor]: poMethod || null } }));
      if (!r1.ok) throw new Error(r1.error);
      const r = await fetch("/api/email/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "po", jobId: job.id, vendor: poVendor, recipientEmail: to, ccEmails: cc, revised: alreadySent }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "PO email failed");
      await applyPoSentToVendorItems(supabase, job.id, poVendor);
      try { await fetch(`/api/jobs/${job.id}/snapshot-po`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vendor: poVendor }) }); } catch {}
      // record the send on the LIVE row (the server just added the cost
      // snapshot + sent-PDF refs; a stale whole-blob write is refused)
      // LOCAL date. toISOString() is UTC, so a PO sent after 5pm in Las Vegas
      // was stamped with tomorrow (lib/dates todayStr).
      const sentOn = todayStr();
      const r2 = await patchJobTypeMeta(supabase, job.id, tm => ({ ...tm, po_sent_vendors: Array.from(new Set([...(tm.po_sent_vendors || []), poVendor])), po_sent_dates: { ...(tm.po_sent_dates || {}), [poVendor]: sentOn } }));
      if (!r2.ok) throw new Error(`PO emailed, but recording it failed: ${r2.error}`);
      refetchTypeMeta();
      setItems(prev => prev.map(x => (cpFor(x)?.printVendor || x.decorator || "Unassigned") === poVendor && x.pipeline_stage !== "shipped" ? { ...x, pipeline_stage: "in_production" } : x));
      setPoVendor(null);
      recalcPhase();
    } catch (e: any) { setActErr(e.message || "Send failed"); } finally { setActBusy(false); }
  };

  // ── spine ──
  const phase = job?.phase || "intake";
  const beyond = (p: string, list: string[]) => list.includes(p);
  const flags = {
    quoted: !!tm.quote_sent_at,
    approved: !!job?.quote_approved,
    invoiced: !!invNum,
    grew: invoicedSub > 0 && toInvoice > 0.5,
    paid: invoiced > 0 && paid >= invoiced - 0.5,
    po: Array.isArray(tm.po_sent_vendors) && tm.po_sent_vendors.length > 0,
  };
  const spine = [
    { cap: "Quoted", state: flags.quoted ? "done" : "todo" },
    { cap: "Approved", state: flags.approved ? "done" : "todo" },
    { cap: "Invoiced", state: flags.grew ? "warn" : flags.invoiced ? "done" : "todo" },
    { cap: "Paid", state: flags.paid ? "done" : "todo" },
    { cap: "PO · Blanks", state: flags.po ? "done" : "todo" },
    { cap: "Production", state: phase === "production" ? "now" : beyond(phase, ["receiving", "fulfillment", "complete"]) ? "done" : "todo" },
    { cap: "Receiving", state: phase === "receiving" ? "now" : beyond(phase, ["fulfillment", "complete"]) ? "done" : "todo" },
    { cap: "Staging", state: phase === "fulfillment" ? "now" : phase === "complete" ? "done" : "todo" },
  ];
  const segBg = (s: string) => s === "done" ? T.green : s === "warn" ? T.amber : s === "now" ? "transparent" : T.border;

  // ── art / production summaries ──
  // V2 keys proof state off artwork_status only (no file map here). n_a items are
  // excluded from the count and never gate — lib/proof-gate is the one rule.
  const proofC = proofCounts(items);
  const artApproved = proofC.approved;
  const inProd = items.filter((it: any) => it.pipeline_stage === "in_production").length;
  const shipped = items.filter((it: any) => it.pipeline_stage === "shipped").length;
  // only items with a blank to buy (lib/pricing needsBlankBuy): a sticker isn't a card purchase
  const blankItems = items.filter((it: any) => needsBlankBuy(it));
  const blanksOrdered = blankItems.filter((it: any) => it.blanks_order_number || it.blanks_order_cost != null).length;

  // ── order gates (mirror BlanksTab): quote approved · payment (terms-specific)
  // · all proofs approved. All three must be met before ordering blanks / POs. ──
  const terms = (job?.payment_terms || "").toLowerCase();
  const paymentGate = /^net/.test(terms) ? flags.approved : terms === "deposit_balance" ? payments.some((p: any) => p.status === "paid") : flags.paid;
  const proofGate = items.length > 0 && artApproved === proofC.total;
  const canOrder = flags.approved && paymentGate && proofGate;

  // ── per-vendor PO grouping. Group by the costing printVendor (what the PO PDF
  // route filters on with ?vendor=), matching the current PO tab. costing_data
  // rides on `job`. Fall back to the decorator assignment name. ──
  const poSentVendors: string[] = Array.isArray(tm.po_sent_vendors) ? tm.po_sent_vendors : [];
  const costProds: any[] = job?.costing_data?.costProds || [];
  const cpFor = (item: any) => findCostProd(costProds, item, items.map((x: any) => x.id));
  // Blank estimate = THE costing math (lib/pricing blankCostTotals on the same
  // assembled costProd the Cost tab prices): per-size price × per-size qty,
  // raw and buffered. Never cost_per_unit × qty — that's a plain average across
  // sizes and overstates a normal run whenever 2XL+ cost more.
  const blankFor = (item: any) => blankCostTotals(assemble(item));
  const vendorGroups: Record<string, any[]> = {};
  // Archived items are closed out — never surface them as a PO group (an
  // archived item with no vendor produced a phantom "Unassigned" PO on 047).
  for (const item of items) {
    if (item.archived_at) continue;
    const v = cpFor(item)?.printVendor || item.decorator || "Unassigned";
    (vendorGroups[v] ||= []).push(item);
  }
  // Art drift: a vendor was sent a PO (release = the exact files handed over)
  // and an item's production files have changed since. The printer is working
  // from stale files until the PO is re-sent — HPD-2608-042 printed 52 wrong
  // shirts this way (Sep 18 2026). Legacy POs (no release) fall back to
  // "uploaded on a later day than the PO date".
  const artDrift = Object.entries(vendorGroups).filter(([v]) => poSentVendors.includes(v)).map(([v, its]) => {
    const rel = releaseFor(tm, v);
    const date = tm.po_sent_dates?.[v] || null;
    const changed = its.map((it: any) => {
      const live = (filesByItem[it.id] || []).filter((f: any) => (PRODUCTION_STAGES as readonly string[]).includes(f.stage))
        .map((f: any) => ({ id: f.id, itemId: it.id, name: f.file_name, stage: f.stage, createdAt: f.created_at }));
      const d = itemDrift(it.id, live as any, rel, date);
      return d.changed ? { item: it, added: d.afterPo, removed: d.removed } : null;
    }).filter(Boolean) as { item: any; added: any[]; removed: any[] }[];
    return changed.length ? { vendor: v, version: rel?.version || null, items: changed } : null;
  }).filter(Boolean) as { vendor: string; version: number | null; items: { item: any; added: any[]; removed: any[] }[] }[];

  // ── THE ASSEMBLER (Track-2 core) ──────────────────────────────────────────
  // One place that joins the three homes into the `p` the shared cost engine
  // eats: qty ← buy_sheet_lines (single source), blank cost ← items (raw), the
  // rest of the pricing (vendor, print locations, margin, override) ← costing_data.
  // Every V2 cost read/calc goes through this — never costProds.qtys directly.
  const costMargin = job?.costing_data?.costMargin || "30%";
  const inclShip = job?.costing_data?.inclShip !== false;
  const inclCC = job?.costing_data?.inclCC !== false;
  const assemble = (item: any) => {
    const cp = decoState[item.id] || cpFor(item) || {};          // decoState overlays unsaved decoration edits
    const bslQtys = { ...(item.qtys || {}) };                    // items.qtys is built from buy_sheet_lines upstream
    const blankCosts = (item.blank_costs && Object.keys(item.blank_costs).length) ? item.blank_costs : (cp.blankCosts || {});
    // items.is_fleece is canonical (saved cp as legacy fallback) — without
    // this overlay every assemble-based persist rebuilt the costProd
    // fleece-less and calcCostProduct priced WITHOUT the upcharge whenever
    // the blob lacked the flag (the Ops Health fleece tripwire, 2608-004).
    return { ...cp, id: item.id, name: item.name, qtys: bslQtys, totalQty: sumQ(bslQtys), blankCosts, blank_vendor: item.blank_vendor, garment_type: item.garment_type, isFleece: !!(item.is_fleece || cp.isFleece) };
  };
  const allAssembled = items.map(assemble);

  // Debounced flush of decoration edits → costing_data (surgical) + recomputed
  // items.sell_per_unit. Reads via refs (assembleNow) so a stale timer closure
  // still sees the current edits. Fresh read-modify-write so nothing is clobbered.
  const flushDeco = async () => {
    const ids = Object.keys(pendingRef.current); pendingRef.current = {};
    if (!ids.length) return;
    const ds = decoStateRef.current;
    const its = itemsRef.current;
    const assembleNow = (item: any) => {
      const cp = ds[item.id] || cpFor(item) || {};
      const q = { ...(item.qtys || {}) };
      const bc = (item.blank_costs && Object.keys(item.blank_costs).length) ? item.blank_costs : (cp.blankCosts || {});
      return { ...cp, id: item.id, name: item.name, qtys: q, totalQty: sumQ(q), blankCosts: bc, blank_vendor: item.blank_vendor, garment_type: item.garment_type, isFleece: !!(item.is_fleece || cp.isFleece) };
    };
    const supabase = createClient();
    try {
      const { data: fresh }: any = await supabase.from("jobs").select("costing_data").eq("id", job.id).single();
      const cd = fresh?.costing_data || job.costing_data || { costProds: [] };
      const cps = (Array.isArray(cd.costProds) ? cd.costProds : []).map((c: any) => ({ ...c }));
      const allNow = its.map(assembleNow);
      const sellUpdates: { id: string; sell: number }[] = [];
      const flushedById: Record<string, any> = {};
      for (const id of ids) {
        const item = its.find((x: any) => x.id === id); if (!item) continue;
        const p = assembleNow(item);
        flushedById[id] = p;
        const idx = findCostProdIndex(cps, item, its.map((x: any) => x.id));
        // Apply ONLY decoration fields from p; keep the DB's qtys/blankCosts/name
        // (those are owned by buy_sheet_lines / items — don't let a deco edit touch them).
        if (idx >= 0) cps[idx] = { ...cps[idx], ...p, qtys: cps[idx].qtys ?? p.qtys, blankCosts: cps[idx].blankCosts ?? p.blankCosts, name: cps[idx].name ?? p.name };
        else cps.push(p);
        if (Object.keys(printers).length) { try { const r: any = calcCostProduct(p, costMargin, inclShip, inclCC, allNow, printers); if (r) sellUpdates.push({ id, sell: Math.round((r.sellPerUnit || 0) * 100) / 100 }); } catch {} }
      }
      await (supabase.from("jobs") as any).update({ costing_data: { ...cd, costProds: stripQtyCopies(cps), _savedAt: new Date().toISOString() } }).eq("id", job.id);
      for (const u of sellUpdates) await (supabase.from("items") as any).update({ sell_per_unit: u.sell }).eq("id", u.id);
      // Auto-create/update decorator assignments for flushed items with a
      // vendor — classic CostingTab did this on save; the vendor portal, PO
      // sent-date tracking, and boards all key off decorator_assignments.
      for (const id of ids) {
        const p = flushedById[id]; if (!p?.printVendor) continue;
        const dec: any = decoratorRecords.find((d: any) => d.short_code === p.printVendor || d.name === p.printVendor);
        if (!dec) continue;
        const decoType = p.decorationType || "screen_print";
        const { data: existing }: any = await supabase.from("decorator_assignments").select("id").eq("item_id", id).limit(1).maybeSingle();
        if (existing) await (supabase.from("decorator_assignments") as any).update({ decorator_id: dec.id, decoration_type: decoType }).eq("id", existing.id);
        // pipeline_stage starts NULL on insert (PO send sets in_production).
        else await (supabase.from("decorator_assignments") as any).insert({ item_id: id, decorator_id: dec.id, decoration_type: decoType, pipeline_stage: null });
      }
      if (sellUpdates.length) setItems(prev => prev.map(x => { const u = sellUpdates.find(s => s.id === x.id); return u ? { ...x, sell_per_unit: u.sell } : x; }));
      // Keep costing_summary (Reports / God Mode KPIs) in step — same
      // fire-and-forget classic ProductBuilder uses after item mutations.
      refreshFinancials();
    } catch (e) { failed("Deco flush failed — not saved", e); }
  };
  const schedulePersist = (item: any, newP: any) => {
    pendingRef.current[item.id] = newP;
    clearTimeout(persistTimer.current);
    persistTimer.current = setTimeout(flushDeco, 700);
  };
  // Unload guard — deco edits flush on a 700ms debounce; leaving the page
  // inside that window must warn (beforeunload) and best-effort flush
  // (pagehide). flushRef so the handlers always call the CURRENT closure.
  const flushRef = React.useRef(flushDeco); flushRef.current = flushDeco;
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => { if (Object.keys(pendingRef.current).length) { e.preventDefault(); e.returnValue = ""; } };
    const onPageHide = () => { if (Object.keys(pendingRef.current).length) { clearTimeout(persistTimer.current); flushRef.current(); } };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    return () => { window.removeEventListener("beforeunload", onBeforeUnload); window.removeEventListener("pagehide", onPageHide); };
  }, []);
  // DecorationPanel's edit hooks. updateProd = one item; setCostProds = fn over
  // the whole array (copy-to-all / apply-vendor-below).
  const updateProd = (i: number, newP: any) => {
    const item = items[i]; if (!item) return;
    setDecoState(s => ({ ...s, [item.id]: newP }));
    schedulePersist(item, newP);
  };
  const setCostProdsFn = (fn: any) => {
    const next = fn(allAssembled);
    setDecoState(s => { const m = { ...s }; next.forEach((np: any, idx: number) => { const it = items[idx]; if (it) m[it.id] = np; }); return m; });
    next.forEach((np: any, idx: number) => { const it = items[idx]; if (it) schedulePersist(it, np); });
  };
  // Per-item shipping buffer override (costProd.shipRate) — rides the same deco
  // overlay + flush (which recomputes sell). Blank = auto by garment type.
  const saveShipRate = (item: any, raw: string) => {
    if (costsLocked) return;
    const v = raw === "" ? null : (parseFloat(String(raw).replace(/[^0-9.]/g, "")) || 0);
    const next: any = { ...assemble(item) };
    if (v == null) delete next.shipRate; else next.shipRate = v;
    setDecoState(s => ({ ...s, [item.id]: next }));
    schedulePersist(item, next);
  };
  // ── Pull print data from PSDs (ported from classic CostingTab, Jul 28 —
  // Taylor: V2 cost tab wasn't seeding print locations). Fast path = the
  // psd_locations cached on item_files.notes at upload; fallback = parse the
  // PSD with ag-psd. Seeds ONLY items with no print locations yet, and writes
  // through the normal deco overlay + debounced flush (fresh RMW + _savedAt
  // stamp + sell recompute + refresh-financials — the guarded path). ──
  // manual = the button: say why nothing happened (it used to just stop).
  const pullFromPsds = async (manual = false) => {
    if (isCostingLocked(job) || pullingPsds) return 0;
    const needs = items.filter((it: any) => {
      const cp = decoState[it.id] || cpFor(it) || {};
      return !Object.values(cp.printLocations || {}).some((l: any) => l?.location);
    });
    if (!needs.length) { if (manual) failed("Every item already has print locations - clear one to re-pull it"); return 0; }
    setPullingPsds(true);
    let populated = 0;
    const unread: string[] = [];
    try {
      const supabase = createClient();
      const { data: psdFiles } = await supabase.from("item_files")
        .select("item_id, drive_file_id, file_name, notes")
        .in("item_id", needs.map((it: any) => it.id))
        .is("superseded_at", null)
        .ilike("file_name", "%.psd");
      if (!psdFiles?.length) { if (manual) failed("No PSD on the items that need print locations"); return 0; }
      const psdByItem: Record<string, any> = {};
      for (const f of psdFiles as any[]) { if (!psdByItem[f.item_id]) psdByItem[f.item_id] = f; }
      const PLACEMENT_MAP: Record<string, string> = { Front: "Full Front", "Full Front": "Full Front", Back: "Full Back", "Full Back": "Full Back", "Left Chest": "Left Chest", "Right Chest": "Right Chest", "Left Sleeve": "Left Sleeve", "Right Sleeve": "Right Sleeve", Neck: "Neck", Hood: "Hood", Pocket: "Pocket" };
      const SKIP_GROUPS = ["Shirt Color", "Shadows", "Highlights", "Mask", "Client Art"];
      for (const [itemId, psdFile] of Object.entries(psdByItem)) {
        const item = needs.find((x: any) => x.id === itemId); if (!item) continue;
        try {
          let locs: { placement: string; colorCount: number }[] | null = null;
          let hasTag = false;
          let cached: any = null;
          try { cached = psdFile.notes ? JSON.parse(psdFile.notes) : null; } catch {}
          if (cached?.psd_locations) { locs = cached.psd_locations; hasTag = !!cached.psd_has_tag; }
          else {
            // Layer tree read server-side from the head of the file only
            // (lib/psd-layers): any color mode or bit depth, no 300MB pull.
            // ag-psd refused CMYK and failed silently (Echelon, Dec 14 2026).
            const res = await fetch(`/api/files/psd-layers?id=${encodeURIComponent(psdFile.drive_file_id)}`);
            const body: any = await res.json().catch(() => ({}));
            if (!res.ok) { unread.push(`${item.name}: ${body?.error || "couldn't read the PSD"}`); continue; }
            const groups: any[] = body.tree || [];
            locs = [];
            for (const g of groups) {
              if (SKIP_GROUPS.includes(g.name as string)) continue;
              const isTag = (g.name || "").toLowerCase() === "tag" || (g.name || "").toLowerCase() === "tags";
              if (isTag) { hasTag = true; continue; }
              if (!g.children?.length) continue;
              locs.push({ placement: (g.name || "") as string, colorCount: g.children.filter((l: any) => !SKIP_GROUPS.includes(l.name) && l.name).length });
            }
          }
          if (!locs?.length && !hasTag) { unread.push(`${item.name}: no print groups in ${psdFile.file_name}`); continue; }
          const newLocations: Record<string, any> = {};
          let locIdx = 1;
          for (const loc of locs || []) {
            newLocations[String(locIdx)] = { location: PLACEMENT_MAP[loc.placement] || loc.placement, screens: loc.colorCount || 0, printer: "" };
            locIdx++;
          }
          for (let pad = locIdx; pad <= 6; pad++) newLocations[String(pad)] = {};
          const next: any = { ...assemble(item), printLocations: newLocations, printCount: locIdx - 1 };
          if (hasTag) next.tagPrint = true;
          setDecoState(s => ({ ...s, [itemId]: next }));
          schedulePersist(item, next);
          populated++;
        } catch (e) { console.warn("[Pull from PSDs] item failed:", itemId, e); unread.push(`${item.name}: couldn't read the PSD`); }
      }
      if (unread.length && manual) failed(`Pull from PSDs - ${unread.join(" · ")}`);
      if (populated > 0) logJobActivity(job.id, `Print data pulled from PSDs on ${populated} item${populated === 1 ? "" : "s"}`);
    } finally { setPullingPsds(false); }
    return populated;
  };
  // Auto-seed once per visit (classic fired its auto-detect on load) — only
  // un-costed items are touched, so an already-priced job is never rewritten.
  useEffect(() => {
    // Wait for decorator pricing so the flush can compute sells for what we seed.
    if (psdAutoRan.current || !items.length || !job?.id || !Object.keys(printers).length) return;
    psdAutoRan.current = true;
    pullFromPsds();
    // eslint-disable-next-line
  }, [items.length, job?.id, Object.keys(printers).length]);

  // Job-level margin / shipping / CC change → recompute + persist EVERY item's
  // sell through the shared engine (respects per-item overrides), + costing_data.
  const recomputeAllSells = async (patch: { costMargin?: string; inclShip?: boolean; inclCC?: boolean }) => {
    if (isCostingLocked(job)) return;
    const nextMargin = patch.costMargin ?? costMargin;
    const nextInclShip = patch.inclShip ?? inclShip;
    const nextInclCC = patch.inclCC ?? inclCC;
    setJob((j: any) => ({ ...j, costing_data: { ...(j.costing_data || {}), costMargin: nextMargin, inclShip: nextInclShip, inclCC: nextInclCC } }));
    const supabase = createClient();
    const sells: Record<string, number> = {};
    if (Object.keys(printers).length) {
      const allA = items.map(assemble);
      items.forEach((it: any) => { try { const r: any = calcCostProduct(assemble(it), nextMargin, nextInclShip, nextInclCC, allA, printers); if (r) sells[it.id] = Math.round((r.sellPerUnit || 0) * 100) / 100; } catch {} });
    }
    if (Object.keys(sells).length) setItems(prev => prev.map(x => sells[x.id] != null ? { ...x, sell_per_unit: sells[x.id] } : x));
    try {
      const { data: fresh }: any = await supabase.from("jobs").select("costing_data").eq("id", job.id).single();
      const cd = { ...(fresh?.costing_data || job.costing_data || {}), costMargin: nextMargin, inclShip: nextInclShip, inclCC: nextInclCC, _savedAt: new Date().toISOString() };
      if (Array.isArray((cd as any).costProds)) (cd as any).costProds = stripQtyCopies((cd as any).costProds);
      await (supabase.from("jobs") as any).update({ costing_data: cd }).eq("id", job.id);
      for (const [id, sell] of Object.entries(sells)) await (supabase.from("items") as any).update({ sell_per_unit: sell }).eq("id", id);
      refreshFinancials();
    } catch (e) { failed("Recompute-all failed — not saved", e); }
  };
  const toggleCostRevise = () => {
    if (costRevise) { setCostRevise(false); logJobActivity(job.id, "Cost revision closed"); return; }
    // Pin every item's sell where no override exists yet. A $0/blank sell is
    // left alone: there is no invoiced price to protect.
    setCostProdsFn((all: any[]) => all.map((cp: any, idx: number) => {
      const it = items[idx];
      if (!it || (cp.sellOverride != null && cp.sellOverride !== "")) return cp;
      const sell = Number(it.sell_per_unit) || 0;
      return sell > 0 ? { ...cp, sellOverride: sell } : cp;
    }));
    setCostRevise(true);
    logJobActivity(job.id, "Costs opened for revision · invoiced prices pinned");
  };
  const toggleUnlock = async () => {
    const unlocked = !job?.type_meta?.costing_unlocked;
    setJob((j: any) => ({ ...j, type_meta: { ...(j.type_meta || {}), costing_unlocked: unlocked } }));
    try { const r = await patchJobTypeMeta(createClient(), job.id, tm => ({ ...tm, costing_unlocked: unlocked })); if (!r.ok) throw new Error(r.error); logJobActivity(job.id, unlocked ? "Costing unlocked to revise" : "Costing re-locked"); } catch (e) { failed("Lock toggle failed — not saved", e); }
  };
  const calcFor = (item: any) => {
    if (!Object.keys(printers).length) return null;             // wait for decorator pricing
    try { return calcCostProduct(assemble(item), costMargin, inclShip, inclCC, allAssembled, printers); }
    catch { return null; }
  };

  // Per-SIZE blank cost (2XL/3XL upcharges) — refines items.blank_costs one
  // size at a time; cost_per_unit re-derives as the avg of the >0 per-size
  // costs (same formula as CostingTab save + applyBlankToItem).
  const saveBlankSizeCost = async (item: any, sz: string, raw: string) => {
    if (costsLocked) return;
    const val = raw === "" ? 0 : parseFloat(String(raw).replace(/[^0-9.]/g, "")) || 0;
    const prevVal = Number((item.blank_costs || {})[sz] ?? item.cost_per_unit ?? 0);
    if (val === prevVal) return;
    const blank_costs: Record<string, number> = {};
    Object.keys(item.qtys || {}).forEach(s => { blank_costs[s] = Number((item.blank_costs || {})[s] ?? item.cost_per_unit ?? 0); });
    blank_costs[sz] = val;
    const costVals = Object.values(blank_costs).filter(v => v > 0);
    const cost_per_unit = costVals.length ? Math.round(costVals.reduce((a, v) => a + v, 0) / costVals.length * 100) / 100 : 0;
    const nextItem = { ...item, blank_costs, cost_per_unit };
    const r = Object.keys(printers).length ? (() => { try { return calcCostProduct(assemble(nextItem), costMargin, inclShip, inclCC, items.map(x => x.id === item.id ? assemble(nextItem) : assemble(x)), printers); } catch { return null; } })() : null;
    const sell = r ? Math.round(((r as any).sellPerUnit || 0) * 100) / 100 : item.sell_per_unit;
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, blank_costs, cost_per_unit, sell_per_unit: sell } : x));
    try {
      const upd: any = { blank_costs, cost_per_unit };
      if (r) upd.sell_per_unit = sell;
      await (createClient().from("items") as any).update(upd).eq("id", item.id);
      refreshFinancials();
    } catch (e) { failed("Per-size cost save failed — not saved", e); }
  };

  // Set / clear the per-item sell OVERRIDE — the single invoice-truth control.
  // Override has no home but costing_data.costProds[i].sellOverride, so this is
  // a SURGICAL read-modify-write: fetch fresh costing_data, change ONLY this
  // item's sellOverride, write back (qtys/blankCosts untouched → no drift), then
  // persist the resulting items.sell_per_unit (override value, or recomputed auto).
  const saveOverride = async (item: any, raw: string) => {
    if (isCostingLocked(job)) return;
    const supabase = createClient();
    const trimmed = (raw || "").trim();
    const override = trimmed === "" ? null : (parseFloat(trimmed.replace(/[^0-9.]/g, "")) || 0);
    let sell = Number(item.sell_per_unit) || 0;
    if (override != null) {
      sell = Math.round(override * 100) / 100;
    } else if (Object.keys(printers).length) {
      // cleared → recompute the auto sell via the engine with override removed
      const pAuto: any = { ...assemble(item) }; delete pAuto.sellOverride;
      try { const rr: any = calcCostProduct(pAuto, costMargin, inclShip, inclCC, items.map(x => x.id === item.id ? pAuto : assemble(x)), printers); if (rr) sell = Math.round((rr.sellPerUnit || 0) * 100) / 100; } catch {}
    }
    setItems(prev => prev.map(x => x.id === item.id ? { ...x, sell_per_unit: sell } : x));
    // reflect the override in the overlay so the Cost tab shows it immediately
    setDecoState(s => ({ ...s, [item.id]: { ...(s[item.id] || cpFor(item) || {}), sellOverride: override } }));
    try {
      const { data: fresh }: any = await supabase.from("jobs").select("costing_data").eq("id", job.id).single();
      const cd = fresh?.costing_data || job.costing_data || { costProds: [] };
      const cps = (Array.isArray(cd.costProds) ? cd.costProds : []).map((c: any) => ({ ...c }));
      const idx = findCostProdIndex(cps, item, items.map((x: any) => x.id));
      if (idx >= 0) { if (override == null) delete cps[idx].sellOverride; else cps[idx].sellOverride = override; }
      else if (override != null) cps.push({ ...assemble(item), sellOverride: override });   // first costing entry for this item
      await (supabase.from("jobs") as any).update({ costing_data: { ...cd, costProds: stripQtyCopies(cps), _savedAt: new Date().toISOString() } }).eq("id", job.id);
      await (supabase.from("items") as any).update({ sell_per_unit: sell }).eq("id", item.id);
      refreshFinancials();
    } catch (e) { failed("Override save failed — not saved", e); }
  };

  const lbl: React.CSSProperties = { fontSize: 9.5, fontWeight: 800, letterSpacing: "0.12em", textTransform: "uppercase", color: T.faint };
  // Worksheet + pricing header labels: T.faint (38% white) is unreadable on the
  // card at these sizes (Jon 2026-08-25) — same eyebrow, readable tier.
  const wlbl: React.CSSProperties = { ...lbl, color: "rgba(255,255,255,0.72)" };
  const previewBtn: React.CSSProperties = { fontSize: 12, fontWeight: 800, color: T.text, textDecoration: "none", padding: "8px 15px", borderRadius: 999, border: `1px solid ${T.border}`, background: T.card };
  const actBtn: React.CSSProperties = { fontSize: 12, fontWeight: 800, color: "#0a0a0a", background: T.accent, border: "none", borderRadius: 999, padding: "9px 16px", cursor: "pointer", fontFamily: font };
  const ghostBtn: React.CSSProperties = { ...previewBtn, cursor: "pointer", fontFamily: font };
  // colorScheme dark → native controls (date-picker calendar icon, selects)
  // render their glyphs white instead of black-on-dark.
  const field: React.CSSProperties = { padding: "9px 11px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.text, fontSize: 13.5, fontFamily: font, outline: "none", boxSizing: "border-box", width: "100%", colorScheme: "dark" };
  const block = (id: string, tick: "done" | "now" | "todo" | "warn", title: string, summary: string, body: React.ReactNode, dim = false) => (
    <div id={id} style={{ border: `1px solid ${tick === "warn" ? T.amber + "88" : T.border}`, borderRadius: 16, background: tick === "warn" ? `${T.amber}0d` : T.card, marginTop: 14, overflow: "hidden", opacity: dim && !open[id] ? 0.6 : 1 }}>
      <div onClick={() => toggle(id)} style={{ display: "flex", alignItems: "center", gap: isMobile ? 10 : 14, padding: isMobile ? "14px 14px" : "16px 20px", cursor: "pointer" }}>
        <span style={{ width: 22, height: 22, borderRadius: "50%", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 800,
          background: tick === "done" ? T.greenDim : tick === "now" ? "rgba(107,176,232,.14)" : tick === "warn" ? `${T.amber}22` : "transparent",
          color: tick === "done" ? T.green : tick === "now" ? "#6bb0e8" : tick === "warn" ? T.amber : T.faint,
          border: `1px solid ${tick === "done" ? T.green + "66" : tick === "now" ? "#6bb0e880" : tick === "warn" ? T.amber + "88" : T.border}` }}>{tick === "done" ? "✓" : tick === "now" ? "◉" : tick === "warn" ? "!" : "○"}</span>
        <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: isMobile ? "column" : "row", alignItems: isMobile ? "flex-start" : "center", gap: isMobile ? 3 : 14 }}>
          <span style={{ fontSize: 14, fontWeight: 800, letterSpacing: "0.02em", textTransform: "uppercase", whiteSpace: "nowrap" }}>{title}</span>
  <span style={{ flex: 1, fontSize: 12.5, color: tick === "warn" ? T.amber : T.muted, fontFamily: mono, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: isMobile ? "normal" : "nowrap", lineHeight: 1.35, fontWeight: tick === "warn" ? 700 : 400 }}>{summary}</span>
        </span>
        <span style={{ color: T.faint, fontSize: 13, transform: open[id] ? "none" : "rotate(-90deg)", transition: "transform .2s" }}>▾</span>
      </div>
      {open[id] && <div style={{ padding: isMobile ? "4px 12px 16px" : "4px 20px 20px", borderTop: `1px solid ${T.border}55` }}>{body}</div>}
    </div>
  );

  const it = wsIndex !== null ? items[wsIndex] : null;

  // ── Job pricing — margin / shipping / CC toggles / cost request / lock +
  // project totals. ONE computation, two renders: "full" = the worksheet's
  // pinned footer (adjust margin without leaving the item — Jon 2026-08-25),
  // "summary" = read-only totals in the Products header. Job-wide either way.
  const renderPricing = (mode: "full" | "summary") => {
            let rev = 0, blank = 0, po = 0, ship = 0;
            items.forEach((it: any) => { const r: any = calcFor(it); const q = qtyOf(it); rev += (Number(it.sell_per_unit) || 0) * q; if (r) { blank += r.blankCost || 0; po += r.poTotal || 0; ship += r.shipping || 0; } });
            const cc = inclCC ? rev * 0.03 : 0;
            const cost = blank + po + ship + cc;
            const profit = rev - cost;
            const margin = rev > 0 ? profit / rev : 0;
            const marginColor = margin >= 0.30 ? T.green : margin >= 0.20 ? T.amber : T.red;
            const actualBlanks = items.reduce((a: number, it: any) => a + (Number(it.blanks_order_cost) || 0), 0);
            // complete jobs lock even when never quoted, so they need the button too
            const isCommitted = !!(job.quote_approved || job.type_meta?.quote_sent_at || job.phase === "complete");
            const tog = (on: boolean, label: string, onClick: () => void) => (
              <button onClick={() => !locked && onClick()} disabled={locked} style={{ display: "flex", alignItems: "center", gap: 7, background: "none", border: "none", cursor: locked ? "default" : "pointer", fontFamily: font, opacity: locked ? 0.6 : 1 }}>
                <span style={{ width: 30, height: 17, borderRadius: 9, background: on ? T.accent : T.card, border: `1px solid ${on ? T.accent : T.border}`, position: "relative" }}><span style={{ position: "absolute", top: 2, left: on ? 14 : 2, width: 11, height: 11, borderRadius: "50%", background: on ? T.bg : "#fff" }} /></span>
                <span style={{ fontSize: 12, color: T.muted }}>{label}</span>
              </button>
            );
            if (mode === "summary") {
              // Products header: read-only project totals at a glance. Controls
              // live in the worksheet footer (open any item to adjust).
              return (
                <div style={{ display: "flex", alignItems: "baseline", gap: 18, flexWrap: "wrap", padding: "2px 0 10px", fontFamily: mono, fontSize: 12.5 }}>
                  {([["Revenue", fmtMoney(rev), T.text], ["Net profit", fmtMoney(profit), marginColor], ["Margin", (margin * 100).toFixed(1) + "%", marginColor]] as any[]).map(([l, v, c]: any) => (
                    <span key={l}><span style={{ ...wlbl, marginRight: 6 }}>{l}</span><b style={{ color: c }}>{v}</b></span>
                  ))}
                  <span style={{ fontSize: 11, color: T.faint, fontFamily: font }}>{costMargin} target{locked ? " · 🔒 locked" : ""} · open any item to adjust</span>
                </div>
              );
            }
            return (
              <div style={{ background: T.surface, borderBottom: `1px solid ${T.border}`, padding: "12px 18px", flexShrink: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", marginBottom: 12 }}>
                  <span style={{ ...wlbl, color: T.amber }}>Job pricing · all items</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={wlbl}>Margin</span>
                    <div style={{ display: "flex", gap: 2, background: T.card, borderRadius: 6, padding: 2 }}>
                      {["10%", "15%", "20%", "25%", "30%"].map(m => (
                        <button key={m} onClick={() => !locked && recomputeAllSells({ costMargin: m })} disabled={locked}
                          style={{ background: costMargin === m ? T.amber : "transparent", color: costMargin === m ? "#0a0a0a" : T.muted, border: "none", borderRadius: 4, padding: "3px 8px", fontSize: 11, fontFamily: mono, cursor: locked ? "default" : "pointer" }}>{m}</button>
                      ))}
                    </div>
                  </div>
                  {tog(inclShip, "Shipping", () => recomputeAllSells({ inclShip: !inclShip }))}
                  {tog(inclCC, "CC fees", () => recomputeAllSells({ inclCC: !inclCC }))}
                  <div style={{ flex: 1 }} />
                  <div style={{ position: "relative" }}>
                    <button onClick={() => setCostReqMenu(m => !m)} style={{ fontSize: 11, fontWeight: 700, padding: "6px 13px", borderRadius: 999, border: `1px solid ${T.border}`, background: T.card, color: T.text, cursor: "pointer", fontFamily: font }}>Cost request ▾</button>
                    {costReqMenu && (
                      <>
                        <div onClick={() => setCostReqMenu(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                        <div style={{ position: "absolute", top: 32, right: 0, zIndex: 41, background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, minWidth: 210, padding: 5, boxShadow: "0 12px 40px rgba(0,0,0,0.4)" }}>
                          <button onClick={() => { setCostReqMenu(false); setRfqOpen(true); }} style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px", background: "none", border: "none", cursor: "pointer", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: T.text, borderRadius: 7 }}>Decorator quote (RFQ)</button>
                          <button onClick={() => { setCostReqMenu(false); setArtReqOpen(true); }} style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px", background: "none", border: "none", cursor: "pointer", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: T.text, borderRadius: 7 }}>Send to designer</button>
                        </div>
                      </>
                    )}
                  </div>
                  {isCommitted && locked && (
                    <button onClick={toggleCostRevise} title={costRevise ? "Close cost revision" : "Change decoration, blank and shipping costs. Each item's price stays at what was invoiced; only the margin moves."}
                      style={{ fontSize: 11, fontWeight: 800, padding: "6px 13px", borderRadius: 999, border: `1px solid ${costRevise ? T.amber : T.border}`, background: costRevise ? T.amber : T.card, color: costRevise ? "#0a0a0a" : T.text, cursor: "pointer", fontFamily: font }}>
                      {costRevise ? "Done revising costs" : "Revise costs"}
                    </button>
                  )}
                  {isCommitted && (
                    <button onClick={toggleUnlock} style={{ fontSize: 11, fontWeight: 800, padding: "6px 13px", borderRadius: 999, border: `1px solid ${locked ? T.amber : T.border}`, background: locked ? T.amber : T.card, color: locked ? "#0a0a0a" : T.text, cursor: "pointer", fontFamily: font }}>{locked ? "🔒 Pricing locked · unlock to revise" : "Re-lock pricing"}</button>
                  )}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap" }}>
                  {([["Revenue", fmtMoney(rev), T.text], ["Blanks", fmtMoney(blank), T.muted], ["Decoration", fmtMoney(po), T.muted], ...(inclShip ? [["Shipping", fmtMoney(ship), T.muted]] : []), ...(inclCC ? [["CC", fmtMoney(cc), T.muted]] : []), ["Net profit", fmtMoney(profit), marginColor], ["Margin", (margin * 100).toFixed(1) + "%", marginColor], ...(actualBlanks > 0 ? [["Actual blanks", fmtMoney(actualBlanks), actualBlanks > blank ? T.red : T.green]] : [])] as any[]).map(([l, v, c]: any, i: number, arr: any[]) => (
                    <div key={l} style={{ flex: "1 1 auto", minWidth: 74, paddingRight: 12, marginRight: 12, borderRight: i < arr.length - 1 ? `1px solid ${T.border}44` : "none" }}>
                      <div style={wlbl}>{l}</div>
                      <div style={{ fontFamily: mono, fontSize: 15, fontWeight: 800, color: c, marginTop: 3 }}>{v}</div>
                    </div>
                  ))}
                </div>
              </div>
            );
  };

  return (
    <div style={{ fontFamily: font, color: T.text, maxWidth: 1120, margin: "0 auto", padding: isMobile ? "0 4px 80px" : "0 20px 80px" }}>
      {confirmEl}
      {/* top bar */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 0 6px", fontSize: 13 }}>
        {/* ‹ Back — to wherever this job was opened from (client space, The
            House, a board…); Projects when there's no in-app origin. */}
        <button type="button" onClick={() => back.go()} style={{ color: T.muted, fontWeight: 700, background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", fontSize: 13 }}>‹ {back.label}</button>
        <div style={{ display: "flex", alignItems: "center", gap: 10, position: "relative" }}>
          <button onClick={() => setGuidePersist(!guide)} title="Show or hide the guides that explain each section" style={{ fontSize: 11, fontWeight: 800, color: guide ? "#0a0a0a" : T.muted, background: guide ? T.accent : "none", padding: "5px 11px", borderRadius: 999, border: `1px solid ${guide ? T.accent : T.border}`, cursor: "pointer", fontFamily: font }}>? Guide</button>
          <button onClick={() => setDetailsOpen(true)} style={{ fontSize: 11, fontWeight: 700, color: T.muted, background: "none", padding: "5px 11px", borderRadius: 999, border: `1px solid ${T.border}`, cursor: "pointer", fontFamily: font }}>Job details</button>
          <button onClick={() => setMenuOpen(v => !v)} aria-label="More" style={{ width: 30, height: 30, borderRadius: 999, border: `1px solid ${T.border}`, background: "none", color: T.muted, fontSize: 16, cursor: "pointer", lineHeight: 1 }}>⋯</button>
          {menuOpen && (
            <>
              <div onClick={() => setMenuOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
              <div style={{ position: "absolute", top: 36, right: 0, zIndex: 41, background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, minWidth: 190, padding: 5, boxShadow: "0 12px 40px rgba(0,0,0,0.4)" }}>
                {(() => {
                  const item = (label: string, onClick: () => void, danger = false) => (
                    <button key={label} onClick={onClick} style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px", background: "none", border: "none", cursor: "pointer", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: danger ? T.red : T.text, borderRadius: 7 }}>{label}</button>
                  );
                  const rows = [];
                  if (job.phase === "on_hold") rows.push(item("Resume", async () => { await setPhase("intake"); recalcPhase(); }));
                  else if (job.phase !== "cancelled") rows.push(item("Place on hold", () => setPhase("on_hold")));
                  if (job.phase === "cancelled") rows.push(item("Reactivate", () => setPhase("intake")));
                  rows.push(item("Duplicate project", duplicateJob));
                  if (job.qb_invoice_number && job.phase !== "cancelled") rows.push(item("Cancel & void invoice", cancelVoid, true));
                  rows.push(item("Delete project", deleteJob, true));
                  return rows;
                })()}
              </div>
            </>
          )}
        </div>
      </div>

      {/* title */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, padding: "2px 0 16px", flexWrap: "wrap" }}>
        <h1 style={{ fontSize: "clamp(26px,4vw,40px)", fontWeight: 900, letterSpacing: "-0.02em", lineHeight: 1.02, margin: 0 }}>{client || job?.title}</h1>
        <div style={{ textAlign: "right", flexShrink: 0 }}>
          <div style={{ fontFamily: mono, fontSize: 24, fontWeight: 800, color: T.muted }}>{invNum || job?.job_number}</div>
          {invNum && <div style={{ fontFamily: mono, fontSize: 11, color: T.faint }}>{job?.job_number}</div>}
        </div>
      </div>

      {/* HERO + next action */}
      <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 18, padding: isMobile ? "18px 16px" : "22px 24px", display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1.3fr 1fr", gap: isMobile ? 14 : 24 }}>
        <div>
          <div style={{ color: "#6bb0e8", fontSize: 11, fontWeight: 800, letterSpacing: "0.16em", textTransform: "uppercase" }}>{hero.eyebrow}</div>
          <h2 style={{ fontSize: "clamp(28px,5vw,48px)", fontWeight: 900, letterSpacing: "-0.02em", margin: "6px 0 8px", lineHeight: 0.98 }}>{hero.title}</h2>
          <p style={{ color: T.muted, fontSize: 14, maxWidth: "44ch", margin: 0 }}>{hero.sub}</p>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, alignSelf: "center" }}>
          {flags.grew && (
            <a href="#client" onClick={() => setOpen(o => ({ ...o, client: true }))} style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 15px", borderRadius: 12, border: `1px solid ${T.amber}80`, background: T.amberDim, textDecoration: "none" }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: T.amber, flexShrink: 0 }} />
              <span style={{ flex: 1 }}><span style={{ display: "block", fontSize: 13.5, fontWeight: 800, color: T.text }}>Order grew {fmtMoney(toInvoice)} since invoicing</span><span style={{ fontSize: 12, color: T.muted }}>Re-invoice the addition · Inv {invNum} was {fmtMoney(invoiced)}</span></span>
              <span style={{ color: T.faint, fontSize: 16 }}>›</span>
            </a>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 15px", borderRadius: 12, border: `1px solid ${T.border}`, background: T.surface }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#6bb0e8", flexShrink: 0 }} />
            <span style={{ flex: 1 }}><span style={{ display: "block", fontSize: 13.5, fontWeight: 800, color: T.text }}>{inProd + shipped} of {items.length} items moving</span><span style={{ fontSize: 12, color: T.muted }}>{inProd} in production · {blanksOrdered}/{blankItems.length} blanks ordered</span></span>
          </div>
        </div>
      </div>

      {/* money + logistics strip */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: isMobile ? 16 : 28, alignItems: "flex-end", padding: "18px 4px 4px", marginTop: 14, borderTop: `1px solid ${T.border}55` }}>
        {[
          ["Order total", fmtMoney(orderTotal), `${units.toLocaleString()} units`, T.text],
          ["Invoiced", invNum ? fmtMoney(invoiced) : "—", invNum ? "Inv " + invNum : "not sent", T.text],
          ["Paid", fmtMoney(paid), job?.payment_terms ? String(job.payment_terms).replace(/_/g, " ") : "", T.green],
          ...(flags.grew ? [["To invoice", "+" + fmtMoney(toInvoice), "order grew", T.amber]] : []),
        ].map(([l, v, s, c]: any) => (
          <div key={l}><div style={lbl}>{l}</div><div style={{ fontFamily: mono, fontSize: 22, fontWeight: 800, marginTop: 3, color: c }}>{v}</div><div style={{ fontSize: 11, color: T.faint, marginTop: 2, fontFamily: mono }}>{s}</div></div>
        ))}
        <div style={{ minWidth: 200, flex: 1, cursor: "pointer" }} onClick={() => { setOpen(o => ({ ...o, logistics: true })); const el = document.getElementById("logistics"); if (el) el.scrollIntoView({ behavior: "smooth", block: "center" }); }} title="Edit route in Logistics">
          <div style={lbl}>Ship-to · {ROUTE_LABEL[route] || route || "route not set"} <span style={{ color: T.faint, fontWeight: 500 }}>· edit ›</span></div>
          <div style={{ fontSize: 13, color: address ? T.text : T.faint, marginTop: 4, lineHeight: 1.35 }}>
            {address ? addrLines(address).map((l, i) => <div key={i}>{l}</div>) : "No address set"}
          </div>
          <div style={{ fontSize: 11, color: T.faint, marginTop: 4 }}>{ROUTE_SUB[route] || ""}</div>
        </div>
        <div><div style={lbl}>Created</div><div style={{ fontFamily: mono, fontSize: 15, fontWeight: 700, marginTop: 3, color: T.muted }}>{created}</div></div>
        <div><div style={lbl}>In-hands</div><div style={{ fontFamily: mono, fontSize: 15, fontWeight: 700, marginTop: 3, color: inHands === "—" ? T.faint : T.text }}>{inHands}</div></div>
      </div>

      {/* spine */}
      <div style={{ display: "flex", gap: 0, margin: "20px 0 8px", overflowX: "auto" }}>
        {spine.map((s, i) => (
          <div key={i} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, flex: 1, minWidth: 74 }}>
            <div style={{ height: 5, width: "100%", borderRadius: 3, background: segBg(s.state), border: s.state === "now" ? "1px solid #6bb0e866" : "none", backgroundImage: s.state === "now" ? "repeating-linear-gradient(45deg,#6bb0e8,#6bb0e8 5px,transparent 5px,transparent 10px)" : "none" }} />
            <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", whiteSpace: "nowrap", color: s.state === "now" ? "#6bb0e8" : s.state === "todo" ? T.faint : T.muted }}>{s.cap}</div>
          </div>
        ))}
      </div>

      {/* jump nav — solid bg (T.bg) so stuck-state fully blacks out the
          content scrolling underneath; buttons on card bg + white text so
          they read as controls, not ghost outlines. */}
      <div style={{ position: "sticky", top: 0, zIndex: 20, background: T.bg, boxShadow: `0 -28px 0 0 ${T.bg}`, display: "flex", gap: 8, padding: "12px 0", margin: "8px 0 6px", borderBottom: `1px solid ${T.border}`, overflowX: "auto" }}>
        {[["products", "Products & Costing"], ["logistics", "Logistics"], ["client", "Approvals & Billing"], ["production", "Purchasing & Production"]].map(([id, label]) => (
          <a key={id} href={"#" + id} onClick={() => setOpen(o => ({ ...o, [id]: true }))}
            onMouseEnter={e => { e.currentTarget.style.borderColor = T.accent; e.currentTarget.style.background = T.surface; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = T.border; e.currentTarget.style.background = T.card; }}
            style={{ fontSize: 12.5, fontWeight: 800, color: T.text, textDecoration: "none", padding: "9px 16px", borderRadius: 999, border: `1px solid ${T.border}`, background: T.card, whiteSpace: "nowrap", transition: "border-color 0.15s, background 0.15s" }}>{label}</a>
        ))}
      </div>

      {/* page guide — how this page works (first landing) */}
      {guide && (
        <div style={{ border: `1px solid ${T.border}`, background: T.card, borderRadius: 12, padding: "13px 16px", margin: "10px 0 4px" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
            <div style={{ fontSize: 12.5, color: T.muted, lineHeight: 1.6, flex: 1 }}>
              <b style={{ color: T.text }}>How this page works:</b> the sections below follow the job in order — build the products, get the client approved and paid, buy blanks and send POs, then ship. Inside each section, the <b style={{ color: T.text }}>filled white button is always your next step</b>. Tap any product card to open its worksheet (sizes, pricing, art in one place). Amber anywhere means something needs a human.
            </div>
            <button onClick={() => setGuidePersist(false)} style={{ flexShrink: 0, fontSize: 11, fontWeight: 800, color: "#0a0a0a", background: T.accent, border: "none", borderRadius: 999, padding: "6px 14px", cursor: "pointer", fontFamily: font }}>Got it — hide guides</button>
          </div>
        </div>
      )}

      {/* PRODUCTS gallery */}
      {block("products", "done", "Products & Costing", `${items.length} items · ${units.toLocaleString()} units · ${fmtMoney(orderTotal)}`, (
        <>
          {tip(<><b style={{ color: T.text }}>Everything about the products lives here.</b> Margin, shipping and CC toggles sit in the footer of every item worksheet and reprice every item instantly — the price each item sells at is what lands on the quote and invoice. Tap a card for its worksheet: <b style={{ color: T.text }}>Build</b> (name, blank, sizes and quantities), <b style={{ color: T.text }}>Cost</b> (decoration, share groups, sell price), <b style={{ color: T.text }}>Art</b> (files and the proof editor). Add products from the catalogs with + Add product, drop PSDs or mockups anywhere on the grid to create items, and drag cards to reorder. Once a quote is sent, pricing locks — Unlock to revise.</>)}
          {renderPricing("summary")}
          <div style={{ fontSize: 11.5, color: T.faint, padding: "8px 0 12px" }}>Tap a product for its worksheet — sizes, blank cost, decoration, vendor &amp; margin. Drag cards to reorder · drop PSDs/mockups anywhere here to create items.</div>
          {/* auto-FILL (not -fit): empty tracks stay, so one product renders as
              one quarter-width card instead of a full-page banner (Jon, Jul 29) */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(max(210px, calc((100% - 36px) / 4)), 1fr))", gap: 12 }}
            onDragOver={e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
            onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); processFileDrop(e.dataTransfer.files); } }}>
            {items.map((item: any, i: number) => {
              const thumb = thumbOf(item.id);
              const q = qtyOf(item);
              const line = (Number(item.sell_per_unit) || 0) * q;
              return (
                <div key={item.id} onClick={() => { setWsIndex(i); setWsTask("build"); }}
                  draggable={!locked}
                  onDragStart={e => { setDragId(item.id); e.dataTransfer.effectAllowed = "move"; }}
                  onDragEnd={() => setDragId(null)}
                  onDragOver={e => { if (dragId) { e.preventDefault(); e.stopPropagation(); } }}
                  onDrop={e => { if (dragId) { e.preventDefault(); e.stopPropagation(); dropOnCard(item.id); } }}
                  style={{ background: T.surface, border: `1px solid ${dragId === item.id ? T.accent : T.border}`, borderRadius: 14, overflow: "hidden", cursor: "pointer", opacity: dragId === item.id ? 0.55 : 1 }}>
                  <div style={{ aspectRatio: "1/1", background: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 44, position: "relative" }}>
                    {/* letter designator — canonical: position in the full sort_order list */}
                    <span style={{ position: "absolute", top: 6, left: 6, width: 20, height: 20, borderRadius: "50%", background: "rgba(255,255,255,0.92)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 9, fontWeight: 800, color: "#0a0a0a", fontFamily: mono, boxShadow: "0 1px 2px rgba(0,0,0,0.12)", border: "1px solid rgba(0,0,0,0.12)" }}>{String.fromCharCode(65 + i)}</span>
                    {thumb ? <img src={thumbSrc(thumb)} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : "👕"}
                  </div>
                  <div style={{ padding: "11px 13px 13px" }}>
                    <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: "-0.01em", lineHeight: 1.25 }}>{item.name}</div>
                    <div style={{ fontFamily: mono, fontSize: 10.5, color: T.faint, marginTop: 4 }}>{item.blank_vendor || ""} {item.blank_sku || ""}</div>
                    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginTop: 9, gap: 8 }}>
                      <span style={{ fontFamily: mono, fontSize: 12, color: T.muted }}>{q.toLocaleString()}u · ${(Number(item.sell_per_unit) || 0).toFixed(2)}</span>
                      <span style={{ fontFamily: mono, fontSize: 14, fontWeight: 800 }}>{fmtMoney(line)}</span>
                    </div>
                    <div style={{ display: "flex", gap: 9, marginTop: 9, paddingTop: 9, borderTop: `1px solid ${T.border}55`, fontSize: 9.5, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase" }}>
                      <span style={{ color: item.artwork_status === "approved" ? T.green : T.faint }}>Art {item.artwork_status === "approved" ? "✓" : !needsProof(item) ? "n/a" : "…"}</span>
                      <span style={{ color: item.pipeline_stage === "in_production" ? "#6bb0e8" : item.pipeline_stage === "shipped" ? T.green : T.faint }}>{item.pipeline_stage === "in_production" ? "Printing" : item.pipeline_stage === "shipped" ? "Shipped" : "—"}</span>
                    </div>
                  </div>
                </div>
              );
            })}
            {!locked && (
              <button onClick={() => { setActErr(""); setAddOpen(true); }}
                style={{ border: `1px dashed ${T.border}`, borderRadius: 14, background: "transparent", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6, color: T.faint, fontSize: 12, fontWeight: 700, minHeight: 120, cursor: "pointer", fontFamily: font }}>
                <span style={{ fontSize: 26, fontWeight: 300, lineHeight: 1 }}>+</span>Add product
              </button>
            )}
          </div>
        </>
      ))}

      {/* LOGISTICS */}
      {block("logistics", beyond(phase, ["receiving", "fulfillment", "complete"]) ? "now" : "todo", "Logistics",
        `${ROUTE_LABEL[route] || "route not set"} — ${phase === "receiving" ? "receiving" : phase === "fulfillment" ? "fulfillment" : "waiting on production"}`, (
        <div>
          {tip(<><b style={{ color: T.text }}>Where the goods go after the decorator.</b> The route decides the ship-to on every PO: drop ship goes straight to the client, ship-through and stage come to the HPD warehouse first (some vendors always ship to us regardless — set on the decorator). Receiving, staging, and outbound shipping happen on the warehouse boards; this section shows the truth of where things stand plus the packing slips.</>)}
          {/* One row, three cards: route → where the vendor ships → what happens next.
              The third card is ROUTE-SPECIFIC: stage goods never go to the client's
              address — they're staged at HPD and fulfilled to end customers via the
              webstore — so that card explains the flow instead of showing an address. */}
          {(() => {
            const card = (label: string, body: React.ReactNode, accent?: string) => (
              <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, padding: "10px 12px", minWidth: 0, boxShadow: accent ? `inset 3px 0 0 ${accent}` : "none" }}>
                <div style={{ ...wlbl, marginBottom: 6 }}>{label}</div>
                <div style={{ fontSize: 13, lineHeight: 1.4 }}>{body}</div>
              </div>
            );
            const addr = (a: string | null) => a ? addrLines(a).map((l, i) => <div key={i} style={{ fontWeight: 700 }}>{l}</div>) : <span style={{ color: T.amber }}>No address on file</span>;
            const third = route === "drop_ship"
              ? null
              : route === "stage"
                ? card("Then", <>
                    <div style={{ fontWeight: 700 }}>Staged at HPD · fulfilled from the webstore</div>
                    <div style={{ color: T.muted, fontSize: 12, marginTop: 3 }}>Received, counted, keyed into Shopify; ShipStation ships each order to the end customer. Nothing goes to the client's address.</div>
                  </>)
                : route === "ship_through"
                  ? card("Then forwarded to (client)", addr(clientAddr))
                  : null;
            return (
              <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : (third ? "minmax(200px, 0.9fr) 1fr 1fr" : "minmax(200px, 0.9fr) 1fr"), gap: 10, marginTop: 4 }}>
                {card("Shipping route", <>
                  <select value={route || ""} onChange={e => saveRoute(e.target.value)} style={{ ...field, padding: "7px 9px", fontSize: 12.5 }}>
                    <option value="">— set route —</option>
                    {/* tenant allow-list (DMD = ship_through only) — same as classic */}
                    {clientShippingRoutes().includes("drop_ship") && <option value="drop_ship">Drop ship · vendor → client</option>}
                    {clientShippingRoutes().includes("ship_through") && <option value="ship_through">Ship-through · vendor → HPD → client</option>}
                    {clientShippingRoutes().includes("stage") && <option value="stage">Stage · vendor → HPD → webstore</option>}
                    {route && !clientShippingRoutes().includes(route) && <option value={route}>{route}</option>}
                  </select>
                  <div style={{ fontSize: 11, color: T.muted, marginTop: 6 }}>
                    {route === "drop_ship" ? "Vendor ships direct to the client. Vendors with a default route to HPD still land with us (set per decorator)."
                      : route === "stage" ? "Goods land at HPD and stay — this is a webstore drop, not a client delivery."
                      : route === "ship_through" ? "Goods land at HPD first, then forward to the client."
                      : "Sets the ship-to on every PO and the post-decorator flow."}
                  </div>
                </>, route ? undefined : T.amber)}
                {card(route === "drop_ship" ? "Vendor ships to (client)" : "Vendor ships to (HPD)", addr(address))}
                {third}
              </div>
            );
          })()}
          {/* Per-item routing. Lived inside each vendor's PO details under
              Purchasing, where nobody looked for it. An item with no route of
              its own follows the job route above. */}
          {(() => {
            const live = items.filter((x: any) => !x.archived_at);
            const own = live.filter((x: any) => x.shipping_route && x.shipping_route !== route).length;
            // One item normally just follows the job route, but an override it
            // already carries must stay visible and fixable.
            if (live.length < 2 && !own) return null;
            const dest = (r: string) => r === "drop_ship" ? "vendor → client" : r === "ship_through" ? "vendor → HPD → client" : r === "stage" ? "vendor → HPD → webstore" : "route not set";
            return (
              <div style={{ marginTop: 14 }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 8 }}>
                  <span style={wlbl}>Routing by item</span>
                  <span style={{ fontSize: 11.5, color: own ? T.amber : T.muted }}>{own ? `${own} of ${live.length} items routed differently from the job` : `All ${live.length} items follow the job route`}</span>
                </div>
                <div style={{ border: `1px solid ${T.border}`, borderRadius: 10, overflow: "hidden" }}>
                  {live.map((it: any, i: number) => {
                    const eff = it.shipping_route || route;
                    const vendor = cpFor(it)?.printVendor || it.decorator || "";
                    return (
                      <div key={it.id} style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 1.4fr) minmax(0, 0.6fr) 190px minmax(0, 1fr)", gap: isMobile ? 6 : 12, alignItems: "center", padding: "8px 12px", borderTop: i ? `1px solid ${T.border}` : "none", background: it.shipping_route && it.shipping_route !== route ? `${T.amber}0d` : T.surface }}>
                        <span style={{ fontSize: 13, fontWeight: 700, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          <span style={{ fontFamily: mono, fontSize: 10.5, fontWeight: 800, color: T.muted, marginRight: 7 }}>{letterOf(it.id)}</span>{it.name}
                        </span>
                        <span style={{ fontSize: 11.5, color: T.muted, fontFamily: mono }}>{vendor || "no vendor"}</span>
                        <select value={it.shipping_route || ""} onChange={e => saveItemRoute(it, e.target.value)} title="Blank follows the job route" style={{ ...field, padding: "6px 8px", fontSize: 12 }}>
                          <option value="">Job route{route ? ` (${(ROUTE_LABEL[route] || route).toLowerCase()})` : ""}</option>
                          {clientShippingRoutes().map(r => <option key={r} value={r}>{ROUTE_LABEL[r] || r}</option>)}
                          {it.shipping_route && !clientShippingRoutes().includes(it.shipping_route) && <option value={it.shipping_route}>{it.shipping_route}</option>}
                        </select>
                        <span style={{ fontSize: 11.5, color: eff ? T.muted : T.amber }}>{dest(eff)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
          {/* Destinations: the project's ship-to (client address book) + per-item
              per-size split across addresses. Mig 180. */}
          <DestinationsPanel jobId={job.id} clientId={job.client_id || null} route={route} shipToLocationId={job.ship_to_location_id || null}
            shipAttn={job.ship_attn || null} clientPoNumber={tm.client_po_number || null}
            items={items.map((x: any) => ({ id: x.id, name: x.name, qtys: x.qtys || {} }))} isMobile={isMobile}
            onShipToChange={(st) => { setShipTo(st); setJob((j: any) => ({ ...j, ship_to_location_id: st.locationId, ship_attn: st.attn })); }}
            onError={failed} />
          {/* packing slips — frozen per outbound shipment, or the live job-level slip */}
          {(() => {
            const hasShipping = items.some((x: any) => x.ship_tracking || x.received_at_hpd || x.pipeline_stage === "shipped");
            if (!forwardSlips.length && !hasShipping) return null;
            return (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", padding: "12px 0 2px" }}>
                <span style={wlbl}>Packing slips</span>
                {forwardSlips.length > 0
                  ? forwardSlips.map((s, i) => (
                    <a key={s.id} href={`/api/pdf/packing-slip/${job.id}?shipment=${s.id}`} target="_blank" rel="noreferrer" style={previewBtn}>
                      Slip · {s.tracking || i + 1}
                    </a>))
                  : <a href={`/api/pdf/packing-slip/${job.id}`} target="_blank" rel="noreferrer" style={previewBtn}>Packing slip</a>}
              </div>
            );
          })()}
        </div>
      ), true)}

      {/* CLIENT */}
      {block("client", tm.change_request || flags.grew ? "warn" : flags.approved ? "done" : "todo", "Approvals & Billing",
        `${flags.approved ? "Approved" : flags.quoted ? "Quote sent" : "Not sent"} · ${invNum ? "Inv " + invNum : "no invoice"} · ${fmtMoney(paid)} paid${(invoiced || orderTotal) - paid > 0.01 ? ` · ${fmtMoney((invoiced || orderTotal) - paid)} due` : ""}${flags.grew ? " · ⚠ re-invoice" : ""}${tm.change_request ? " · ⚠ changes requested" : ""}`, (
        <div>
          {tip(<><b style={{ color: T.text }}>The client transaction, start to finish.</b> Send quote &amp; proofs = one email with one portal link where the client reviews and approves everything together. Once approved, Send invoice creates the QuickBooks invoice and emails it with a pay link; if the order changes later the button turns amber (<b style={{ color: T.text }}>Send revised invoice</b>) and updates the same QB invoice in place. Record payment logs money received (prefilled with the balance). The green <b style={{ color: T.text }}>✓ QB IN SYNC</b> badge means our numbers match QuickBooks to the cent; after shipping, Reconcile bills the actual quantities. Previews and the client hub live under ⋯.</>)}
          {/* client change request (portal) — the note + tagged items, until
              dismissed here or cleared by the next approval */}
          {tm.change_request && (() => {
            const cr = tm.change_request;
            return (
              <div style={{ border: `1px solid ${T.amber}66`, background: `${T.amber}12`, borderRadius: 10, padding: "11px 14px", marginBottom: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: T.amber }}>Client requested changes</span>
                  <span style={{ fontSize: 11, color: T.faint, fontFamily: mono }}>{fmtDT(cr.at)}</span>
                  <div style={{ flex: 1 }} />
                  <button onClick={() => saveTypeMeta({ change_request: null })} title="Clear once handled — re-sending proofs and the next approval also clear it"
                    style={{ fontSize: 11, fontWeight: 700, color: T.muted, background: "none", border: `1px solid ${T.border}`, borderRadius: 999, padding: "4px 12px", cursor: "pointer", fontFamily: font }}>Dismiss</button>
                </div>
                {cr.note && <div style={{ fontSize: 13, color: T.text, marginTop: 7, lineHeight: 1.45 }}>&ldquo;{cr.note}&rdquo;</div>}
                {(cr.itemIds || []).length > 0 && (
                  <div style={{ fontSize: 11.5, color: T.muted, marginTop: 6 }}>
                    On: {(cr.itemIds || []).map((id: string) => { const it = items.find((x: any) => x.id === id); return it ? `${letterOf(id)} · ${it.name}` : null; }).filter(Boolean).join("  ·  ") || (cr.itemNames || []).join(" · ")}
                    <span style={{ color: T.faint }}> — art gates reopened; rework in the worksheet, then send revised proofs.</span>
                  </div>
                )}
              </div>
            );
          })()}
          {/* revised-proof nudge — revised proofs re-uploaded but not re-sent */}
          {(() => {
            const revisedItems = items.filter((it: any) => (filesByItem[it.id] || []).some((f: any) => f.stage === "proof" && f.revision_pending_send));
            if (!revisedItems.length) return null;
            return (
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", border: `1px solid ${T.amber}55`, background: `${T.amber}12`, borderRadius: 10, padding: "10px 13px", marginBottom: 12 }}>
                <span style={{ fontSize: 12.5, color: T.text, flex: 1, minWidth: 180 }}>
                  <span style={{ fontWeight: 800, color: T.amber }}>{revisedItems.length} revised proof{revisedItems.length === 1 ? "" : "s"}</span> not yet sent — {revisedItems.map((it: any) => it.name).join(", ")}
                </span>
                <button onClick={() => { const sel: Record<string, boolean> = {}; flatContacts.forEach((c: any) => { sel[c.email] = true; }); setRevisedSel(sel); setRevisedNote(""); setRevisedOpen(true); }}
                  style={{ ...actBtn, background: T.amber, color: "#fff" }}>Send revised proofs</button>
              </div>
            );
          })()}
          {/* client transaction actions — the FILLED button is always the next
              step: send quote → send invoice → record payment. */}
          {(() => {
            // Out of sync with QB (order changed since invoicing) → the next
            // action is a REVISED invoice send, and it says so.
            const needsRevise = !!invNum && Math.abs(toInvoice) > 0.01;
            const primary = !flags.approved ? "quote" : (!invNum || needsRevise) ? "invoice" : paid < (invoiced || billedTotal) - 0.01 ? "payment" : null;
            // What the package holds right now: the client approves all of it or
            // none of it, so this is the only place proofs go out (Jon's rule).
            const pk = items.filter((x: any) => needsProof(x) && !carriedApproved(x) && x.proof_spec);
            // Three states, no overlap: signed off, with the client, or still
            // waiting to go out. An approved proof is not "unsent".
            const pkApproved = pk.filter((x: any) => proofByItem[x.id]?.state === "approved" || x.artwork_status === "approved").length;
            const pkWithClient = pk.filter((x: any) => proofByItem[x.id]?.sent_at && proofByItem[x.id]?.state !== "approved" && x.artwork_status !== "approved").length;
            const pkWaiting = pk.length - pkApproved - pkWithClient;
            return (
              <>
              {pk.length > 0 && (
                <div style={{ fontSize: 12.5, color: T.muted, marginBottom: 8 }}>
                  <b style={{ color: T.text }}>{pk.length} proof{pk.length === 1 ? "" : "s"} in this package</b>
                  {pkApproved ? ` · ${pkApproved} approved` : ""}
                  {pkWithClient > 0 ? ` · ${pkWithClient} with the client` : ""}
                  {pkWaiting > 0 ? <span style={{ color: T.amber }}> · {pkWaiting} not sent yet</span> : ""}
                </div>
              )}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                <button onClick={() => openSend("quote")} style={primary === "quote" || pkWaiting > 0 ? actBtn : ghostBtn}>{job.quote_approved ? "Send proofs" : "Send quote & proofs"}</button>
                {job.quote_approved
                  ? <button onClick={doRevoke} disabled={actBusy} style={ghostBtn}>Approved ✓ · revoke</button>
                  : <button onClick={doApprove} disabled={actBusy} style={ghostBtn}>Mark approved</button>}
                <button onClick={() => openSend("invoice")} style={primary === "invoice" ? (needsRevise ? { ...actBtn, background: T.amber, color: "#fff" } : actBtn) : ghostBtn}>{needsRevise ? "Send revised invoice" : "Send invoice"}</button>
                <button onClick={() => { setActErr(""); const bal = Math.max(0, (invoiced || orderTotal) - paid); setPayForm(f => ({ ...f, amount: f.amount || (bal > 0 ? bal.toFixed(2) : "") })); setClientAction("payment"); }} style={primary === "payment" ? actBtn : ghostBtn}>+ Record payment</button>
                {/* previews + hub — tucked into ⋯ */}
                <div style={{ position: "relative" }}>
                  <button onClick={() => setClientMenu(m => !m)} title="Previews & hub" style={{ ...ghostBtn, padding: "9px 13px", fontWeight: 900 }}>⋯</button>
                  {clientMenu && (
                    <>
                      <div onClick={() => setClientMenu(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                      <div style={{ position: "absolute", top: 40, right: 0, zIndex: 41, background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, minWidth: 175, padding: 5, boxShadow: "0 12px 40px rgba(0,0,0,0.4)" }}>
                        {[
                          ["Preview quote", `/api/pdf/quote/${job.id}`],
                          ...(invNum ? [["Preview invoice", `/api/pdf/invoice/${job.id}`]] : []),
                          ...(job?.portal_token ? [["Client hub ›", `/portal/${job.portal_token}`]] : []),
                        ].map(([label, href]) => (
                          <a key={label} href={href} target="_blank" rel="noreferrer" onClick={() => setClientMenu(false)}
                            style={{ display: "block", padding: "9px 12px", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: T.text, borderRadius: 7, textDecoration: "none" }}>{label}</a>
                        ))}
                        {invNum && (
                          <button onClick={doResyncQb} disabled={actBusy} title={needsRevise ? `Order changed by $${Math.abs(toInvoice).toFixed(2)} — update QB #${invNum} without emailing the client` : `Push current pricing to QB #${invNum} without emailing the client`}
                            style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: needsRevise ? T.amber : T.muted, borderRadius: 7, background: "none", border: "none", cursor: actBusy ? "default" : "pointer" }}>
                            {actBusy ? "Syncing QB…" : needsRevise ? `Re-sync QB #${invNum} · don’t send` : "Re-sync QuickBooks"}
                          </button>
                        )}
                        {!invNum && (
                          <button onClick={doQuietQb} disabled={actBusy}
                            style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: T.muted, borderRadius: 7, background: "none", border: "none", cursor: actBusy ? "default" : "pointer" }}>
                            {actBusy ? "Creating in QB…" : "Create QB invoice · don’t send"}
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
                {actErr && <div style={{ width: "100%", color: T.red, fontSize: 12 }}>{actErr}</div>}
              </div>
              </>
            );
          })()}
          {/* ── 2×2 grid of trays: Order+Billing · Additional charges / Payments · Contacts.
              Actions sit INLINE beside their label — nothing floats to the far edge (Jon 2026-08-25). ── */}
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12, marginTop: 4 }}>
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, padding: "10px 12px", minWidth: 0 }}>
          {/* ── ORDER + BILLING — two compact columns; label sits NEXT to its
              value (full-width justified rows were unscannable). ── */}
          {(() => {
            const row = (l: string, v: React.ReactNode) => (
              <div key={l} style={{ display: "flex", gap: 10, padding: "5px 0", fontSize: 13, alignItems: "baseline" }}>
                <span style={{ color: T.faint, width: 86, flexShrink: 0 }}>{l}</span>
                <span style={{ fontWeight: 700, display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>{v}</span>
              </div>
            );
            const balDue = (invoiced || orderTotal) - paid;
            return (
              <div style={{ display: "flex", gap: 28, flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                  <div style={{ ...lbl, marginBottom: 4 }}>Order</div>
                  {/* "Sent" only when the email actually went (type_meta stamps) — approved
                      internally / synced-not-sent must never read as sent (Jon 2026-08-25). */}
                  {row("Quote", flags.approved ? (flags.quoted ? "Sent · Approved" : "Approved internally · not sent") : flags.quoted ? "Sent" : "Not sent")}
                  {row("Proofs", `${artApproved}/${proofC.total} approved${proofC.noProof ? ` · ${proofC.noProof} no proof` : ""}`)}
                </div>
                <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                  <div style={{ ...lbl, marginBottom: 4 }}>Billing</div>
                  {row("Invoice", invNum ? (
                    <>
                      <span>{invNum} · {tm.invoice_sent_at ? "sent" : <span style={{ color: T.amber }}>not sent</span>}</span>
                      {!orderKnown
                        ? <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", color: T.muted }}>checking…</span>
                        : Math.abs(toInvoice) <= 0.01
                        ? <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", color: T.green }}>✓ QB in sync</span>
                        : <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", color: T.amber }} title={`OpsHub ${varianceFinal ? "billed" : "order"} ${fmtMoney(billedTotal)} vs QB ${fmtMoney(invoicedSub)} (pre-tax). Send invoice re-pushes.`}>⚠ off {fmtMoney(Math.abs(toInvoice))} vs QB</span>}
                    </>
                  ) : "none")}
                  {job.qb_invoice_id && row("Pay link", (
                    <>
                      {tm.qb_payment_link
                        ? <a href={tm.qb_payment_link} target="_blank" rel="noreferrer" style={{ fontWeight: 700, color: T.green, textDecoration: "none" }}>Open ↗</a>
                        : <span style={{ color: linkErr ? T.red : T.faint }}>{linkErr || "none"}</span>}
                      <button onClick={doRefreshLink} disabled={refreshingLink} style={{ background: "none", border: "none", color: T.accent, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: font, padding: 0 }}>
                        {refreshingLink ? "Refreshing…" : tm.qb_payment_link ? "Refresh" : "Create"}
                      </button>
                    </>
                  ))}
                  {flags.grew && row("Outstanding", <span style={{ color: T.amber }}>{fmtMoney(toInvoice)} added since invoicing — re-invoice</span>)}
                  {invNum && row("Balance", balDue > 0.01
                    ? <span style={{ fontWeight: 800, color: T.amber, fontFamily: mono }}>{fmtMoney(balDue)} due</span>
                    : <span style={{ color: T.green }}>Paid in full</span>)}
                  {/* reconcile at ship — bill ACTUAL qtys; also the heal path
                      for direct-in-QB edits (Re-review). Classic InvoiceSurface flow. */}
                  {invNum && (() => {
                    const s: any = deriveInvoice(job, items, payments);
                    if (s.variancePushedAt) return row("Reconcile", (
                      <>
                        <span style={{ color: T.green }}>✓ finalized {fmtDT(s.variancePushedAt)}</span>
                        <button onClick={() => setShowVariance(true)} style={{ background: "none", border: `1px solid ${T.border}`, color: T.muted, fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 999, cursor: "pointer", fontFamily: font }}>Re-review</button>
                        {/* 1e fix (c): un-finalize — clears the variance stamp so
                            staleness checks + the reconcile step come back live.
                            Two-tap arm instead of browser confirm (DESIGN.md). */}
                        <button onClick={async () => {
                          if (!reopenArm) { setReopenArm(true); setTimeout(() => setReopenArm(false), 4000); return; }
                          setReopenArm(false);
                          const clear = (tm: Record<string, any>) => { delete tm.qb_variance_pushed_at; delete tm.qb_variance_total; delete tm.qb_variance_tax; delete tm.qb_variance_billable_qtys; delete tm.qb_variance_as_billed; return tm; };
                          const r = await patchJobTypeMeta(createClient(), job.id, tm => clear({ ...tm }));
                          if (!r.ok) { failed("Reopen failed — not saved", new Error(r.error)); return; }
                          setJob((j: any) => ({ ...j, type_meta: clear({ ...(j.type_meta || {}) }) }));
                          try { logJobActivity(job.id, "Invoice reconcile reopened — finalization cleared"); } catch {}
                          refetchTypeMeta();
                        }} style={{ background: "none", border: "none", color: reopenArm ? T.red : T.faint, fontSize: 10.5, fontWeight: 700, cursor: "pointer", fontFamily: font }}>
                          {reopenArm ? "tap again to reopen" : "Reopen"}
                        </button>
                      </>
                    ));
                    if (s.step === "reconcile") return row("Reconcile", (
                      <>
                        <span style={{ color: T.amber }}>⚠ shipped — bill actual qtys</span>
                        <button onClick={() => setShowVariance(true)} style={{ background: T.amber, border: "none", color: "#fff", fontSize: 11, fontWeight: 800, padding: "4px 12px", borderRadius: 999, cursor: "pointer", fontFamily: font }}>Review &amp; finalize</button>
                      </>
                    ));
                    return row("Reconcile", <span style={{ color: T.faint, fontWeight: 500 }}>after ship</span>);
                  })()}
                </div>
              </div>
            );
          })()}
          </div>

          {/* Additional charges — invoice extra lines (same shape as classic:
              rides the quote PDF + billable total; QB push is Phase 2). */}
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, padding: "10px 12px", minWidth: 0 }}>
            <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: extraLines.length ? 8 : 0 }}>
              <span style={lbl}>Additional charges{extrasTotal ? ` · ${fmtMoney(extrasTotal)}` : ""}</span>
              <button onClick={() => saveTypeMeta({ invoice_extra_lines: [...extraLines, { id: `xl_${Date.now()}`, description: "", amount: 0, qb_item: "Service Fee", type: "fee" }] })}
                style={{ background: "transparent", border: `1px solid ${T.border}`, color: T.text, fontSize: 11, fontWeight: 700, padding: "4px 10px", borderRadius: 6, cursor: "pointer", fontFamily: font }}>+ Add line</button>
            </div>
            {extraLines.map((l: any) => (
              <div key={l.id} style={{ display: "grid", gridTemplateColumns: "1fr 90px 100px 24px", gap: 6, alignItems: "center", marginBottom: 6 }}>
                <input defaultValue={l.description} placeholder="e.g. Rush fee" onBlur={e => saveTypeMeta({ invoice_extra_lines: extraLines.map((x: any) => x.id === l.id ? { ...x, description: e.target.value } : x) })}
                  style={{ ...field, padding: "6px 8px", fontSize: 12 }} />
                <input defaultValue={l.amount} inputMode="decimal" placeholder="0.00" onBlur={e => saveTypeMeta({ invoice_extra_lines: extraLines.map((x: any) => x.id === l.id ? { ...x, amount: parseFloat(e.target.value) || 0 } : x) })}
                  style={{ ...field, padding: "6px 8px", fontSize: 12, fontFamily: mono, textAlign: "right" }} />
                <select value={l.type || "fee"} onChange={e => saveTypeMeta({ invoice_extra_lines: extraLines.map((x: any) => x.id === l.id ? { ...x, type: e.target.value } : x) })}
                  style={{ ...field, padding: "6px 8px", fontSize: 12 }}>
                  {["fee", "passthru", "charge", "discount"].map(t => <option key={t} value={t}>{t}</option>)}
                </select>
                <button onClick={() => saveTypeMeta({ invoice_extra_lines: extraLines.filter((x: any) => x.id !== l.id) })} title="Remove"
                  style={{ background: "transparent", border: "none", color: T.faint, fontSize: 16, cursor: "pointer", lineHeight: 1 }}>×</button>
              </div>
            ))}
          </div>

          {/* payments — terms + records (click status to cycle, × to delete) */}
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, padding: "10px 12px", minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8, flexWrap: "wrap" }}>
            <span style={{ ...lbl, display: "flex", alignItems: "center", gap: 8 }}>Payments · {fmtMoney(paid)} paid of {fmtMoney(invoiced || orderTotal)}{(invoiced || orderTotal) - paid > 0.01 && <span style={{ color: T.amber }}>· {fmtMoney((invoiced || orderTotal) - paid)} due</span>}
              <button onClick={() => { setActErr(""); const bal = Math.max(0, (invoiced || orderTotal) - paid); setPayForm(f => ({ ...f, amount: f.amount || (bal > 0 ? bal.toFixed(2) : "") })); setClientAction("payment"); }}
                style={{ background: "transparent", border: `1px solid ${T.border}`, color: T.text, fontSize: 10, fontWeight: 700, padding: "3px 9px", borderRadius: 6, cursor: "pointer", fontFamily: font, letterSpacing: 0, textTransform: "none" }}>+ Record</button>
            </span>
            <select value={job.payment_terms || ""} onChange={e => saveJobCol("payment_terms", e.target.value)} style={{ ...field, width: "auto", padding: "6px 9px", fontSize: 12 }}>
              <option value="">Terms…</option>
              <option value="prepaid">Prepaid</option>
              <option value="deposit_balance">50% Deposit / Balance</option>
              <option value="net_15">Net 15</option>
              <option value="net_30">Net 30</option>
            </select>
          </div>
          {payments.length === 0 ? <div style={{ fontSize: 12.5, color: T.muted }}>No payments recorded.</div> : payments.map((p: any) => {
            const sc = p.status === "paid" ? T.green : p.status === "partial" ? T.amber : p.status === "overdue" ? T.red : p.status === "void" ? T.faint : T.muted;
            return (
              <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "5px 0", fontSize: 13 }}>
                <span style={{ fontFamily: mono, fontWeight: 700, minWidth: 86, textAlign: "right" }}>{fmtMoney(p.amount)}</span>
                <button onClick={() => cyclePay(p)} title="Click to cycle status" style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", color: sc, background: "none", border: `1px solid ${sc}55`, borderRadius: 999, padding: "3px 9px", cursor: "pointer", fontFamily: font }}>{p.status || "draft"}</button>
                <span style={{ color: T.muted }}>{String(p.type || "").replace(/_/g, " ")}{p.invoice_number ? ` · #${p.invoice_number}` : ""}{p.paid_date ? ` · ${p.paid_date}` : ""}</span>
                <div style={{ flex: 1 }} />
                <button onClick={() => delPay(p.id)} title="Delete" style={{ background: "none", border: "none", color: T.faint, fontSize: 14, cursor: "pointer" }}>×</button>
              </div>
            );
          })}

          </div>

          {/* contacts — add / remove */}
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, padding: "10px 12px", minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
            <span style={lbl}>Contacts</span>
            <span style={{ display: "flex", gap: 6 }}>
              <button onClick={syncContacts} title="Pull in any client contacts not yet on this project" style={{ ...ghostBtn, padding: "5px 11px", fontSize: 11 }}>Sync</button>
              {!contactForm && <button onClick={() => setContactForm({ name: "", email: "", phone: "", role: "cc" })} style={{ ...ghostBtn, padding: "5px 11px", fontSize: 11 }}>+ Add</button>}
            </span>
          </div>
          {localContacts.length === 0 && !contactForm ? <div style={{ fontSize: 12.5, color: T.muted }}>No contacts on this job — quotes and proofs have nowhere to go. Sync pulls in the client&rsquo;s contacts; + Add creates one.</div> : localContacts.map((c: any) => (
            <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 0", borderBottom: `1px solid ${T.border}44`, fontSize: 13 }}>
              <span style={{ flex: 1 }}>{c.contacts?.name || c.contacts?.email}<span style={{ color: T.faint }}> · {c.contacts?.email || "no email"}{c.role_on_job ? " · " + c.role_on_job : ""}</span></span>
              <button onClick={() => removeContact(c.id)} title="Remove" style={{ background: "none", border: "none", color: T.faint, fontSize: 14, cursor: "pointer" }}>×</button>
            </div>
          ))}
          {contactForm && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
              <input value={contactForm.name} onChange={e => setContactForm(f => f && { ...f, name: e.target.value })} placeholder="Name" style={{ ...field, flex: "1 1 120px", width: "auto" }} />
              <input value={contactForm.email} onChange={e => setContactForm(f => f && { ...f, email: e.target.value })} placeholder="Email" style={{ ...field, flex: "1 1 140px", width: "auto" }} />
              <select value={contactForm.role} onChange={e => setContactForm(f => f && { ...f, role: e.target.value })} style={{ ...field, width: "auto" }}>
                {["primary", "billing", "creative", "logistics", "cc"].map(r => <option key={r} value={r}>{r}</option>)}
              </select>
              <button onClick={addContact} style={actBtn}>Add</button>
              <button onClick={() => setContactForm(null)} style={ghostBtn}>Cancel</button>
            </div>
          )}
          </div>
          </div>
        </div>
      ))}

      {/* PRODUCTION */}
      {block("production", artDrift.length ? "warn" : phase === "production" ? "now" : beyond(phase, ["receiving", "fulfillment", "complete"]) ? "done" : "todo", "Purchasing & Production",
        `${blanksOrdered}/${blankItems.length} blanks · ${Object.keys(vendorGroups).filter(v => poSentVendors.includes(v)).length}/${Object.keys(vendorGroups).length} POs sent${artDrift.length ? " · ART CHANGED AFTER PO — re-send" : ""}`, (
        <div>
          {tip(<><b style={{ color: T.text }}>Buy blanks, then send POs.</b> The gate strip goes green when the quote is approved, payment is covered for the terms, and all proofs are approved — order nothing before that. Each blanks row is a read-out for the supplier order: PO reference, brand/style/color, and per-size counts to type into the supplier cart, then log the <b style={{ color: T.text }}>total paid</b> (select several rows to split one card charge across them). Below, each vendor card previews and sends the PO email — sending moves the items into production and starts vendor tracking. Item details holds the per-item PO notes and links.</>)}
          {/* GATES — cleared to order? */}
          <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "8px 12px", marginTop: 6, marginBottom: 16, borderRadius: 10, background: canOrder ? T.greenDim : T.surface, border: `1px solid ${canOrder ? T.green + "44" : T.border}` }}>
            <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: canOrder ? T.green : T.amber }}>{canOrder ? "Cleared to order" : "Not cleared yet"}</span>
            {[["Quote", flags.approved], ["Payment", paymentGate], ["Proofs", proofGate]].map(([g, ok]: any) => (
              <span key={g} style={{ fontSize: 12, color: T.muted }}>{ok ? <b style={{ color: T.green }}>✓</b> : <b style={{ color: T.amber }}>○</b>} {g}</span>
            ))}
          </div>
          {artDrift.map(d => (
            <div key={d.vendor} style={{ borderLeft: `3px solid ${T.amber}`, background: `${T.amber}14`, padding: "8px 12px", marginBottom: 14, borderRadius: "0 10px 10px 0" }}>
              <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: T.amber, marginBottom: 4 }}>Art changed after the PO went to {d.vendor}{d.version ? ` (release v${d.version})` : ""}</div>
              {d.items.map(({ item, added, removed }) => (
                <div key={item.id} style={{ fontSize: 12.5, color: T.text, lineHeight: 1.5 }}>
                  <b>{item.name}</b>
                  {added.length > 0 && <> — new: {added.map((f: any) => f.name).join(", ")}</>}
                  {removed.length > 0 && <> — replaced: {removed.map((f: any) => f.file_name).join(", ")}</>}
                </div>
              ))}
              <div style={{ fontSize: 12, color: T.muted, marginTop: 4 }}>{d.vendor} is printing from the files they were sent. Re-send the PO from the vendor card below so they get the current files.</div>
            </div>
          ))}

          {/* BLANKS — credit-card purchases. A TABLE: header rails, fixed money/state
              columns, two-line rows (ref · name · blank · color / sizes as one mono
              read-out — you key these into the supplier cart). Unlogged rows carry an
              amber edge; logged rows recede so what's left to do is what you see. */}
          {(() => {
            const cols = isMobile ? "18px minmax(0,1fr)" : "18px minmax(0,1fr) 92px 118px 150px";
            const allLogged = blanksOrdered === blankItems.length;
            return (<>
              <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
                <span style={{ ...wlbl, display: "flex", alignItems: "baseline", gap: 8 }}>
                  <span style={{ fontFamily: mono, color: allLogged ? T.green : T.amber }}>1</span>Blanks · credit-card purchases
                  <span style={{ fontFamily: mono, color: allLogged ? T.green : T.amber }}>{blanksOrdered}/{blankItems.length} logged{allLogged ? " ✓" : ""}</span>
                </span>
              </div>
              <div style={{ border: `1px solid ${T.border}`, borderRadius: 10, overflow: "hidden" }}>
                {(
                  <div style={{ display: "grid", gridTemplateColumns: cols, gap: 12, alignItems: "center", padding: "7px 12px", background: T.surface, borderBottom: `1px solid ${T.border}` }}>
                    {/* Select all / clear: the header checkbox over the row checkboxes. */}
                    <input type="checkbox" title={selectedIds.size === blankItems.length ? "Clear all" : "Select all"}
                      checked={blankItems.length > 0 && selectedIds.size === blankItems.length}
                      ref={el => { if (el) el.indeterminate = selectedIds.size > 0 && selectedIds.size < blankItems.length; }}
                      onChange={() => setSelectedIds(s => s.size === blankItems.length ? new Set() : new Set(blankItems.map((i: any) => i.id)))}
                      style={{ width: 15, height: 15, accentColor: T.accent, cursor: "pointer", margin: 0 }} />
                    <span style={wlbl}>Blank · sizes</span>
                    {!isMobile && <>
                      <span style={{ ...wlbl, textAlign: "right" }}>Est</span>
                      <span style={{ ...wlbl, textAlign: "right" }}>Paid</span>
                      <span style={{ ...wlbl, textAlign: "right" }}>State</span>
                    </>}
                  </div>
                )}
                {blankItems.map((item: any, idx: number) => {
                  // Est = buffered per-size cost (what margin is built on). A logged
                  // purchase should land under it; "% of buffer used" shows how much
                  // of the cushion (supplier shipping, price moves, discrepancies)
                  // the purchase ate, measured from list.
                  const bc = blankFor(item);
                  const calc = bc.buffered;
                  const ordered = item.blanks_order_cost != null && item.blanks_order_cost !== "";
                  const actual = ordered ? Number(item.blanks_order_cost) : null;
                  const sel = selectedIds.has(item.id);
                  // Every size on the item, zeros included (amber): a run that
                  // starts at M read as starting at S, and S got bought instead
                  // of M (Drake, Nov 2026).
                  const sizes = sortSizes(Object.keys(item.qtys || {}));
                  const stateClr = !ordered ? T.amber : (actual! > calc + 0.005 ? T.red : T.green);
                  // Two baselines, each named: the STATE is against the estimate
                  // (list + buffer); the line under it is against LIST price. "Under"
                  // next to "55% of buffer used" read as a contradiction (Dec 2026).
                  const stateTxt = !ordered ? "not logged" : Math.abs(actual! - calc) < 0.005 ? "logged ✓" : actual! > calc ? `+${fmtMoney(actual! - calc)} over est` : `−${fmtMoney(calc - actual!)} under est`;
                  const cushion = calc - bc.raw;
                  const overList = ordered ? actual! - bc.raw : 0;
                  const bufPct = ordered && cushion > 0.005 ? Math.max(0, Math.round((overList / cushion) * 100)) : null;
                  // Two short lines, not one long one: the state column is narrow
                  // and a single line ran left under the Paid box.
                  const bufTxt = bufPct == null ? null
                    : overList < -0.005 ? <>−{fmtMoney(-overList)} under list</>
                    : <>+{fmtMoney(overList)} over list<br />{bufPct}% of buffer</>;
                  const bufClr = bufPct == null ? T.faint : bufPct > 100 ? T.red : bufPct >= 75 ? T.amber : T.faint;
                  return (
                    <div key={item.id} style={{ display: "grid", gridTemplateColumns: cols, gap: isMobile ? 8 : 12, alignItems: "start", padding: "14px 12px", borderTop: idx === 0 ? "none" : `1px solid ${T.border}`, boxShadow: ordered ? "none" : `inset 3px 0 0 ${T.amber}`, opacity: ordered ? 0.78 : 1 }}>
                      <input type="checkbox" checked={sel} onChange={() => toggleSel(item.id)} style={{ width: 15, height: 15, accentColor: T.accent, cursor: "pointer", marginTop: 3 }} />
                      <div style={{ minWidth: 0 }}>
                        {/* Same shape on every row: PO ref + blank on line one (never
                            wraps, so the blank always lands in the same spot), the
                            item name under it, then the size run. */}
                        <div style={{ display: "flex", alignItems: "baseline", gap: 10, minWidth: 0, whiteSpace: "nowrap" }}>
                          {/* Purchasing reference = QB invoice number (matches how vendor
                              invoices tie back to invoiced jobs). Job number only pre-invoice. */}
                          <span style={{ fontFamily: mono, fontSize: 12.5, fontWeight: 800, color: T.text, flexShrink: 0 }}>{(job.qb_invoice_number || job.job_number)}-{letterOf(item.id)}</span>
                          <span style={{ fontSize: 14, fontWeight: 800, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                            {item.blank_vendor || <span style={{ color: T.amber }}>No blank assigned</span>}
                            {item.blank_sku && <span style={{ color: T.muted, fontWeight: 700 }}> · {item.blank_sku}</span>}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: T.muted, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{item.name}</div>
                        {sizes.length > 0 && (
                          <div style={{ fontFamily: mono, fontSize: 15, color: T.muted, marginTop: 8, display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: 16, rowGap: 4 }}>
                            {/* Wraps, never clips: a clipped run hides its top sizes. */}
                            {/* Size in HPD blue, qty in white; a zero size is all amber so it reads as "skip this one". */}
                            {sizes.map(sz => { const n = Number(item.qtys[sz]) || 0; return <span key={sz} style={{ whiteSpace: "nowrap", fontWeight: 800 }}><span style={{ color: n ? T.blue : T.amber }}>{sz} </span><span style={{ color: n ? T.text : T.amber }}>{n}</span></span>; })}
                            <span style={{ color: T.muted, fontSize: 13, whiteSpace: "nowrap" }}>= <b style={{ color: T.text, fontSize: 15 }}>{qtyOf(item).toLocaleString()}</b> total</span>
                          </div>
                        )}
                        {(() => { const ro = repOrderFor(item.id); return ro ? (
                          <div title={`Sent to ${ro.to_email}`} style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: T.blue, marginTop: 6 }}>
                            Ordered via rep · {ro.supplier} · {new Date(ro.sent_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                          </div>
                        ) : null; })()}
                      </div>
                      {isMobile ? (
                        <div style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 11, color: T.muted, fontFamily: mono }}>est {fmtMoney(calc)}</span>
                          <span style={{ display: "flex", alignItems: "center", gap: 3 }}><span style={{ fontSize: 11, color: T.muted }}>$</span>
                            <input key={item.id + ":c:" + (item.blanks_order_cost ?? "")} defaultValue={actual != null ? actual.toFixed(2) : ""} placeholder="total paid" inputMode="decimal" onBlur={e => saveBlankCost(item, e.target.value)}
                              style={{ width: 90, padding: "6px 8px", borderRadius: 7, border: `1px solid ${T.border}`, background: T.surface, color: T.text, fontSize: 12, fontFamily: mono, outline: "none" }} /></span>
                          <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: stateClr }}>{stateTxt}</span>
                          {bufTxt && <span style={{ fontSize: 10.5, color: bufClr, fontFamily: mono }}>{bufTxt}</span>}
                        </div>
                      ) : (<>
                        <span style={{ fontSize: 12, color: T.muted, fontFamily: mono, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{fmtMoney(calc)}</span>
                        <span style={{ display: "flex", alignItems: "center", gap: 3, justifyContent: "flex-end" }}><span style={{ fontSize: 11, color: T.muted }}>$</span>
                          <input key={item.id + ":c:" + (item.blanks_order_cost ?? "")} defaultValue={actual != null ? actual.toFixed(2) : ""} placeholder="paid" inputMode="decimal" onBlur={e => saveBlankCost(item, e.target.value)}
                            style={{ width: 92, padding: "6px 8px", borderRadius: 7, border: `1px solid ${ordered ? T.border : T.amber + "66"}`, background: T.surface, color: T.text, fontSize: 12, fontFamily: mono, outline: "none", textAlign: "right" }} /></span>
                        <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2, whiteSpace: "nowrap", minWidth: 0 }}>
                          <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: stateClr }}>{stateTxt}</span>
                          {bufTxt && <span style={{ fontSize: 10.5, color: bufClr, fontFamily: mono, textAlign: "right", lineHeight: 1.35 }}>{bufTxt}</span>}
                        </span>
                      </>)}
                    </div>
                  );
                })}
              </div>
            </>);
          })()}
          {/* Bulk purchase — one CC total split across selected items */}
          {selectedIds.size > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 12, padding: "11px 13px", borderRadius: 10, background: T.surface, border: `1px solid ${T.border}` }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: T.muted }}>{selectedIds.size} selected · split one purchase total:</span>
              <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
                <span style={{ fontSize: 12, color: T.faint }}>$</span>
                <input value={bulkTotal} onChange={e => setBulkTotal(e.target.value)} placeholder="0.00" inputMode="decimal"
                  onKeyDown={e => { if (e.key === "Enter") applyBulk(); }}
                  style={{ width: 100, padding: "7px 9px", borderRadius: 7, border: `1px solid ${T.border}`, background: T.card, color: T.text, fontSize: 13, fontFamily: mono, outline: "none" }} />
              </div>
              <button onClick={applyBulk} disabled={!bulkTotal.trim()}
                style={{ fontSize: 12, fontWeight: 800, color: bulkTotal.trim() ? "#0a0a0a" : T.faint, background: bulkTotal.trim() ? T.accent : "transparent", border: `1px solid ${bulkTotal.trim() ? T.accent : T.border}`, borderRadius: 999, padding: "7px 16px", cursor: bulkTotal.trim() ? "pointer" : "default", fontFamily: font }}>Apply to selected</button>
              <span style={{ fontSize: 11, color: T.faint }}>split proportional to each item's estimate</span>
              <span style={{ flex: 1 }} />
              {/* Some blanks are ordered through a supplier rep by email instead of a card checkout (S&S). */}
              <button onClick={() => setRepOrderOpen(true)}
                style={{ fontSize: 12, fontWeight: 800, color: T.text, background: "transparent", border: `1px solid ${T.border}`, borderRadius: 999, padding: "7px 13px", cursor: "pointer", fontFamily: font }}>
                Email blank order to rep →
              </button>
            </div>
          )}

          {/* PURCHASE ORDERS — per vendor. One line per vendor: name · status · actions;
              items + units on the second line; amber edge until the PO is sent. */}
          {(() => { const vAll = Object.keys(vendorGroups).length; const vSent = Object.keys(vendorGroups).filter(v => poSentVendors.includes(v)).length; const done = vAll > 0 && vSent === vAll; return (
            <div style={{ ...wlbl, margin: "22px 0 10px", display: "flex", alignItems: "baseline", gap: 8 }}>
              <span style={{ fontFamily: mono, color: done ? T.green : T.amber }}>2</span>Purchase orders · online orders
              <span style={{ fontFamily: mono, color: done ? T.green : T.amber }}>{vSent}/{vAll} sent{done ? " ✓" : ""}</span>
            </div>
          ); })()}
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {Object.entries(vendorGroups).map(([vendor, vitems]) => {
              const sent = poSentVendors.includes(vendor);
              const vUnits = vitems.reduce((a: number, it: any) => a + qtyOf(it), 0);
              const allBlanks = vitems.filter((it: any) => needsBlankBuy(it)).every((it: any) => it.blanks_order_cost != null && it.blanks_order_cost !== "");
              // ordered online with a card (no PO): one card-total entry instead of Send PO / Mark sent
              const onl = ordersOnline(vendor), lg = onl ? loggedOnline(vendor) : null;
              const ci = cardIn[vendor] || { amt: "", ref: "" };
              const setCi = (p: any) => setCardIn(x => ({ ...x, [vendor]: { ...(x[vendor] || { amt: "", ref: "" }), ...p } }));
              const askTotal = onl && (!lg || ci.editing);
              return (
                <div key={vendor} style={{ border: `1px solid ${T.border}`, borderRadius: 12, background: T.surface, padding: "12px 15px", boxShadow: (onl ? lg && sent : sent) ? "none" : `inset 3px 0 0 ${T.amber}`, opacity: (onl ? lg && sent : sent) ? 0.85 : 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 14, fontWeight: 800 }}>{vendor}</span>
                    {onl
                      ? <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: lg ? T.green : T.amber }}>{lg ? `✓ Ordered online · $${lg.amount.toFixed(2)}${lg.ref ? ` · #${lg.ref}` : ""}` : sent ? "Ordered · card total missing" : "Order online · no PO"}</span>
                      : <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: sent ? T.green : T.amber }}>{sent ? "✓ Sent" : "Not sent"}</span>}
                    {!allBlanks && <span style={{ fontSize: 11, color: T.amber }}>⚠ blanks not all logged</span>}
                    <span style={{ flex: 1 }} />
                    {onl ? (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                      {askTotal ? (<>
                        <span style={{ fontFamily: mono, fontSize: 12, color: T.muted }}>$</span>
                        <input value={ci.amt} onChange={e => setCi({ amt: e.target.value.replace(/[^0-9.]/g, ""), err: "" })} placeholder="card total" inputMode="decimal" aria-label={`${vendor} card total`}
                          onKeyDown={e => { if (e.key === "Enter") orderedOnline(vendor); }}
                          style={{ width: 96, padding: "6px 9px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.card, color: T.text, fontFamily: mono, fontSize: 12.5, outline: "none" }} />
                        <input value={ci.ref} onChange={e => setCi({ ref: e.target.value })} placeholder="order # (optional)" aria-label={`${vendor} order number`}
                          style={{ width: 130, padding: "6px 9px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.card, color: T.text, fontFamily: mono, fontSize: 12, outline: "none" }} />
                        <button onClick={() => orderedOnline(vendor)} disabled={!!ci.busy} style={{ ...actBtn, padding: "6px 14px", fontSize: 11.5 }}>{ci.busy ? "Saving…" : lg ? "Save total" : "Ordered"}</button>
                        {lg && <button onClick={() => setCi({ editing: false, err: "" })} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 11.5 }}>Cancel</button>}
                      </>) : (
                        <button onClick={() => setCi({ editing: true, amt: String(lg?.amount ?? ""), ref: lg?.ref || "" })} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 11.5 }}>Change total</button>
                      )}
                      {sent && <button onClick={() => unmarkPoSent(vendor)} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 11.5 }}>Unmark</button>}
                      <button onClick={() => setExpandedVendor(v => v === vendor ? null : vendor)} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 11.5 }}>{expandedVendor === vendor ? "Details ▴" : "Details ▾"}</button>
                    </div>
                    ) : (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <a href={`/api/pdf/po/${job.id}?vendor=${encodeURIComponent(vendor)}${sent ? "&revised=1" : ""}`} target="_blank" rel="noreferrer"
                        style={{ fontSize: 11.5, fontWeight: 800, color: T.text, textDecoration: "none", padding: "6px 12px", borderRadius: 999, border: `1px solid ${T.border}`, background: T.card }}>Preview</a>
                      <button onClick={() => openPoSend(vendor)} style={sent ? { ...ghostBtn, padding: "6px 12px", fontSize: 11.5 } : { ...actBtn, padding: "6px 14px", fontSize: 11.5 }}>{sent ? "Re-send" : "Send PO"}</button>
                      {sent ? <button onClick={() => unmarkPoSent(vendor)} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 11.5 }}>Unmark</button> : <button onClick={() => markPoSent(vendor)} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 11.5 }}>Mark sent</button>}
                      <button onClick={() => setExpandedVendor(v => v === vendor ? null : vendor)} style={{ ...ghostBtn, padding: "6px 12px", fontSize: 11.5 }}>{expandedVendor === vendor ? "Details ▴" : "Details ▾"}</button>
                    </div>
                    )}
                  </div>
                  {onl && ci.err && <div style={{ fontSize: 12, color: T.red, marginTop: 6 }}>{ci.err}</div>}
                  <div style={{ fontSize: 12, color: T.muted, marginTop: 5, fontFamily: mono }}>{vitems.map((it: any) => `${letterOf(it.id)} · ${it.name}`).join("  ·  ")} · <b style={{ color: T.text }}>{vUnits.toLocaleString()} u</b>{(job.type_meta?.po_ship_methods || {})[vendor] ? ` · ${(job.type_meta.po_ship_methods)[vendor]}` : ""}</div>
                  {expandedVendor === vendor && (() => {
                    // Suggestions for EMPTY fields only (lib/po-suggest) — Drive folder,
                    // incoming goods from blank cost/vendor, re-order provenance, packing
                    // from costing. Shown as placeholders; written only on click.
                    const sugg = poSuggestionsFor(vitems, cpFor, client);
                    const fillAll = async () => { for (const sg of sugg) await saveItemPO(sg.item, sg.k, sg.value); };
                    return (
                    <div style={{ marginTop: 12, borderTop: `1px solid ${T.border}44`, paddingTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                      {sugg.length > 0 && (
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12, color: T.muted }}>
                          <span>{sugg.length} empty field{sugg.length === 1 ? "" : "s"} can be filled from job data</span>
                          <button onClick={fillAll} style={{ ...ghostBtn, padding: "4px 11px", fontSize: 11, color: T.amber, borderColor: T.amber + "66" }}>Fill empty with suggestions</button>
                        </div>
                      )}
                      {vitems.map((item: any) => {
                        const cp = cpFor(item);
                        const poField = (fieldK: PoFieldKey, label: string, area = false) => {
                          const sg = !item[fieldK] ? suggestPoField(fieldK, item, cp, client) : null;
                          return (
                            <label style={{ minWidth: 0 }}>
                              <span style={{ ...wlbl, display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                                {label}
                                <span style={{ flex: 1 }} />
                                {sg && <button onClick={() => saveItemPO(item, fieldK, sg)} title={`Use: ${sg}`} style={{ background: "none", border: "none", color: T.amber, fontSize: 9.5, fontWeight: 800, cursor: "pointer", letterSpacing: 0, textTransform: "none", padding: 0 }}>use suggestion</button>}
                                {vitems.length > 1 && item[fieldK] && <button onClick={() => copyPOToAll(vendor, fieldK, item[fieldK])} title="Copy this value to every item on this PO" style={{ background: "none", border: "none", color: T.accent, fontSize: 9.5, fontWeight: 700, cursor: "pointer", letterSpacing: 0, textTransform: "none", padding: 0 }}>↓ all</button>}
                              </span>
                              {area
                                ? <textarea key={item.id + fieldK + (item[fieldK] || "")} defaultValue={item[fieldK] || ""} placeholder={sg || ""} onBlur={e => saveItemPO(item, fieldK, e.target.value)} rows={2} style={{ ...field, resize: "vertical", fontSize: 12, padding: "7px 9px", borderColor: sg ? T.amber + "55" : T.border }} />
                                : <input key={item.id + fieldK + (item[fieldK] || "")} defaultValue={item[fieldK] || ""} placeholder={sg || ""} onBlur={e => saveItemPO(item, fieldK, e.target.value)} style={{ ...field, fontSize: 12, padding: "7px 9px", borderColor: sg ? T.amber + "55" : T.border }} />}
                            </label>
                          );
                        };
                        return (
                          <div key={item.id} style={{ background: T.card, borderRadius: 10, padding: "10px 12px" }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
                              <span style={{ fontSize: 13, fontWeight: 700 }}><span style={{ fontFamily: mono, fontSize: 10.5, fontWeight: 800, color: T.muted, marginRight: 7 }}>{letterOf(item.id)}</span>{item.name}{carriedFrom(item)?.ref && <span style={{ fontFamily: mono, fontSize: 10.5, color: T.green, marginLeft: 8 }}>re-order of {carriedFrom(item)!.ref}</span>}</span>
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 10 }}>
                              {/* "Production files link" is gone. It held a Drive
                                  folder URL, the PO stopped using it when vendors
                                  moved to their portal, and the archive is private
                                  now — so every one of those links was dead. */}
                              {poField("incoming_goods", "Incoming goods")}
                              {poField("production_notes_po", "Production notes", true)}
                              {poField("packing_notes", "Packing notes", true)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {/* ACTIVITY */}
      {block("activity", "done", "Activity",
        activity.slice(0, 3).map((a: any) => a.message).join(" · ") || "no activity yet",
        activity.length === 0 ? <div style={{ fontSize: 13, color: T.faint }}>No activity yet.</div> : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {activity.map((a: any, i: number) => (
              <div key={i} style={{ fontSize: 12.5, color: T.muted, padding: "7px 0", borderBottom: `1px solid ${T.border}44`, lineHeight: 1.4 }}>
                <span style={{ fontFamily: mono, color: T.faint, fontSize: 11, marginRight: 8 }}>{fmtDT(a.created_at)}</span>{a.message}
              </div>
            ))}
          </div>
        ))}

      {/* ── ITEM WORKSHEET (proof-editor style: flip between items, never unmount) ── */}
      {it && (
        <div onClick={e => { if (e.target === e.currentTarget) setWsIndex(null); }}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.72)", zIndex: 300, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: isMobile ? "8px 4px" : "24px 14px", overflowY: "auto" }}>
          <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: isMobile ? 12 : 16, width: "100%", maxWidth: 784, overflow: "hidden", display: "flex", flexDirection: "column", maxHeight: isMobile ? "calc(100vh - 16px)" : "calc(100vh - 48px)" }}>
            {/* job pricing — margin/toggles/lock + totals, fixed at the top above the rail (Jon 2026-08-25) */}
            {renderPricing("full")}
            {/* nav strip — ‹ image rail › (tap a tile or arrow to switch) + item actions */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 14px", borderBottom: `1px solid ${T.border}55`, flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                <button onClick={() => setWsIndex((wsIndex! - 1 + items.length) % items.length)} aria-label="Previous item" style={navBtn}>‹</button>
                <div style={{ flex: 1, minWidth: 0, display: "flex", gap: 8, overflowX: "auto", padding: "3px 2px" }}>
                  {items.map((x: any, i: number) => {
                    const on = i === wsIndex;
                    return (
                      <button key={x.id} onClick={() => setWsIndex(i)} title={`${String.fromCharCode(65 + i)} · ${x.name}`}
                        style={{ width: 56, height: 56, borderRadius: 10, flexShrink: 0, padding: 0, background: "#fff", border: "none", outline: on ? `2.5px solid ${T.accent}` : "none", outlineOffset: 1, opacity: on ? 1 : 0.42, transform: on ? "scale(1.04)" : "none", transition: "opacity .12s, transform .12s", cursor: "pointer", overflow: "hidden", position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        {thumbOf(x.id) ? <img src={thumbSrc(thumbOf(x.id))} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : <span style={{ fontSize: 24 }}>👕</span>}
                        <span style={{ position: "absolute", top: 3, left: 3, width: 15, height: 15, borderRadius: "50%", background: "rgba(255,255,255,0.94)", fontSize: 8.5, fontWeight: 800, color: "#0a0a0a", fontFamily: mono, display: "flex", alignItems: "center", justifyContent: "center", border: "1px solid rgba(0,0,0,0.12)" }}>{String.fromCharCode(65 + i)}</span>
                      </button>
                    );
                  })}
                </div>
                <button onClick={() => setWsIndex((wsIndex! + 1) % items.length)} aria-label="Next item" style={navBtn}>›</button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                {/* The ⋯ menu shows on locked jobs too: Copy to another job only READS
                    this item (lib/reorder-cart addItemsToJob), so a paid/approved job
                    can feed a new one. Duplicate / Move / Remove change this job — locked. */}
                <><div style={{ position: "relative", display: "inline-flex" }}>
                  <button onClick={() => setWsMenu(m => !m)} title="More item actions" style={{ ...ghostBtn, padding: "6px 11px", fontWeight: 900 }}>⋯</button>
                  {wsMenu && (
                    <>
                      <div onClick={() => setWsMenu(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                      <div style={{ position: "absolute", top: 34, right: 0, zIndex: 41, background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, minWidth: 200, padding: 5, boxShadow: "0 12px 40px rgba(0,0,0,0.4)" }}>
                        {!locked && <button onClick={async () => { setWsMenu(false); if (!await confirmDlg({ title: "Duplicate this item?", message: `"${it.name}" is copied on this job. Files are shared; blank and decoration carry over.`, confirmLabel: "Duplicate", confirmColor: T.accent })) return; try { const r = await fetch(`/api/items/${it.id}/duplicate`, { method: "POST" }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Duplicate failed"); window.location.reload(); } catch (e: any) { failed("Item duplicate failed", e); } }}
                          style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px", background: "none", border: "none", cursor: "pointer", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: T.text, borderRadius: 7 }}>Duplicate item</button>}
                        <button onClick={() => { setWsMenu(false); setMoveItem({ id: it.id, name: it.name, mode: "copy" }); }}
                          style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px", background: "none", border: "none", cursor: "pointer", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: T.text, borderRadius: 7 }}>Copy to another job…</button>
                        {!locked && <button onClick={() => { setWsMenu(false); setMoveItem({ id: it.id, name: it.name, mode: "move" }); }}
                          style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 12px", background: "none", border: "none", cursor: "pointer", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: T.text, borderRadius: 7 }}>Move to another job…</button>}
                      </div>
                    </>
                  )}
                </div>
                {!locked && <button onClick={() => removeProduct(it)} title="Remove product from job" style={{ background: "none", border: `1px solid ${T.border}`, borderRadius: 999, color: T.muted, fontSize: 11, fontWeight: 700, padding: "6px 12px", cursor: "pointer", fontFamily: font }}>Remove</button>}</>
                <button onClick={() => setWsIndex(null)} aria-label="Close" style={{ ...navBtn, background: T.surface }}>×</button>
              </div>
            </div>
            {/* scroll region — head + tabs + body; the pricing footer stays put below */}
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {/* item head */}
            <div style={{ display: "flex", gap: 14, padding: "14px 18px 12px", alignItems: "center" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 17, fontWeight: 900, letterSpacing: "-0.01em", display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 22, height: 22, borderRadius: "50%", background: T.accent, color: "#0a0a0a", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 800, fontFamily: mono, flexShrink: 0 }}>{String.fromCharCode(65 + wsIndex!)}</span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.name}</span>
                </div>
                <div style={{ fontFamily: mono, fontSize: 11.5, color: T.muted, marginTop: 3 }}>{it.blank_vendor || ""} {it.blank_sku || ""} · {qtyOf(it).toLocaleString()} u · ${(Number(it.sell_per_unit) || 0).toFixed(2)}</div>
              </div>
            </div>
            {/* task tabs — "click the task you're there to do" */}
            <div style={{ display: "flex", gap: 6, padding: "0 18px 4px" }}>
              {TASKS.map(([k, label]) => (
                <button key={k} onClick={() => setWsTask(k)} style={{ flex: 1, padding: "9px 0", borderRadius: 9, border: `1px solid ${wsTask === k ? T.accent : T.border}`, background: wsTask === k ? T.accent : "transparent", color: wsTask === k ? "#0a0a0a" : T.muted, fontSize: 12.5, fontWeight: 800, cursor: "pointer", fontFamily: font }}>{label}</button>
              ))}
            </div>
            {/* task panel (scaffold: real data read; real editors wire in next) */}
            <div style={{ padding: "14px 18px 22px", minHeight: 180 }}>
              {wsTask === "build" && (() => {
                const sizes = sortSizes(Object.keys(it.qtys || {}));
                const avail = ADD_SIZES.filter(s => !(it.qtys && s in it.qtys));
                const dimensional = !!parseSizeMatrix(sizes, it.qtys || null);
                return (
                  <div>
                    {tip(<>Name, product type, and quantities live here. The blank itself comes from <b style={{ color: T.text }}>Pick/Swap blank</b> (full supplier catalogs) so costs always match a real product. Type a total into <b style={{ color: T.text }}>→ CURVE</b> to spread it across sizes automatically, or Edit sizes for youth, one-size, and pants grids.</>)}
                    {/* blank — ONE object (vendor style · color), read-only here; the
                        picker owns it (Pick/Swap blank), same ownership rule as classic. */}
                    <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 12px", borderRadius: 10, border: `1px solid ${T.border}`, background: T.surface, marginBottom: 14 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <span style={{ ...wlbl, display: "block", marginBottom: 3 }}>Blank</span>
                        {it.blank_vendor ? (
                          <div style={{ fontSize: 13.5, fontWeight: 700, color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                            {it.blank_vendor}{it.blank_sku ? <span style={{ color: T.muted, fontWeight: 600 }}> · {it.blank_sku}</span> : null}
                          </div>
                        ) : (
                          <div style={{ fontSize: 13, fontWeight: 600, color: T.faint }}>No blank picked</div>
                        )}
                      </div>
                      {!locked && (
                        <button onClick={() => { setAssignTargetId(it.id); setPickerSrc("src"); }}
                          style={{ ...ghostBtn, whiteSpace: "nowrap", flexShrink: 0 }}>{it.blank_vendor ? "Swap blank ▸" : "Pick blank ▸"}</button>
                      )}
                    </div>
                    {/* name · product type · fleece on one row; stacks on mobile */}
                    <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : (locked ? "minmax(0, 1.6fr) minmax(150px, 0.8fr)" : "minmax(0, 1.6fr) minmax(150px, 0.8fr) auto"), gap: 10, marginBottom: 14, alignItems: "end" }}>
                    <label style={{ minWidth: 0 }}>
                      <span style={{ ...wlbl, display: "block", marginBottom: 5 }}>Product name</span>
                      <input key={it.id + ":name:" + it.name} defaultValue={it.name || ""} readOnly={locked} onBlur={e => renameItem(it, e.target.value)} style={field} />
                    </label>
                      <label style={{ minWidth: 0 }}>
                        <span style={{ ...wlbl, display: "block", marginBottom: 5 }}>Product type</span>
                        <select value={it.garment_type || ""} disabled={locked} onChange={e => saveGarmentType(it, e.target.value)} style={field}>
                          <option value="">— type —</option>
                          {ADD_GARMENTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          {it.garment_type && !ADD_GARMENTS.some(([v]) => v === it.garment_type) && <option value={it.garment_type}>{it.garment_type.replace(/_/g, " ")}</option>}
                        </select>
                      </label>
                      {!locked && (
                        <button onClick={() => toggleFleece(it)} title="Fleece applies the decorator's per-print fleece upcharge + fleece packaging"
                          style={{ fontSize: 10, fontWeight: 700, padding: "10px 12px", borderRadius: 8, border: `1px solid ${it.is_fleece ? T.green : T.border}`, background: it.is_fleece ? T.green : T.card, color: it.is_fleece ? "#fff" : T.muted, cursor: "pointer", letterSpacing: "0.04em", textTransform: "uppercase", fontFamily: font, whiteSpace: "nowrap", width: isMobile ? "100%" : "auto" }}>
                          {it.is_fleece ? "Fleece ✓" : "Fleece?"}
                        </button>
                      )}
                    </div>
                    {/* sizes + qty with remove + add */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                      <span style={wlbl}>Sizes &amp; quantities</span>
                      {!locked && <button onClick={() => setEditSizesFor(it.id)} style={{ ...ghostBtn, padding: "4px 11px", fontSize: 11 }}>Edit sizes ▸</button>}
                    </div>
                    {dimensional ? (
                      /* waist×inseam runs: the shared cut-ticket read-out; edits
                         go through the full editor (flat inputs would be soup) */
                      <div>
                        <SizeGrid labels={sizes} qtys={it.qtys || {}} palette={{ text: T.text, muted: T.muted, faint: T.faint, border: T.border, surface: T.surface }} mono={mono} />
                        <div style={{ fontSize: 11, color: T.muted, marginTop: 8 }}>{qtyOf(it).toLocaleString()} units · Edit sizes ▸ opens the grid editor.</div>
                      </div>
                    ) : (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end", padding: "10px 12px", borderRadius: 10, border: `1px solid ${T.border}`, background: T.surface }}>
                      {sizes.map(sz => (
                        <div key={it.id + "_" + sz + ":" + (it.qtys?.[sz] ?? "")} style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "center", position: "relative" }}>
                          <span style={{ fontSize: 10, fontWeight: 800, color: T.muted, fontFamily: mono }}>{sz}</span>
                          <input type="text" inputMode="numeric" defaultValue={String(it.qtys?.[sz] ?? 0)} readOnly={locked}
                            onFocus={e => e.target.select()} onBlur={e => saveQty(it, sz, e.target.value)}
                            onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                            style={{ width: 56, textAlign: "center", padding: "7px 6px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.card, color: locked ? T.muted : T.text, fontSize: 14, fontWeight: 700, fontFamily: mono, outline: "none" }} />
                          {/* tabIndex -1: tabbing runs qty→qty for fast entry — the × stays mouse-only (Jon, Jul 28) */}
                          {!locked && <button onClick={() => removeSize(it, sz)} title="Remove size" tabIndex={-1} style={{ position: "absolute", top: 10, right: -4, width: 15, height: 15, borderRadius: 999, border: "none", background: T.surface, color: T.faint, fontSize: 11, lineHeight: 1, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>}
                        </div>
                      ))}
                      {!locked && avail.length > 0 && (
                        <select value="" onChange={e => { if (e.target.value) addSize(it, e.target.value); }} style={{ ...field, width: 68, height: 34, alignSelf: "flex-end" }}>
                          <option value="">+ size</option>
                          {avail.map(s => <option key={s} value={s}>{s}</option>)}
                        </select>
                      )}
                      <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "center", justifyContent: "flex-end", marginLeft: "auto", paddingLeft: 14, borderLeft: `1px solid ${T.border}` }}>
                        <span style={{ fontSize: 10, fontWeight: 800, color: T.muted, fontFamily: mono }}>TOTAL</span>
                        <div style={{ minWidth: 64, textAlign: "center", padding: "7px 6px", fontSize: 16, fontWeight: 800, fontFamily: mono, color: T.text }}>{qtyOf(it).toLocaleString()}</div>
                      </div>
                      {!locked && sizes.length > 1 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "center", justifyContent: "flex-end", marginLeft: 6 }}>
                          <span style={{ fontSize: 10, fontWeight: 800, color: T.muted, fontFamily: mono }} title="Type a total — spreads across sizes by the sell-through curve">→ CURVE</span>
                          <input type="text" inputMode="numeric" placeholder="total" key={it.id + ":dist:" + qtyOf(it)}
                            onFocus={e => e.target.select()}
                            onBlur={e => { if (e.target.value.trim()) { distributeTotal(it, e.target.value); e.target.value = ""; } }}
                            onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                            style={{ width: 60, textAlign: "center", padding: "7px 6px", borderRadius: 8, border: `1px dashed ${T.border}`, background: T.surface, color: T.text, fontSize: 13, fontWeight: 700, fontFamily: mono, outline: "none" }} />
                        </div>
                      )}
                    </div>
                    )}
                    {/* client retail — the client's shop price; not costing, never locked */}
                    <div style={{ width: 160, marginTop: 14 }}>
                      <label>
                        {/* Client retail = what THEIR shop charges. Powers release
                            planning + re-run prefills; not part of costing math,
                            so no financial refresh and never locked. */}
                        <span style={{ ...wlbl, display: "block", marginBottom: 5 }}>Client retail</span>
                        <input key={it.id + ":retail:" + (it.client_retail_per_unit ?? "")} defaultValue={it.client_retail_per_unit ?? ""}
                          inputMode="decimal" placeholder="$"
                          onBlur={async e => {
                            const raw = e.target.value.replace(/[^0-9.]/g, "");
                            const v = raw === "" ? null : Math.round(Number(raw) * 100) / 100;
                            if (v === (it.client_retail_per_unit ?? null)) return;
                            await (createClient().from("items") as any).update({ client_retail_per_unit: v }).eq("id", it.id);
                            setItems(prev => prev.map((x: any) => x.id === it.id ? { ...x, client_retail_per_unit: v } : x));
                          }} style={field} />
                      </label>
                    </div>
                    {!locked && <div style={{ fontSize: 11, color: T.muted, marginTop: 14 }}>Saves to the buy sheet. Pick blank ▸ opens the full catalog (S&S, AS Colour, LA Apparel, Cotton Collective, Favorites).</div>}
                  </div>
                );
              })()}
              {wsTask === "cost" && (() => {
                const r: any = calcFor(it);
                const cp = decoState[it.id] || cpFor(it) || {};  // overlay so override/deco edits show live
                const overridden = cp.sellOverride != null && cp.sellOverride !== "";
                // Revenue/sell = items.sell_per_unit (the INVOICE truth), so this tab
                // can never disagree with the client's bill. The engine (r) supplies
                // only the COST components; profit/margin derive from the two.
                const q = qtyOf(it);
                const sell = Number(it.sell_per_unit) || 0;
                const grossRev = Math.round(sell * q * 100) / 100;
                const ccFees = inclCC ? Math.round(grossRev * 0.03 * 100) / 100 : 0;
                const totalCost = r ? Math.round(((r.blankCost || 0) + (r.poTotal || 0) + (r.shipping || 0) + ccFees) * 100) / 100 : 0;
                const netProfit = Math.round((grossRev - totalCost) * 100) / 100;
                const marginPct = grossRev > 0 ? netProfit / grossRev : 0;
                const marginColor = marginPct >= 0.30 ? T.green : marginPct >= 0.20 ? T.amber : T.red;
                return (
                  <div>
                    {!Object.keys(printers).length ? (
                      <div style={{ fontSize: 13, color: T.faint, padding: "20px 0" }}>Loading decorator pricing…</div>
                    ) : (
                      <>
                        {tip(<><b style={{ color: T.text }}>Sell/unit is the number the client is billed</b> — auto-calculated from costs + margin, or type an override. Decoration below drives the cost: vendor, print locations and colors, share groups (same art shared across items combines quantities for better rates and one set of screens). Blank cost by size holds 2XL/3XL upcharges. Everything saves as you go.</>)}
                        {/* ITEM ECONOMICS — one band: the sell/unit IS the override input
                            (auto value shown as placeholder), then the item P&L tiles.
                            No quantities yet (pre-orders spec'd before the count):
                            the money waits, but print info + blank costs below are
                            editable now and price in the moment qtys land. */}
                        {!r ? (
                          <div style={{ fontSize: 12.5, color: T.muted, padding: "10px 12px", borderRadius: 10, border: `1px solid ${T.border}`, background: T.surface }}>
                            <b style={{ color: T.text }}>No quantities yet.</b> Set up the print and blank costs now; sell and margin fill in once quantities are entered in Build.
                          </div>
                        ) : (
                        <div style={{ display: "flex", alignItems: "stretch", gap: 0, flexWrap: "wrap", borderRadius: 10, border: `1px solid ${T.border}`, background: T.surface, overflow: "hidden" }}>
                          <label style={{ display: "flex", flexDirection: "column", justifyContent: "center", gap: 4, padding: "12px 16px", borderRight: `1px solid ${T.border}`, minWidth: 190, background: overridden ? `${T.amber}10` : T.card }}>
                            <span style={wlbl}>Sell / unit <span style={{ color: overridden ? T.amber : T.muted, fontWeight: 600, textTransform: "none", letterSpacing: 0 }}>{overridden ? "· override" : "· auto"}</span></span>
                            <div style={{ display: "flex", alignItems: "baseline", gap: 2 }}>
                              <span style={{ fontFamily: mono, fontSize: 20, fontWeight: 800, color: T.muted }}>$</span>
                              <input key={it.id + ":ovr:" + (cp.sellOverride ?? "")} defaultValue={cp.sellOverride != null && cp.sellOverride !== "" ? Number(cp.sellOverride).toFixed(2) : ""} placeholder={sell.toFixed(2)} inputMode="decimal" readOnly={locked}
                                onFocus={e => e.target.select()} onBlur={e => saveOverride(it, e.target.value)}
                                onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                                title={overridden ? "Override — clear to return to auto" : "Auto from costs + margin — type to override"}
                                style={{ width: 120, padding: 0, border: "none", background: "none", color: overridden ? T.amber : T.text, fontFamily: mono, fontSize: 27, fontWeight: 900, lineHeight: 1, outline: "none" }} />
                            </div>
                          </label>
                          <div style={{ flex: 1, display: "flex", flexWrap: "wrap", alignItems: "center", padding: "10px 16px", gap: "8px 0" }}>
                            {([["Revenue", fmtMoney(grossRev), T.text],
                              ["Blank", fmtMoney(r.blankCost), T.muted],
                              ["Decoration", fmtMoney(r.poTotal), T.muted],
                              ...(inclShip ? [["Ship", fmtMoney(r.shipping), T.muted]] : []),
                              ...(inclCC ? [["CC", fmtMoney(ccFees), T.muted]] : []),
                              ["Net profit", fmtMoney(netProfit), marginColor],
                              ["Profit / pc", fmtMoney(q > 0 ? netProfit / q : 0), marginColor],
                              ["Margin", (marginPct * 100).toFixed(1) + "%", marginColor]] as any[]).map(([l, v, c]: any, i: number, arr: any[]) => (
                              <div key={l} style={{ flex: "1 1 auto", minWidth: 76, paddingRight: 12, marginRight: 12, borderRight: i < arr.length - 1 ? `1px solid ${T.border}44` : "none" }}>
                                <div style={wlbl}>{l}</div>
                                <div style={{ fontFamily: mono, fontSize: 15, fontWeight: 800, color: c, marginTop: 3 }}>{v}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                        )}

                        {/* decoration engine — DecorationPanel fed the full assembled array so
                            share groups (A–J / T1–T10) + qty tiers compute across items. */}
                        <div style={{ marginTop: 16 }}>
                          <DecorationPanel p={allAssembled[wsIndex!]} i={wsIndex!} costProds={allAssembled} PRINTERS={printers} decoratorRecords={decoratorRecords} updateProd={updateProd} setCostProds={setCostProdsFn} lookupPrintPrice={lookupPrint} lookupTagPrice={lookupTag} costingLocked={costsLocked} hideVendorApplyAll flush
                            headerExtra={!locked ? (
                              <button onClick={() => pullFromPsds(true)} disabled={pullingPsds} title="Seed print locations + color counts from uploaded PSDs (only items with no locations yet)"
                                style={{ ...ghostBtn, padding: "4px 11px", fontSize: 11, opacity: pullingPsds ? 0.6 : 1 }}>{pullingPsds ? "Pulling…" : "Pull from PSDs"}</button>
                            ) : null} />
                        </div>

                        {/* raw blank-cost + shipping-buffer editors — bottom of the sheet
                            (writes items / costProd.shipRate) */}
                        {/* blank cost by size — THE blank-cost override surface
                            (single source: items.blank_costs; avg → cost_per_unit) */}
                        <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-end", marginTop: 16, padding: "10px 12px", borderRadius: 10, border: `1px solid ${T.border}`, background: T.surface }}>
                          <div style={{ flex: "1 1 auto" }}>
                            <div style={{ ...wlbl, marginBottom: 6 }}>Blank cost by size {(() => {
                              // Weighted by this item's size run, buffer included — the same
                              // number the Blank Cost KPI divides out to. Not cost_per_unit
                              // (a plain average across sizes).
                              const ap = allAssembled[wsIndex!]; const q = ap?.totalQty || 0;
                              if (!ap || !q) return null;
                              const bc = blankCostTotals(ap);
                              return <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0, color: T.faint }}>· avg ${(bc.buffered / q).toFixed(2)}/u incl. {Math.round((bc.buffer - 1) * 100)}% buffer</span>;
                            })()}</div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                              {sortSizes(Object.keys(it.qtys || {})).map(sz => {
                                const v = Number((it.blank_costs || {})[sz] ?? it.cost_per_unit ?? 0);
                                return (
                                  <div key={it.id + ":bcs:" + sz + ":" + v} style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "center" }}>
                                    <span style={{ fontSize: 10, fontWeight: 800, color: T.muted, fontFamily: mono }}>{sz}</span>
                                    <input type="text" inputMode="decimal" defaultValue={v ? v.toFixed(2) : ""} placeholder="0.00" readOnly={costsLocked}
                                      onFocus={e => e.target.select()} onBlur={e => saveBlankSizeCost(it, sz, e.target.value)}
                                      onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                                      style={{ width: 62, textAlign: "center", padding: "7px 5px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.card, color: costsLocked ? T.muted : T.text, fontSize: 12.5, fontWeight: 700, fontFamily: mono, outline: "none" }} />
                                  </div>
                                );
                              })}
                              {!Object.keys(it.qtys || {}).length && <span style={{ fontSize: 12, color: T.faint }}>No sizes yet — set them in Build.</span>}
                            </div>
                          </div>
                          <label style={{ flex: "0 1 190px" }}>
                            <span style={{ ...wlbl, display: "block", marginBottom: 5 }}>Shipping buffer / unit <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0, color: T.faint }}>· blank = auto by garment</span></span>
                            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                              <span style={{ fontSize: 13, color: T.faint }}>$</span>
                              <input key={it.id + ":sr:" + (cp.shipRate ?? "")} defaultValue={cp.shipRate != null && cp.shipRate !== "" ? Number(cp.shipRate).toFixed(2) : ""} placeholder={"auto · $" + effectiveShipRate(allAssembled[wsIndex!]).toFixed(2)} inputMode="decimal" readOnly={costsLocked}
                                onBlur={e => saveShipRate(it, e.target.value)}
                                style={{ flex: 1, padding: "9px 11px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.card, color: costsLocked ? T.muted : T.text, fontSize: 14, fontWeight: 700, fontFamily: mono, outline: "none" }} />
                            </div>
                          </label>
                        </div>
                      </>
                    )}
                  </div>
                );
              })()}
              {wsTask === "art" && (() => {
                // Packing slips attach per-item in the DB (receiving/notify need
                // them) but they're logistics paperwork, not art — keep them out
                // of the art strip (Jon, Jul 29). In Drive they live in the job
                // folder's "Packing Slips", not the item folders.
                const files = (filesByItem[it.id] || []).filter((f: any) => f.stage !== "packing_slip");
                const art = it.artwork_status || "not_started";
                const artColor = art === "approved" ? T.green : art === "revision_requested" ? T.amber : T.muted;
                const artLabel = art === "n_a" ? "no proof needed" : art.replace(/_/g, " ");
                // "No proof needed" — the item is print-only / carried art / stock: it never
                // gates, never counts, never nags, never shows in the hub as awaiting.
                const setArt = async (newStatus: string, msg: string) => {
                  try {
                    await (createClient().from("items") as any).update({ artwork_status: newStatus }).eq("id", it.id);
                    setItems(prev => prev.map(x => x.id === it.id ? { ...x, artwork_status: newStatus } : x));
                    logJobActivity(job.id, msg);
                    recalcPhase();
                  } catch (e) { failed("Approval not saved", e); }
                };
                const toggleNoProof = () => art === "n_a" ? setArt("not_started", `${it.name} needs a proof again`) : setArt("n_a", `${it.name} marked no proof needed`);
                // Internal approval toggle (parity with classic ApprovalsTab peek modal):
                // for verbal/email approvals — same artwork_status the client hub writes,
                // so the Blanks/PO gate and phase engine see it identically.
                const markInternal = async () => {
                  const newStatus = art === "approved" ? "not_started" : "approved";
                  try {
                    await (createClient().from("items") as any).update({ artwork_status: newStatus }).eq("id", it.id);
                    setItems(prev => prev.map(x => x.id === it.id ? { ...x, artwork_status: newStatus } : x));
                    // Approving internally stamps the same proof VERSION a client
                    // would have approved, so the record is identical either way.
                    if (newStatus === "approved") {
                      try { await fetch(`/api/items/${it.id}/proof/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "internal" }) }); } catch { /* status is saved either way */ }
                    }
                    if (newStatus === "approved") logJobActivity(job.id, `${it.name} approved internally`);
                    else logJobActivity(job.id, `${it.name} internal approval removed`);
                    recalcPhase();
                  } catch (e) { failed("Approval not saved", e); }
                };
                const pend = pendingUp[it.id] || [];
                return (
                  // The WHOLE Art panel takes a drop (a file dropped next to the
                  // box used to fall through to the browser and never upload).
                  <div data-art-drop
                    onDragOver={e => { if (!Array.from(e.dataTransfer.types || []).includes("Files")) return; e.preventDefault(); if (artDragOver !== it.id) setArtDragOver(it.id); }}
                    onDragLeave={e => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setArtDragOver(null); }}
                    onDrop={e => { if (!e.dataTransfer.files?.length) return; e.preventDefault(); setArtDragOver(null); uploadMany(it, Array.from(e.dataTransfer.files)); }}
                    style={{ position: "relative", borderRadius: 12, outline: artDragOver === it.id ? `2px dashed ${T.accent}` : "none", outlineOffset: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 10 }}>
                      <span style={wlbl}>Files · {files.length + (proofByItem[it.id] ? 1 : 0)}</span>
                      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        {/* The choice depends on where the item is: no proof yet
                            means make one or say it doesn't need one; a proof
                            exists means edit it. Nothing else belongs here. */}
                        {(() => {
                          const noProofNeeded = it.artwork_status === "n_a";
                          const setStatus = async (next: string, msg: string) => {
                            try {
                              await (createClient().from("items") as any).update({ artwork_status: next }).eq("id", it.id);
                              setItems(prev => prev.map(x => x.id === it.id ? { ...x, artwork_status: next } : x));
                              logJobActivity(job.id, msg);
                              recalcPhase();
                            } catch (e) { failed("Not saved", e); }
                          };
                          if (noProofNeeded) {
                            return <button onClick={() => setStatus("not_started", `${it.name} needs a proof again`)} style={ghostBtn}>Needs a proof</button>;
                          }
                          const has = !!it.proof_spec || !!proofByItem[it.id];
                          if (has) {
                            // "No proof needed" sits beside Edit proof too: a reorder
                            // copies the original order's proof onto items that need
                            // none (HPD-2612-028). Not offered once the CLIENT has
                            // signed the proof: that sign-off is the record.
                            const pv = proofByItem[it.id];
                            const clientSigned = pv?.state === "approved" && (pv?.approval_source || "client") === "client";
                            return (
                              <>
                                <button onClick={() => { setProofMode("edit"); setProofItemId(it.id); }} style={ghostBtn}>Edit proof</button>
                                {!clientSigned && <button onClick={() => setStatus("n_a", `${it.name} marked no proof needed`)} style={ghostBtn}>No proof needed</button>}
                              </>
                            );
                          }
                          const mockupFile = files.find((f: any) => f.stage === "mockup") || files.find((f: any) => f.file_name?.toLowerCase().includes("mockup"));
                          return (
                            <>
                              {mockupFile
                                ? <button onClick={() => { setProofMode("edit"); setProofItemId(it.id); }} style={{ ...actBtn, background: T.amber, color: "#fff" }}>Make the proof</button>
                                : <span style={{ fontSize: 12, color: T.faint }}>Upload a mockup to build the proof</span>}
                              <button onClick={() => setStatus("n_a", `${it.name} marked no proof needed`)} style={ghostBtn}>No proof needed</button>
                            </>
                          );
                        })()}
                      </span>
                    </div>
                    {!proofByItem[it.id] && (
                      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", fontSize: 12.5, color: T.muted, marginBottom: 10 }}>
                        {it.artwork_status === "n_a"
                          ? <b style={{ color: T.text }}>No proof needed for this item</b>
                          : carriedApproved(it)
                            ? <><b style={{ color: T.green }}>Approved</b> · carried from {carriedFrom(it)?.jobNumber || "a re-order"}</>
                            : it.artwork_status === "approved"
                              /* approved with no proof document — true on 17 live items */
                              ? <><b style={{ color: T.green }}>Approved</b> · no proof document on file</>
                              : <b style={{ color: T.text }}>No proof yet</b>}
                        {it.artwork_status !== "n_a" && !carriedApproved(it) && (
                          it.artwork_status === "approved"
                            ? <button onClick={() => setItemApproval(it.id, it.name, false)} style={{ ...ghostBtn, padding: "3px 9px", fontSize: 11 }}>Undo approval</button>
                            : <button onClick={() => setItemApproval(it.id, it.name, true)} title="They okayed it verbally or by email" style={{ ...ghostBtn, padding: "3px 9px", fontSize: 11 }}>Mark approved</button>
                        )}
                      </div>
                    )}
                    {proofByItem[it.id] && (() => {
                      const pv = proofByItem[it.id];
                      // The item's own approval wins: a version whose state lags
                      // must never make an approved item read as a draft, which
                      // is what the ordering gate would then contradict.
                      const approved = pv.state === "approved" || it.artwork_status === "approved";
                      const setStatus = async (next: string, msg: string) => {
                        try {
                          await (createClient().from("items") as any).update({ artwork_status: next }).eq("id", it.id);
                          setItems(prev => prev.map(x => x.id === it.id ? { ...x, artwork_status: next } : x));
                          if (next === "approved") {
                            try { await fetch(`/api/items/${it.id}/proof/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "internal" }) }); } catch { /* status still saved */ }
                            const { data: v }: any = await createClient().from("proof_versions").select("id, item_id, version, state, approved_at, approval_source, sent_at, mockup_drive_file_id").eq("item_id", it.id).is("superseded_at", null).order("version", { ascending: false }).limit(1);
                            if (v?.[0]) setProofByItem(m => ({ ...m, [it.id]: v[0] }));
                          }
                          logJobActivity(job.id, msg);
                          recalcPhase();
                        } catch (e) { failed("Approval not saved", e); }
                      };
                      // The line says where the proof stands, and carries the one
                      // action that state allows. Recording a verbal approval must
                      // work on a live job, so it cannot live in the item ⋯ menu —
                      // that disappears once pricing locks (Jon, Sep 2026).
                      return (
                        <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
                          <span style={{ fontSize: 12.5, color: T.muted }}>
                            <b style={{ color: approved ? T.green : T.text }}>Proof v{pv.version}</b>
                            {approved && pv.approved_at
                              ? ` · approved ${new Date(pv.approved_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
                              /* Approved, but this version carries no approval. The two
                                 halves of this line used to disagree in silence — green
                                 and "Undo approval" beside "awaiting the client" — which
                                 is exactly what a half-written approval looks like. Say so. */
                              : approved
                                ? " · approved, but no approval is recorded on this proof"
                                : pv.sent_at
                                  ? ` · sent ${new Date(pv.sent_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}, awaiting the client`
                                  : " · not sent yet — goes out with the next proof send"}
                          </span>
                          {approved
                            ? <button onClick={() => setItemApproval(it.id, it.name, false)}
                                style={{ ...ghostBtn, padding: "3px 9px", fontSize: 11 }}>Undo approval</button>
                            : <button onClick={() => setItemApproval(it.id, it.name, true)}
                                title="They okayed it verbally or by email"
                                style={{ ...ghostBtn, padding: "3px 9px", fontSize: 11 }}>Mark approved</button>}
                        </div>
                      );
                    })()}
                    {/* The PDF a client approved, and a printer prints, must match
                        what the proof editor shows. When it doesn't, say so here
                        rather than let a vendor find out (Sep 2026). */}
                    {it.proof_spec?.specDirty && files.some((f: any) => f.stage === "proof" && !f.superseded_at) && (
                      <div style={{ borderLeft: `3px solid ${T.amber}`, background: `${T.amber}14`, padding: "8px 12px", margin: "0 0 10px", borderRadius: "0 10px 10px 0" }}>
                        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.06em", textTransform: "uppercase", color: T.amber, marginBottom: 3 }}>Proof PDF is out of date</div>
                        <div style={{ fontSize: 12.5, color: T.text, lineHeight: 1.5 }}>
                          The art has changed since this PDF was made, so the file the client and the printer see is the old one.
                          {art === "approved" && " Rebuilding makes a new version and asks the client to approve again."}
                        </div>
                        <button
                          onClick={async () => {
                            try {
                              await bakeProofPdfs([it.id]);
                              const { data: fresh }: any = await createClient().from("item_files").select(FILE_COLS).eq("item_id", it.id).is("superseded_at", null).order("created_at");
                              setFilesByItem(m => ({ ...m, [it.id]: fresh || [] }));
                              const { data: freshItem }: any = await createClient().from("items").select("proof_spec, artwork_status").eq("id", it.id).maybeSingle();
                              if (freshItem) setItems(prev => prev.map(x => x.id === it.id ? { ...x, proof_spec: freshItem.proof_spec, artwork_status: freshItem.artwork_status } : x));
                            } catch (e) { failed("Could not rebuild the proof PDF", e); }
                          }}
                          style={{ ...ghostBtn, marginTop: 8, borderColor: T.amber, color: T.amber }}>Rebuild the PDF</button>
                      </div>
                    )}
                    {tip(<>Drop art below: each file's type is guessed and can be changed on its label. A mockup unlocks <b style={{ color: T.text }}>Make the proof</b> — the editor clients approve and vendors print from. The proof itself is a card below: it is drawn from the current art whenever anyone opens it, so it can never be out of date.</>)}
                    {files.length === 0 && !pend.length && !proofByItem[it.id] ? (
                      <div style={{ fontSize: 13, color: T.faint, padding: "16px 0" }}>No files on this item yet.</div>
                    ) : (
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(88px, 1fr))", gap: 10 }}>
                        {proofByItem[it.id] && (() => {
                          const pv = proofByItem[it.id];
                          const approved = pv.state === "approved" || it.artwork_status === "approved";
                          const proofFile = files.find((f: any) => f.stage === "proof");
                          return (
                            <a key={`proof-${pv.id}`} href={`/api/proof/${pv.id}/pdf`} target="_blank" rel="noreferrer" title={`Proof v${pv.version}`}
                              style={{ textDecoration: "none", position: "relative", display: "block" }}>
                              <button title="Download the proof"
                                onClick={e => { e.preventDefault(); e.stopPropagation(); window.location.href = `/api/proof/${pv.id}/pdf?download=1`; }}
                                style={{ position: "absolute", top: 4, left: 4, zIndex: 1, width: 20, height: 20, borderRadius: 999, border: "none", background: "rgba(10,10,10,0.6)", color: "#fff", fontSize: 11, lineHeight: "20px", textAlign: "center", padding: 0, cursor: "pointer" }}>⬇</button>
                              <div style={{ aspectRatio: "1 / 1", background: "#fff", borderRadius: 8, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", border: `1px solid ${approved ? T.green + "66" : T.border}` }}>
                                {/* Show the art the proof is about. A stored PDF
                                    (older proofs) previews itself; a fresh one has
                                    no file yet, so the version's own mockup stands
                                    in rather than a blank page icon. */}
                                {(() => {
                                  const thumbId = proofFile?.drive_file_id || pv.mockup_drive_file_id
                                    || files.find((f: any) => f.stage === "mockup")?.drive_file_id;
                                  return thumbId
                                    ? <img src={thumbSrc(thumbId)} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                                    : <span style={{ fontSize: 22 }}>📄</span>;
                                })()}
                              </div>
                              <div style={{ fontSize: 10, color: T.muted, marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Proof v{pv.version}</div>
                              <div style={{ fontSize: 8.5, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", color: approved ? T.green : T.faint }}>PROOF{approved ? " ✓" : ""}</div>
                            </a>
                          );
                        })()}
                        {files.filter((f: any) => !(proofByItem[it.id] && f.stage === "proof")).map((f: any) => {
                          const ap = f.approval === "approved" ? T.green : f.approval === "revision_requested" ? T.amber : T.faint;
                          const retaggable = ["client_art", "vector", "mockup", "print_ready"].includes(f.stage);
                          return (
                            <div key={f.drive_file_id + f.file_name} style={{ position: "relative" }}>
                            <a href={thumbSrc(f.drive_file_id, true)} target="_blank" rel="noreferrer" title={f.file_name} style={{ textDecoration: "none", position: "relative", display: "block" }}>
                              <button title="Delete file" onClick={e => { e.preventDefault(); e.stopPropagation(); deleteFile(it, f); }}
                                style={{ position: "absolute", top: 4, right: 4, zIndex: 1, width: 20, height: 20, borderRadius: 999, border: "none", background: "rgba(10,10,10,0.6)", color: "#fff", fontSize: 11, lineHeight: "20px", textAlign: "center", padding: 0, cursor: "pointer" }}>✕</button>
                              {/* button (an <a> can't nest in the tile's <a>) — dl=1 serves the
                                  full file with attachment disposition, so navigation stays put */}
                              <button title={`Download ${f.file_name}`}
                                onClick={e => { e.preventDefault(); e.stopPropagation(); window.location.href = `/api/files/thumbnail?id=${f.drive_file_id}&dl=1`; }}
                                style={{ position: "absolute", top: 4, left: 4, zIndex: 1, width: 20, height: 20, borderRadius: 999, border: "none", background: "rgba(10,10,10,0.6)", color: "#fff", fontSize: 11, lineHeight: "20px", textAlign: "center", padding: 0, cursor: "pointer" }}>⬇</button>
                              <div style={{ aspectRatio: "1 / 1", background: "#fff", borderRadius: 8, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", border: `1px solid ${T.border}`, position: "relative" }}>
                                {/* No preview anywhere (Drive none, no embedded one): the
                                    file type shows through instead of a broken image. */}
                                <span style={{ position: "absolute", fontFamily: mono, fontSize: 13, fontWeight: 800, color: "#9a9a9a", textTransform: "uppercase" }}>{(/\.([a-z0-9]{2,5})$/i.exec(f.file_name || "")?.[1]) || "file"}</span>
                                <img src={thumbSrc(f.drive_file_id)} alt="" loading="lazy" onError={e => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }}
                                  style={{ position: "relative", width: "100%", height: "100%", objectFit: "contain", background: "#fff" }} />
                              </div>
                              <div style={{ fontSize: 10, color: T.muted, marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.file_name}</div>
                            </a>
                            {/* The stage label IS the control (dotted = click to
                                edit): fix a wrong guess from the drop. Proofs
                                keep theirs (approval + the frozen-proof rule). */}
                            {retaggable ? (
                              <select value={f.stage} onChange={e => retagFile(it, f, e.target.value)} title="Change the file type"
                                style={{ appearance: "none", WebkitAppearance: "none", background: "none", border: "none", borderBottom: "1px dotted currentColor", borderRadius: 0, padding: 0, cursor: "pointer", fontFamily: font, fontSize: 8.5, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", color: ap, outline: "none", maxWidth: "100%" }}>
                                <option value="mockup">Mockup</option>
                                <option value="print_ready">Print ready</option>
                                <option value="vector">Vector</option>
                                <option value="client_art">Client art</option>
                              </select>
                            ) : (
                              <div style={{ fontSize: 8.5, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", color: ap }}>{(f.stage || "").replace(/_/g, " ")}{f.approval === "approved" ? " ✓" : ""}</div>
                            )}
                            </div>
                          );
                        })}
                        {pend.map(u => (
                          <div key={u.key} title={u.error ? `${u.name}: ${u.error}` : u.name}>
                            <div style={{ aspectRatio: "1 / 1", borderRadius: 8, border: `1px ${u.error ? "solid" : "dashed"} ${u.error ? T.red : T.border}`, background: T.surface,
                              display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6, padding: 8, position: "relative" }}>
                              {u.error ? (
                                <>
                                  <span style={{ fontSize: 11, fontWeight: 800, color: T.red }}>Failed</span>
                                  <button onClick={() => setPendingUp(m => ({ ...m, [it.id]: (m[it.id] || []).filter(x => x.key !== u.key) }))}
                                    style={{ ...ghostBtn, padding: "2px 8px", fontSize: 10 }}>Dismiss</button>
                                </>
                              ) : (
                                <>
                                  <span style={{ fontFamily: mono, fontSize: 15, fontWeight: 800, color: T.text }}>{u.pct == null ? "…" : `${u.pct}%`}</span>
                                  <span style={{ fontSize: 9.5, color: T.muted }}>{u.pct == null ? "Waiting" : u.pct >= 100 ? "Saving" : "Uploading"}</span>
                                  <div style={{ position: "absolute", left: 8, right: 8, bottom: 8, height: 3, borderRadius: 2, background: T.border }}>
                                    <div style={{ width: `${u.pct || 0}%`, height: "100%", borderRadius: 2, background: T.text, transition: "width 200ms" }} />
                                  </div>
                                </>
                              )}
                            </div>
                            <div style={{ fontSize: 10, color: T.muted, marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.name}</div>
                            <div style={{ fontSize: 8.5, fontWeight: 800, letterSpacing: "0.05em", textTransform: "uppercase", color: u.error ? T.red : T.faint }}>{u.stage.replace(/_/g, " ")}</div>
                          </div>
                        ))}
                      </div>
                    )}
                    {/* upload — drop zone; the type is guessed per file
                        (guessStage) and fixed on the tile's label */}
                    {(() => {
                      const busy = !!uploadingItem;
                      const over = artDragOver === it.id;
                      return (
                        <label
                          style={{ display: "block", marginTop: 16, padding: "18px 14px", borderRadius: 10, textAlign: "center", cursor: busy ? "default" : "pointer",
                            border: `1.5px dashed ${over ? T.accent : T.border}`, background: over ? `${T.accent}12` : "transparent", transition: "border-color 120ms, background 120ms" }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: busy ? T.muted : T.text }}>
                            {busy && uploadingItem === it.id
                              ? (uploadProg && uploadProg.total > 1 ? `Uploading ${Math.min(uploadProg.done + 1, uploadProg.total)} of ${uploadProg.total}…` : "Uploading…")
                              : over ? "Drop to upload" : "Drop art files here, or click to choose"}
                          </div>
                          <div style={{ fontSize: 11, color: T.muted, marginTop: 4 }}>PSD/TIFF → print ready · AI/EPS/SVG/PDF → vector · images → mockup or client art. Wrong type? Click the label under the file.</div>
                          <input type="file" multiple style={{ display: "none" }} disabled={busy}
                            onChange={e => { const fl = Array.from(e.target.files || []); e.currentTarget.value = ""; uploadMany(it, fl); }} />
                        </label>
                      );
                    })()}
                    {/* The proof lives in one place now: the line and button at
                        the top of this tab, and the proof card in the strip.
                        The old row below repeated both (Jon: two buttons). */}
                    <div style={{ fontSize: 11, color: T.muted, marginTop: 12 }}>Files open full-size in a new tab. Proofs are sent from the Client section and the client approves in their hub. If they okay it verbally, use Mark approved on the proof line.</div>
                  </div>
                );
              })()}
              <div style={{ fontSize: 11, color: T.muted, marginTop: 16, paddingTop: 12, borderTop: `1px solid ${T.border}55` }}>Flip between items with the rail, ‹ › or ← →.</div>
            </div>
            </div>
          </div>
        </div>
      )}

      {/* ── client transaction modal (send quote/proofs · send invoice · record payment) ── */}
      {clientAction && (
        <div onClick={e => { if (e.target === e.currentTarget && !actBusy) setClientAction(null); }}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 320, display: "flex", alignItems: "center", justifyContent: "center", padding: 18 }}>
          <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, width: "100%", maxWidth: 420, padding: "20px 22px" }}>
            <div style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em", marginBottom: 14 }}>
              {clientAction === "quote" ? (job.quote_approved ? "Send proofs" : "Send quote & proofs") : clientAction === "invoice" ? (invNum && Math.abs(toInvoice) > 0.01 ? "Send revised invoice" : "Send invoice") : "Record payment"}
            </div>
            {clientAction === "invoice" && invNum && Math.abs(toInvoice) > 0.01 && (
              <div style={{ fontSize: 12.5, color: T.muted, lineHeight: 1.5, marginBottom: 12, padding: "9px 12px", background: `${T.amber}12`, border: `1px solid ${T.amber}44`, borderRadius: 8 }}>
                Updates QB invoice <b>#{invNum}</b> in place ({fmtMoney(invoicedSub)} → {fmtMoney(billedTotal)} pre-tax; QB recalculates tax), then emails the revised invoice. Same invoice number, same pay link.
              </div>
            )}
            {clientAction === "payment" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ fontSize: 12.5, color: T.muted }}>Balance due: <span style={{ fontFamily: mono, fontWeight: 800, color: T.text }}>{fmtMoney(Math.max(0, (invoiced || orderTotal) - paid))}</span>{invoiced ? <span style={{ color: T.faint }}> (incl. tax)</span> : null}</div>
                <select value={payForm.type} onChange={e => setPayForm(f => ({ ...f, type: e.target.value }))} style={field}>
                  <option value="full_payment">Full payment</option>
                  <option value="deposit">Deposit</option>
                  <option value="balance">Balance</option>
                </select>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <span style={{ fontSize: 13, color: T.faint }}>$</span>
                  <input value={payForm.amount} onChange={e => setPayForm(f => ({ ...f, amount: e.target.value }))} placeholder="Amount" inputMode="decimal" style={field} />
                </div>
                <input type="date" value={payForm.paid_date} onChange={e => setPayForm(f => ({ ...f, paid_date: e.target.value }))} style={field} />
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ ...lbl, marginBottom: 4 }}>Recipients</div>
                {flatContacts.length === 0 ? <div style={{ fontSize: 13, color: T.faint }}>No contacts with an email on this job.</div> :
                  flatContacts.map((c: any) => (
                    <label key={c.email} style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 13, color: T.text, padding: "4px 0" }}>
                      <input type="checkbox" checked={!!recips[c.email]} onChange={() => setRecips(r => ({ ...r, [c.email]: !r[c.email] }))} style={{ accentColor: T.accent }} />
                      <span>{c.name || c.email}<span style={{ color: T.faint }}> · {c.email}{c.role_on_job ? " · " + c.role_on_job : ""}</span></span>
                    </label>
                  ))}
                {manualEmails.map(m => (
                  <label key={m} style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 13, color: T.text, padding: "4px 0" }}>
                    <input type="checkbox" checked onChange={() => setManualEmails(x => x.filter(e => e !== m))} style={{ accentColor: T.accent }} />
                    <span>{m}<span style={{ color: T.faint }}> · added</span></span>
                  </label>
                ))}
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  <input value={manualInput} onChange={e => setManualInput(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addManualEmail(); } }}
                    placeholder="Add another email…" type="email"
                    style={{ flex: 1, padding: "8px 11px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.text, fontSize: 13, fontFamily: font, outline: "none" }} />
                  <button onClick={addManualEmail} disabled={!manualInput.trim()} style={{ ...ghostBtn, opacity: manualInput.trim() ? 1 : 0.5 }}>Add</button>
                </div>
              </div>
            )}
            {actErr && <div style={{ color: T.red, fontSize: 12, marginTop: 10 }}>{actErr}</div>}
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button disabled={actBusy} onClick={() => { clientAction === "payment" ? doRecordPayment() : clientAction === "invoice" ? doSendInvoice() : doSendQuote(); }}
                style={{ ...actBtn, opacity: actBusy ? 0.6 : 1 }}>{actBusy ? "Working…" : clientAction === "payment" ? "Record payment" : "Send"}</button>
              <button disabled={actBusy} onClick={() => setClientAction(null)} style={ghostBtn}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* ── PO send modal (per vendor) ── */}
      {poVendor && (() => {
        const cl = (decFor(poVendor)?.contacts_list || []).filter((c: any) => c.email);
        return (
          <div onClick={e => { if (e.target === e.currentTarget && !actBusy) setPoVendor(null); }}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 320, display: "flex", alignItems: "center", justifyContent: "center", padding: 18 }}>
            <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, width: "100%", maxWidth: 420, padding: "20px 22px" }}>
              <div style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em", marginBottom: 14 }}>Send PO · {poVendor}</div>
              <div style={{ display: "flex", gap: 10, marginBottom: 12, flexWrap: "wrap" }}>
                <label style={{ flex: "1 1 150px" }}>
                  <span style={{ ...lbl, display: "block", marginBottom: 5 }}>Ship date (required)</span>
                  <input type="date" value={poShipDate} onChange={e => setPoShipDate(e.target.value)} style={field} />
                </label>
                <label style={{ flex: "1 1 150px" }}>
                  <span style={{ ...lbl, display: "block", marginBottom: 5 }}>Ship method</span>
                  <select value={poMethod} onChange={e => setPoMethod(e.target.value)} style={field}>
                    <option value="">— select —</option>
                    {SHIP_METHODS.map((m: string) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </label>
              </div>
              <div style={{ ...lbl, marginBottom: 4 }}>Recipients</div>
              {cl.length === 0 ? (
                <div style={{ fontSize: 13, color: T.muted }}>No contacts on this decorator. Type an address below, or add contacts on the Decorators page.</div>
              ) : cl.map((c: any) => (
                <label key={c.email} style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 13, color: T.text, padding: "4px 0" }}>
                  <input type="checkbox" checked={!!recips[c.email]} onChange={() => setRecips(r => ({ ...r, [c.email]: !r[c.email] }))} style={{ accentColor: T.accent }} />
                  <span>{c.name || c.email}<span style={{ color: T.faint }}> · {c.email}{c.role ? " · " + c.role : ""}</span></span>
                </label>
              ))}
              {manualEmails.map(m => (
                <label key={m} style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 13, color: T.text, padding: "4px 0" }}>
                  <input type="checkbox" checked onChange={() => setManualEmails(x => x.filter(e => e !== m))} style={{ accentColor: T.accent }} />
                  <span>{m}<span style={{ color: T.faint }}> · added</span></span>
                </label>
              ))}
              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                <input value={manualInput} onChange={e => setManualInput(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addManualEmail(); } }}
                  placeholder="Add another email…" type="email"
                  style={{ flex: 1, padding: "8px 11px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.text, fontSize: 13, fontFamily: font, outline: "none" }} />
                <button onClick={addManualEmail} disabled={!manualInput.trim()} style={{ ...ghostBtn, opacity: manualInput.trim() ? 1 : 0.5 }}>Add</button>
              </div>
              {(() => {
                // Proof-less warning (HPD-2607-032: PO went out with only PSD +
                // mockup in the folders). Soft nudge, not a gate — some runs
                // legitimately skip proofs, but never silently. An item with no
                // spec but a baked proof PDF (reorder copies) is NOT proof-less:
                // the folder the vendor gets already holds that PDF.
                const noProof = (vendorGroups[poVendor] || []).filter((it: any) =>
                  needsProof(it) && !it.proof_spec && !(filesByItem[it.id] || []).some((f: any) => f.stage === "proof"));
                return noProof.length > 0 ? (
                  <div style={{ fontSize: 12.5, color: T.amber, marginTop: 10 }}>
                    No proofs drafted for {noProof.length === (vendorGroups[poVendor] || []).length ? "these items" : noProof.map((x: any) => x.name).join(", ")} — the vendor folder will only have art files.
                  </div>
                ) : null;
              })()}
              {actErr && <div style={{ color: T.red, fontSize: 12, marginTop: 10 }}>{actErr}</div>}
              <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
                {(() => {
                  const noRecipient = cl.filter((c: any) => c.email && recips[c.email]).length === 0 && manualEmails.length === 0 && !manualInput.trim();
                  return (
                    <button disabled={actBusy || noRecipient} onClick={doSendPO}
                      style={{ ...actBtn, opacity: actBusy || noRecipient ? 0.6 : 1 }}>{actBusy ? "Sending…" : "Send PO"}</button>
                  );
                })()}
                <button disabled={actBusy} onClick={() => setPoVendor(null)} style={ghostBtn}>Cancel</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── add product modal (minimal manual entry) ── */}
      {addOpen && (
        <div onClick={e => { if (e.target === e.currentTarget && !actBusy) setAddOpen(false); }}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 320, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "24px 14px", overflowY: "auto" }}>
          <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, width: "100%", maxWidth: 460, padding: "20px 22px" }}>
            <div style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em", marginBottom: 14 }}>Add product</div>
            {/* catalog sources — the classic pickers */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 14 }}>
              {PICKER_SOURCES.map(([k, label, bg, color]) => (
                <button key={k} onClick={() => { setAddOpen(false); setAssignTargetId(null); setPickerSrc(k); }}
                  style={{ padding: "11px 10px", borderRadius: 9, border: bg ? "none" : `1px solid ${T.border}`, background: bg || T.surface, color: color || T.text, fontSize: 12.5, fontWeight: 800, cursor: "pointer", fontFamily: font }}>
                  {label}{k === "fav" && favorites.length > 0 ? ` · ${favorites.length}` : ""}
                </button>
              ))}
            </div>
            <div style={{ ...lbl, marginBottom: 10 }}>Or quick manual entry</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <input value={newProd.name} onChange={e => setNewProd(p => ({ ...p, name: e.target.value }))} placeholder="Product name" style={field} />
              <div style={{ display: "flex", gap: 10 }}>
                <select value={newProd.garment_type} onChange={e => setNewProd(p => ({ ...p, garment_type: e.target.value }))} style={{ ...field, flex: 1 }}>
                  {ADD_GARMENTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <div style={{ display: "flex", alignItems: "center", gap: 3, flex: 1 }}>
                  <span style={{ fontSize: 13, color: T.faint }}>$</span>
                  <input value={newProd.cost} onChange={e => setNewProd(p => ({ ...p, cost: e.target.value }))} placeholder="blank cost/unit" inputMode="decimal" style={field} />
                </div>
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <input value={newProd.blank_vendor} onChange={e => setNewProd(p => ({ ...p, blank_vendor: e.target.value }))} placeholder="Blank (e.g. Next Level 6210)" style={{ ...field, flex: 1 }} />
                <input value={newProd.blank_sku} onChange={e => setNewProd(p => ({ ...p, blank_sku: e.target.value }))} placeholder="Color" style={{ ...field, flex: 1 }} />
              </div>
              <div>
                <div style={{ ...lbl, marginBottom: 6 }}>Sizes &amp; quantities</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {ADD_SIZES.map(sz => (
                    <label key={sz} style={{ display: "flex", flexDirection: "column", gap: 3, alignItems: "center" }}>
                      <span style={{ fontSize: 10, fontWeight: 800, color: T.faint, fontFamily: mono }}>{sz}</span>
                      <input value={newProd.qtys[sz] || ""} onChange={e => setNewProd(p => ({ ...p, qtys: { ...p.qtys, [sz]: e.target.value } }))} placeholder="0" inputMode="numeric"
                        style={{ width: 48, textAlign: "center", padding: "7px 4px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.text, fontSize: 13, fontWeight: 700, fontFamily: mono, outline: "none" }} />
                    </label>
                  ))}
                </div>
              </div>
            </div>
            {actErr && <div style={{ color: T.red, fontSize: 12, marginTop: 10 }}>{actErr}</div>}
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button disabled={actBusy} onClick={createProduct} style={{ ...actBtn, opacity: actBusy ? 0.6 : 1 }}>{actBusy ? "Adding…" : "Add product"}</button>
              <button disabled={actBusy} onClick={() => setAddOpen(false)} style={ghostBtn}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* ── job details editor ── */}
      {detailsOpen && (
        <div onClick={e => { if (e.target === e.currentTarget) setDetailsOpen(false); }}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 320, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "24px 14px", overflowY: "auto" }}>
          <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, width: "100%", maxWidth: 460, padding: "20px 22px" }}>
            <div style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em", marginBottom: 14 }}>Job details</div>
            {/* client — display + change/create (classic swap semantics) */}
            <div style={{ marginBottom: 12, padding: "10px 12px", background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ ...lbl }}>Client</span>
                <span style={{ fontSize: 13.5, fontWeight: 800, flex: 1 }}>{job?.clients?.name || "No client"}</span>
                <button onClick={() => setClientPick(p => !p)} style={{ background: "none", border: `1px solid ${T.border}`, color: T.muted, fontSize: 11, fontWeight: 700, padding: "4px 11px", borderRadius: 999, cursor: "pointer", fontFamily: font }}>{clientPick ? "Cancel" : "Change"}</button>
              </div>
              {clientPick && (
                <div style={{ marginTop: 10 }}>
                  <input autoFocus value={clientQuery} onChange={e => setClientQuery(e.target.value)} placeholder="Search clients…" style={{ ...field, marginBottom: 6 }} />
                  <div style={{ maxHeight: 180, overflowY: "auto", border: `1px solid ${T.border}`, borderRadius: 8 }}>
                    {clientList.filter((c: any) => !clientQuery.trim() || (c.name || "").toLowerCase().includes(clientQuery.trim().toLowerCase())).slice(0, 30).map((c: any) => (
                      <button key={c.id} disabled={clientBusy} onClick={() => assignClient(c.id, c.name)}
                        style={{ display: "block", width: "100%", textAlign: "left", padding: "8px 11px", background: c.id === job.client_id ? T.card : "none", border: "none", borderBottom: `1px solid ${T.border}44`, cursor: "pointer", fontFamily: font, fontSize: 12.5, fontWeight: 600, color: T.text }}>
                        {c.name}{c.id === job.client_id ? "  · current" : ""}
                      </button>
                    ))}
                    {clientQuery.trim() && !clientList.some((c: any) => (c.name || "").toLowerCase() === clientQuery.trim().toLowerCase()) && (() => {
                      const alike = similarClients(clientQuery, clientList as any[], job.client_id);
                      return (
                        <>
                          {alike.length > 0 && (
                            <div style={{ margin: "6px 4px 2px", padding: "7px 10px", borderLeft: `3px solid ${T.amber}`, background: T.surface, borderRadius: 6, fontSize: 11.5, color: T.muted }}>
                              <span style={{ fontWeight: 800, color: T.amber, textTransform: "uppercase", letterSpacing: "0.06em", fontSize: 10 }}>Looks like</span>{" "}
                              {alike.slice(0, 3).map((c: any) => <button key={c.id} disabled={clientBusy} onClick={() => assignClient(c.id, c.name)} style={{ background: "none", border: "none", color: T.text, fontWeight: 700, cursor: "pointer", fontFamily: font, fontSize: 12, padding: "0 4px", textDecoration: "underline" }}>{c.name}</button>)}
                              — pick it, or create a second one on purpose.
                            </div>
                          )}
                          <button disabled={clientBusy} onClick={() => createNewClient(clientQuery)}
                            style={{ display: "block", width: "100%", textAlign: "left", padding: "8px 11px", background: "none", border: "none", cursor: "pointer", fontFamily: font, fontSize: 12.5, fontWeight: 700, color: alike.length ? T.muted : T.accent }}>
                            + {alike.length ? "Create anyway" : "Create"} &ldquo;{clientQuery.trim()}&rdquo;
                          </button>
                        </>
                      );
                    })()}
                  </div>
                  <div style={{ fontSize: 10.5, color: T.faint, marginTop: 6 }}>Reassigning swaps contacts, delivery address, and payment terms to the new client.</div>
                </div>
              )}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <label><span style={{ ...lbl, display: "block", marginBottom: 5 }}>Project name</span>
                <input key={"jt:" + job.title} defaultValue={job.title || ""} onBlur={e => { const v = e.target.value.trim(); if (!v || v === job.title) return; saveJobCol("title", v); fetch("/api/drive/rename", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entity: "job", id: job.id, name: v }) }).catch(() => {}); }} style={field} /></label>
              <label><span style={{ ...lbl, display: "block", marginBottom: 5 }}>Requested in-hands date</span>
                <input type="date" key={"jd:" + (job.target_ship_date || "")} defaultValue={job.target_ship_date || ""} onChange={e => { const v = e.target.value || null; saveJobCol("target_ship_date", v); if (v) saveJobCol("priority", calculatePriority(v)); }} style={field} /></label>
              <label><span style={{ ...lbl, display: "block", marginBottom: 5 }}>Client PO #</span>
                <input key={"jp:" + (tm.client_po_number || "")} defaultValue={tm.client_po_number || ""} onBlur={e => saveTypeMeta({ client_po_number: e.target.value.trim() || null })} style={field} /></label>
              <label><span style={{ ...lbl, display: "block", marginBottom: 5 }}>Project notes</span>
                <textarea key={"jn:" + (job.notes || "")} defaultValue={job.notes || ""} onBlur={e => saveJobCol("notes", e.target.value.trim() || null)} rows={2} style={{ ...field, resize: "vertical" }} /></label>
              <label><span style={{ ...lbl, display: "block", marginBottom: 5 }}>Shipping notes</span>
                <textarea key={"js:" + (tm.shipping_notes || "")} defaultValue={tm.shipping_notes || ""} onBlur={e => saveTypeMeta({ shipping_notes: e.target.value.trim() || null })} rows={2} style={{ ...field, resize: "vertical" }} /></label>
              <label style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 13, color: T.text }}>
                <input type="checkbox" checked={!!job.is_inventory} onChange={e => saveJobCol("is_inventory", e.target.checked)} style={{ accentColor: T.accent }} />
                Inventory / stock buy (not a client order)
              </label>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 18 }}>
              <button onClick={() => setDetailsOpen(false)} style={actBtn}>Done</button>
            </div>
          </div>
        </div>
      )}

      {/* ── proof editor — classic ProofModal, lifted above the worksheet
          (z 400 > 300). Mount-all-show-one across every proofable item with
          ‹ › flip chrome (same pattern as classic generate-all). Flipping
          also moves the worksheet index behind, so you always exit onto the
          design you were just looking at. ── */}
      {proofItemId && (() => {
        const proofables = items.filter((x: any) => {
          const fs = filesByItem[x.id] || [];
          return x.proof_spec || fs.some((f: any) => f.stage === "mockup" || f.file_name?.toLowerCase().includes("mockup"));
        });
        const list = proofables.some((x: any) => x.id === proofItemId) ? proofables : items.filter((x: any) => x.id === proofItemId);
        const idx = list.findIndex((x: any) => x.id === proofItemId);
        if (idx < 0) return null;
        const flip = (d: number) => {
          const target: any = list[(idx + d + list.length) % list.length];
          setProofItemId(target.id);
          const wi = items.findIndex((x: any) => x.id === target.id);
          if (wi >= 0 && wsIndex !== null) setWsIndex(wi);
        };
        return (
          <div style={{ position: "relative", zIndex: 400 }}>
            {list.map((pItem: any) => {
              const pFiles = filesByItem[pItem.id] || [];
              const mockupFile = pFiles.find((f: any) => f.stage === "mockup") || pFiles.find((f: any) => f.file_name?.toLowerCase().includes("mockup"));
              return (
                <ProofModal
                  key={pItem.id}
                  hidden={pItem.id !== proofItemId}
                  item={pItem}
                  clientName={client}
                  projectTitle={job.title}
                  mockupFile={mockupFile}
                  files={pFiles}
                  costingData={{ ...(job.costing_data || {}), costProds: allAssembled }} /* live overlay — proofs read current costing, not the page-load baseline (Taylor, Jul 28) */
                  initialMode={pItem.id === proofItemId ? proofMode : (pItem.proof_spec ? "preview" : "edit")}
                  onClose={async () => {
                    const id = pItem.id;
                    setProofItemId(null);
                    // Closing the editor may have frozen a new version. Pull it
                    // straight back so the strip shows what you just made,
                    // instead of the previous one until a page reload.
                    try {
                      const sb = createClient();
                      const [{ data: v }, { data: fresh }]: any = await Promise.all([
                        sb.from("proof_versions").select("id, item_id, version, state, approved_at, approval_source, sent_at, mockup_drive_file_id")
                          .eq("item_id", id).is("superseded_at", null).order("version", { ascending: false }).limit(1),
                        sb.from("item_files").select(FILE_COLS).eq("item_id", id).is("superseded_at", null).order("created_at"),
                      ]);
                      if (v?.[0]) setProofByItem(m => ({ ...m, [id]: v[0] }));
                      if (fresh) setFilesByItem(m => ({ ...m, [id]: fresh }));
                      const { data: it2 }: any = await sb.from("items").select("proof_spec, artwork_status").eq("id", id).maybeSingle();
                      if (it2) setItems(prev => prev.map((x: any) => x.id === id ? { ...x, proof_spec: it2.proof_spec, artwork_status: it2.artwork_status } : x));
                    } catch { /* the version is saved either way */ }
                  }}
                  onSaved={reloadAllFiles}
                  onUpdateItem={(id: string, updates: any) => setItems(prev => prev.map((x: any) => x.id === id ? { ...x, ...updates } : x))}
                />
              );
            })}
            {list.length > 1 && (
              <>
                <button onClick={() => flip(-1)} aria-label="Previous proof"
                  style={{ position: "fixed", left: 14, top: "50%", transform: "translateY(-50%)", zIndex: 450, width: 46, height: 46, borderRadius: "50%", border: `1px solid ${T.border}`, background: T.card, color: T.text, fontSize: 22, fontWeight: 700, cursor: "pointer", boxShadow: "0 4px 16px rgba(0,0,0,0.4)", fontFamily: font, lineHeight: 1 }}>‹</button>
                <button onClick={() => flip(1)} aria-label="Next proof"
                  style={{ position: "fixed", right: 14, top: "50%", transform: "translateY(-50%)", zIndex: 450, width: 46, height: 46, borderRadius: "50%", border: `1px solid ${T.border}`, background: T.card, color: T.text, fontSize: 22, fontWeight: 700, cursor: "pointer", boxShadow: "0 4px 16px rgba(0,0,0,0.4)", fontFamily: font, lineHeight: 1 }}>›</button>
                <div style={{ position: "fixed", bottom: 18, left: "50%", transform: "translateX(-50%)", zIndex: 450, background: T.card, border: `1px solid ${T.border}`, borderRadius: 9, padding: "7px 14px", boxShadow: "0 4px 16px rgba(0,0,0,0.4)", display: "flex", alignItems: "baseline", gap: 10, maxWidth: "80vw" }}>
                  <span style={{ fontFamily: mono, fontSize: 12, fontWeight: 800, color: T.text, whiteSpace: "nowrap" }}>{letterOf(proofItemId)} · {idx + 1} / {list.length}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: T.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{(list[idx] as any).name}</span>
                </div>
              </>
            )}
          </div>
        );
      })()}

      {/* ── save-failure toast (house rule: silent saves, VISIBLE failures) ── */}
      {saveErr && (
        <div style={{ position: "fixed", bottom: 22, right: 22, zIndex: 600, background: T.card, border: `1px solid ${T.red}`, borderRadius: 12, padding: "12px 16px", maxWidth: 380, boxShadow: "0 8px 28px rgba(0,0,0,0.45)", display: "flex", gap: 12, alignItems: "flex-start" }}>
          <div style={{ fontSize: 12.5, color: T.red, fontWeight: 700, lineHeight: 1.45, flex: 1 }}>⚠ {saveErr}. Check your connection and retry the edit.</div>
          <button onClick={() => setSaveErr(null)} style={{ background: "none", border: "none", color: T.faint, fontSize: 15, cursor: "pointer", lineHeight: 1, padding: 0 }}>✕</button>
        </div>
      )}

      {/* ── PSD/mockup drop progress toast ── */}
      {psdProcessing && (
        <div style={{ position: "fixed", bottom: 22, left: "50%", transform: "translateX(-50%)", zIndex: 500, background: T.card, border: `1px solid ${psdProcessing.error ? T.red : T.border}`, borderRadius: 12, padding: "13px 18px", maxWidth: 480, boxShadow: "0 8px 28px rgba(0,0,0,0.45)" }}>
          {psdProcessing.error ? (
            <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
              <div style={{ fontSize: 12.5, color: T.red, lineHeight: 1.45, flex: 1 }}>{psdProcessing.error}</div>
              <button onClick={() => setPsdProcessing(null)} style={{ background: "none", border: "none", color: T.faint, fontSize: 15, cursor: "pointer", lineHeight: 1, padding: 0 }}>✕</button>
            </div>
          ) : (
            <div style={{ fontSize: 12.5, color: T.text, fontWeight: 700 }}>⏳ {psdProcessing.status}</div>
          )}
        </div>
      )}

      {/* ── send-time proof bake: hidden ProofModals render + bake to Drive ── */}
      {bakeIds && bakeIds.filter(id => bakeRemainRef.current.has(id)).slice(0, 1).map(id => {
        const pItem = items.find((x: any) => x.id === id); if (!pItem) return null;
        const pFiles = filesByItem[id] || [];
        const mockupFile = pFiles.find((f: any) => f.stage === "mockup") || pFiles.find((f: any) => f.file_name?.toLowerCase().includes("mockup"));
        return (
          <ProofModal key={"bake-" + id} hidden autoBake item={pItem} clientName={client} projectTitle={job.title}
            mockupFile={mockupFile} files={pFiles} costingData={{ ...(job.costing_data || {}), costProds: allAssembled }} /* live overlay — proofs read current costing, not the page-load baseline (Taylor, Jul 28) */ initialMode="preview"
            onClose={() => {}} onSaved={reloadAllFiles} onBaked={handleBaked}
            onUpdateItem={(iid: string, updates: any) => setItems(prev => prev.map((x: any) => x.id === iid ? { ...x, ...updates } : x))} />
        );
      })}
      {bakeIds && (
        <div style={{ position: "fixed", bottom: 22, left: "50%", transform: "translateX(-50%)", zIndex: 500, background: T.card, border: `1px solid ${T.border}`, borderRadius: 12, padding: "13px 18px", boxShadow: "0 8px 28px rgba(0,0,0,0.45)", textAlign: "center" }}>
          <div style={{ fontSize: 12.5, color: T.text, fontWeight: 700 }}>⏳ Preparing proof PDFs… ({bakeIds.length} to go)</div>
          <div style={{ fontSize: 10.5, color: T.muted, marginTop: 3 }}>Keep this page open — each PDF saves as it finishes</div>
        </div>
      )}
      {leaveTarget && (
        <div style={{ position: "fixed", inset: 0, zIndex: 600, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={e => { if (e.target === e.currentTarget) setLeaveTarget(null); }}>
          <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, padding: "22px 24px", maxWidth: 440, fontFamily: font }}>
            <div style={{ fontSize: 15, fontWeight: 900, marginBottom: 8 }}>Proofs are still baking</div>
            <div style={{ fontSize: 13, color: T.muted, lineHeight: 1.5 }}>
              {bakeRemainRef.current.size} PDF{bakeRemainRef.current.size === 1 ? "" : "s"} left. Leave now and the rest stop — this job&rsquo;s Drive links stay incomplete until the next send re-bakes them. Finished ones are already saved.
            </div>
            <div style={{ display: "flex", gap: 9, marginTop: 18, justifyContent: "flex-end" }}>
              <button onClick={() => setLeaveTarget(null)} style={{ background: T.text, color: T.bg, border: "none", borderRadius: 9, padding: "9px 16px", fontSize: 12.5, fontWeight: 800, cursor: "pointer", fontFamily: font }}>Stay and finish</button>
              <button onClick={confirmLeave} style={{ background: "none", color: T.muted, border: `1px solid ${T.border}`, borderRadius: 9, padding: "9px 16px", fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: font }}>Leave anyway</button>
            </div>
          </div>
        </div>
      )}

      {/* ── full size editor (classic EditSizesModal: adult/youth/one-size +
          waist×inseam grid) — z 420 over the worksheet ── */}
      {editSizesFor && (() => {
        const target = items.find((x: any) => x.id === editSizesFor); if (!target) return null;
        return (
          <EditSizesModal zIndex={420}
            item={{ ...target, sizes: sortSizes(Object.keys(target.qtys || {})), qtys: target.qtys || {} }}
            onClose={() => setEditSizesFor(null)}
            onSave={(nextSizes: string[], nextQtys: Record<string, any>) => saveSizesQtys(target, nextSizes, nextQtys)} />
        );
      })()}

      {repOrderOpen && (
        <BlankRepOrderModal jobId={job.id} jobNumber={job.job_number} clientName={client} invoiceNumber={job.qb_invoice_number || null} senderName={null}
          items={items.filter((it: any) => selectedIds.has(it.id)).map((it: any) => ({
            itemId: it.id, letter: letterOf(it.id), name: it.name, style: it.blank_vendor || null, color: it.blank_sku || null,
            supplier: it.blank_supplier || null, qtys: it.qtys || {},
          }))}
          decoratorIds={Array.from(new Set(items.filter((it: any) => selectedIds.has(it.id)).map((it: any) => it.decorator_assignments?.[0]?.decorator_id).filter(Boolean)))}
          onClose={() => setRepOrderOpen(false)}
          onSent={() => { setRepOrderOpen(false); setSelectedIds(new Set()); loadBlankRepOrders(createClient(), job.id).then(setRepOrders).catch(() => {}); }}
          onError={failed} />
      )}
      {/* ── cost request modals (shared with classic) ── */}
      {rfqOpen && (
        <RfqModal job={job} costProds={allAssembled} decoratorRecords={decoratorRecords}
          onClose={() => setRfqOpen(false)}
          onSent={(entry: any) => { const meta = { ...(job.type_meta || {}), rfq_history: [...(job.type_meta?.rfq_history || []), entry] }; setJob((j: any) => ({ ...j, type_meta: meta })); logJobActivity(job.id, `Quote request sent to ${entry.vendor}`); }} />
      )}
      <ItemWorkOrders open={artReqOpen} onClose={() => { setArtReqOpen(false); setArtReqWo(null); }} job={job} openWoId={artReqWo} />
      {moveItem && (
        <MoveItemDialog itemId={moveItem.id} itemName={moveItem.name} open={true} mode={moveItem.mode}
          onClose={() => setMoveItem(null)}
          onMoved={(result: any) => {
            if (moveItem.mode === "move") setItems(prev => prev.filter((x: any) => x.id !== moveItem.id));
            setMoveItem(null); setWsIndex(null);
            if (result?.to?.id && typeof window !== "undefined") window.location.href = `/jobs/${result.to.id}?v2=1`;
          }} />
      )}

      {/* ── invoice variance review (reconcile-at-ship / QB heal) ── */}
      {showVariance && (
        <InvoiceVarianceReviewModal jobId={job.id} shippingRoute={job.shipping_route} jobTitle={job.title} clientName={client}
          provider={!job.qb_invoice_id && (job.type_meta as any)?.stripe_invoice_number ? "stripe" : "quickbooks"}
          onClose={() => setShowVariance(false)}
          onApproved={(mode) => {
            logJobActivity(job.id, mode === "as_billed"
              ? "Invoice finalized as billed — actual qtys reviewed, no revision sent (short absorbed / overage waived)"
              : "QB invoice updated with actual qtys — send the revised invoice from Send Invoice");
            setShowVariance(false); refetchTypeMeta(); recalcPhase();
          }} />
      )}

      {/* ── QB customer chooser (ambiguous invoice push → pick/create/unlink) ── */}
      <QBCustomerChooser open={chooserOpen} mode="push" clientId={job.client_id} searchedName={client}
        candidates={chooserCandidates} current={undefined} busy={actBusy} onAction={handleChooserAction} onClose={() => setChooserOpen(false)} />

      {/* ── catalog picker overlay (classic pickers; z 340 > worksheet 300) ── */}
      {pickerSrc && (() => {
        const target = assignTargetId ? items.find((x: any) => x.id === assignTargetId) : null;
        const assignName = target?.name || "";
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 340, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
            onClick={closePicker}>
            <div onClick={e => e.stopPropagation()} style={{ width: "95vw", maxWidth: pickerSrc === "src" ? 440 : 1000, maxHeight: "90vh", display: "flex", flexDirection: "column" }}>
              <div style={{ marginBottom: 8, display: "flex", gap: 8, alignItems: "center" }}>
                <button onClick={() => { if (pickerSrc === "src") closePicker(); else setPickerSrc("src"); }}
                  style={{ background: T.text, border: "none", borderRadius: 6, color: "#0a0a0a", fontSize: 12, fontWeight: 600, padding: "6px 14px", cursor: "pointer", fontFamily: font }}>
                  ← {pickerSrc === "src" ? "Close" : "Sources"}
                </button>
                {target && <span style={{ fontSize: 11, color: T.amber, fontWeight: 600 }}>Assigning blank to {assignName}</span>}
              </div>
              {pickerSrc === "src" && (
                <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, padding: "18px 20px" }}>
                  <div style={{ fontSize: 15, fontWeight: 900, textTransform: "uppercase", marginBottom: 12 }}>{target ? "Pick a blank source" : "Add from catalog"}</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    {PICKER_SOURCES.map(([k, label, bg, color]) => (
                      <button key={k} onClick={() => setPickerSrc(k)}
                        style={{ padding: "12px 10px", borderRadius: 9, border: bg ? "none" : `1px solid ${T.border}`, background: bg || T.surface, color: color || T.text, fontSize: 12.5, fontWeight: 800, cursor: "pointer", fontFamily: font }}>
                        {label}{k === "fav" && favorites.length > 0 ? ` · ${favorites.length}` : ""}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {pickerSrc === "ss" && <SSPicker onAdd={handlePickerAdd} onClose={closePicker} isFav={isFav} toggleFav={toggleFav} assignMode={!!target} defaultItemName={assignName} />}
              {pickerSrc === "as" && <ASColourPicker onAdd={handlePickerAdd} onClose={closePicker} isFav={isFav} toggleFav={toggleFav} assignMode={!!target} defaultItemName={assignName} />}
              {pickerSrc === "la" && <LAApparelPicker onAdd={handlePickerAdd} onClose={closePicker} isFav={isFav} toggleFav={toggleFav} assignMode={!!target} defaultItemName={assignName} />}
              {pickerSrc === "cc" && <CottonCollectivePicker onAdd={handlePickerAdd} onClose={closePicker} assignMode={!!target} defaultItemName={assignName} />}
              {pickerSrc === "fav" && <FavoritesPicker favorites={favorites} setFavorites={setFavorites} onAdd={handlePickerAdd} onClose={closePicker} toggleFav={toggleFav} assignMode={!!target} defaultItemName={assignName} />}
              {pickerSrc === "other" && <OtherPicker onAdd={handlePickerAdd} onClose={closePicker} assignMode={!!target} defaultItemName={assignName} />}
            </div>
          </div>
        );
      })()}

      {/* ── send revised proofs modal — contacts + optional note ── */}
      {revisedOpen && (
        <div onClick={e => { if (e.target === e.currentTarget && !revisedBusy) setRevisedOpen(false); }}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 320, display: "flex", alignItems: "center", justifyContent: "center", padding: 18 }}>
          <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 14, width: "100%", maxWidth: 420, padding: "20px 22px" }}>
            <div style={{ fontSize: 16, fontWeight: 900, textTransform: "uppercase", letterSpacing: "-0.01em", marginBottom: 14 }}>Send revised proofs</div>
            <div style={{ ...lbl, marginBottom: 4 }}>Recipients</div>
            {flatContacts.length === 0 ? (
              <div style={{ fontSize: 13, color: T.amber }}>No contacts with an email on this job.</div>
            ) : flatContacts.map((c: any) => (
              <label key={c.email} style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 13, color: T.text, padding: "4px 0" }}>
                <input type="checkbox" checked={!!revisedSel[c.email]} onChange={() => setRevisedSel(r => ({ ...r, [c.email]: !r[c.email] }))} style={{ accentColor: T.accent }} />
                <span>{c.name || c.email}<span style={{ color: T.faint }}> · {c.email}{c.role_on_job ? " · " + c.role_on_job : ""}</span></span>
              </label>
            ))}
            <label style={{ display: "block", marginTop: 12 }}>
              <span style={{ ...lbl, display: "block", marginBottom: 5 }}>Note (optional)</span>
              <textarea value={revisedNote} onChange={e => setRevisedNote(e.target.value)} rows={3} placeholder="Anything the client should know about the revision…" style={{ ...field, resize: "vertical" }} />
            </label>
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button disabled={revisedBusy || !Object.values(revisedSel).some(Boolean)} onClick={sendRevised}
                style={{ ...actBtn, background: T.amber, color: "#fff", opacity: revisedBusy || !Object.values(revisedSel).some(Boolean) ? 0.6 : 1 }}>{revisedBusy ? "Sending…" : "Send"}</button>
              <button disabled={revisedBusy} onClick={() => setRevisedOpen(false)} style={ghostBtn}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const navBtn: React.CSSProperties = { width: 36, height: 36, borderRadius: 999, border: "none", background: "rgba(255,255,255,0.08)", color: T.text, fontSize: 20, lineHeight: 1, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" };

function WsRows({ rows }: { rows: any[] }) {
  return (
    <div>
      {rows.map(([l, v], i) => (
        <div key={l + i} style={{ display: "flex", justifyContent: "space-between", padding: "9px 0", borderBottom: `1px solid ${T.border}44`, fontSize: 13 }}>
          <span style={{ color: l.startsWith("  ") ? T.faint : T.muted, fontFamily: l.startsWith("  ") ? mono : font, paddingLeft: l.startsWith("  ") ? 8 : 0 }}>{l.trim()}</span>
          <span style={{ fontWeight: 700, fontFamily: mono }}>{v}</span>
        </div>
      ))}
    </div>
  );
}
