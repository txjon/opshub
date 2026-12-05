// Release lanes — the lineup decides (Jon, Aug 12 2026). A release is no
// longer born stock-or-preorder; each SLOT carries its lane and release
// behavior derives from the mix:
//
//   brief line  (brief_id, no item_id)        — needs design + a run
//   pipeline    (item_id, line_id "item:…")   — already made/in flight;
//                                               rides for launch timing only
//   re-run      (item_id, line_id "rerun:…")  — past catalog piece; design
//                                               exists (always ready) but the
//                                               cut births a fresh run of it
//
// The cut processes brief + re-run slots; pipeline slots are never re-made.
// A lineup that is ALL pipeline just launches — nothing to cut, no sale close.

import { sortSizes } from "@/lib/theme";

export const isRerunLineId = (lineId?: string | null): boolean =>
  typeof lineId === "string" && lineId.startsWith("rerun:");

// Works on raw DB rows (line_id/item_id) and on the portal payload
// (lineId/itemId) so both sides of the glass share one rule.
type SlotLike = { line_id?: string | null; lineId?: string | null; item_id?: string | null; itemId?: string | null };

export const isRerunSlot = (s: SlotLike): boolean => isRerunLineId(s.line_id ?? s.lineId);

// Product lane (Continuum Phase 5, Aug 24 2026): an un-produced catalog
// product on the lineup — design approved by construction (products are
// born from comp-lineup picks on locked designs), no run yet. The cut/buy
// births its first run, stamping items.product_id.
export const isProductLineId = (lineId?: string | null): boolean =>
  typeof lineId === "string" && lineId.startsWith("product:");
export const productIdOfSlot = (s: SlotLike): string | null => {
  const l = s.line_id ?? s.lineId;
  return isProductLineId(l) ? String(l).slice(8) : null;
};
export const isProductSlot = (s: SlotLike): boolean => isProductLineId(s.line_id ?? s.lineId);

// Card lane (mig 217, Nov 26 2026): a card from the client's board (the line
// sheet) on the lineup. One card can be in several releases. It counts as
// ready when the card is As is; a Change card reads "Art in progress".
// Cut and buy don't take card lines yet (ordering is still the board's
// Create order until Jon's workflow gets there).
export const isCardLineId = (lineId?: string | null): boolean =>
  typeof lineId === "string" && lineId.startsWith("card:");
export const isCardSlot = (s: SlotLike): boolean => isCardLineId(s.line_id ?? s.lineId);

// Open spot (Dec 2026, Jon: "6 t-shirt and 2 hoodie spots" so we see what we
// have and what we need to fill). line_id "open:{uuid}", format = what goes
// there ("Hoodie"), line_notes = an optional note ("the fleece he
// mentioned"). No card, brief or item: a hole in the lineup. Filling it turns
// the same row into a card line (lib/release-slot-ops fillOpenSlot). Like a
// card line, it blocks the cut and the buy.
export const isOpenLineId = (lineId?: string | null): boolean =>
  typeof lineId === "string" && lineId.startsWith("open:");
export const isOpenSlot = (s: SlotLike): boolean => isOpenLineId(s.line_id ?? s.lineId);
// Variant (Dec 2026, Jon: the same jersey with 5 different back numbers). A
// catalog piece made again with a change: line_id "variant:{sourceItemId}:{uuid}"
// (one release may hold many variants of one piece; the one-row-per-item index
// only covers item_id), format = its own name ("Jersey #7"), line_notes = what
// changes. Before the cut item_id is null; the cut/buy copies the source under
// the new name with its art NOT approved (a new proof), then item_id = the born
// item and it rides like any made line.
export const isVariantLineId = (lineId?: string | null): boolean =>
  typeof lineId === "string" && lineId.startsWith("variant:");
export const isVariantSlot = (s: SlotLike): boolean => isVariantLineId(s.line_id ?? s.lineId);
export const variantSourceOf = (s: SlotLike): string | null => {
  const l = s.line_id ?? s.lineId;
  return isVariantLineId(l) ? String(l).split(":")[1] || null : null;
};

// lines the board still owns: cards (they order from the board) and open spots
export const isBoardSlot = (s: SlotLike): boolean => isCardSlot(s) || isOpenSlot(s);

export const isPipelineSlot = (s: SlotLike): boolean =>
  !!(s.item_id ?? s.itemId) && !isRerunSlot(s) && !isVariantSlot(s);

// Does the cut have work to do here? (brief lines or re-runs on the lineup)
export const lineupNeedsCut = (slots: SlotLike[]): boolean =>
  slots.some(s => !isPipelineSlot(s));

// All-pipeline lineup = a launch, not a production release.
export const lineupIsPipelineOnly = (slots: SlotLike[]): boolean =>
  slots.length > 0 && slots.every(isPipelineSlot);

// ── Phase 1 (Aug 18 2026): ONE derivation for units, approval, and line
//    state. The internal board and the hub were each doing their own math —
//    the hub read the linked item's qty while the board summed the slot's
//    entered numbers (the 472-vs-1,412 drift), and the board's approval
//    check still used pre-rework brief states so approved designs rendered
//    "pending". Every release surface AND the cut route derive through
//    these; no surface reimplements a formula. ──────────────────────────

// Brief states that count as an approved design (mig 159 studio states).
export const BRIEF_APPROVED_STATES = ["approved"];
export const briefApproved = (state?: string | null): boolean =>
  BRIEF_APPROVED_STATES.includes(String(state || ""));

export type SizeQty = { size: string; qty: number };

// Size lists come out in garment order (S…3XL, lib/theme SIZE_ORDER), never
// alphanumeric — "M L XL 2XL" read as a scramble (Jon, Sep 17 2026).
const inSizeOrder = (list: SizeQty[]): SizeQty[] => {
  const order = sortSizes(list.map(s => s.size));
  return [...list].sort((a, b) => order.indexOf(a.size) - order.indexOf(b.size));
};

/** Total units across a slot's entered per-size numbers. Integer-only. */
export const sumQtys = (qtys?: Record<string, unknown> | null): number =>
  Object.values(qtys || {}).reduce((a: number, b) => a + (Math.round(Number(b)) || 0), 0);

/** The slot's entered numbers as a size list (zero rows dropped). */
export const enteredSizes = (qtys?: Record<string, unknown> | null): SizeQty[] =>
  inSizeOrder(Object.entries(qtys || {})
    .map(([size, qty]) => ({ size, qty: Math.round(Number(qty)) || 0 }))
    .filter(s => s.qty > 0));

// Item shapes both sides produce: the hub items API sends sizes[]; the
// internal board joins buy_sheet_lines(size, qty_ordered) raw.
export type ItemLike = {
  qty?: number | null;
  sizes?: SizeQty[] | null;
  buy_sheet_lines?: { size: string; qty_ordered: unknown }[] | null;
  pipeline_stage?: string | null;
  received_at_hpd?: string | null;
  forwarded_at?: string | null;
  webstore_entered_at?: string | null;
} | null | undefined;

export const itemRunSizes = (item: ItemLike): SizeQty[] =>
  inSizeOrder(item?.sizes?.length
    ? item.sizes.filter(s => (s.qty || 0) > 0)
    : (item?.buy_sheet_lines || [])
        .map(l => ({ size: l.size, qty: Math.round(Number(l.qty_ordered)) || 0 }))
        .filter(s => s.qty > 0));

/**
 * THE quantity precedence rule. An item is this line's run when the slot is
 * a true pipeline slot, or once the release is cut (the cut re-stamps
 * item_id to the new run — before that, a re-run's item_id points at the
 * PAST run and the entered numbers are the new run's truth).
 */
export const lineUnits = (
  slot: SlotLike & { qtys?: Record<string, unknown> | null },
  item: ItemLike,
  releaseCut: boolean,
): { total: number; sizes: SizeQty[]; source: "item" | "slot" | "sold" | "none" } => {
  const itemIsThisRun = !!(slot.item_id ?? slot.itemId) && (isPipelineSlot(slot) || releaseCut);
  if (itemIsThisRun && item) {
    const sizes = itemRunSizes(item);
    const total = sizes.length ? sizes.reduce((a, s) => a + s.qty, 0) : (Math.round(Number(item.qty)) || 0);
    if (total > 0) return { total, sizes, source: "item" };
  }
  const sizes = enteredSizes(slot.qtys);
  if (sizes.length) return { total: sumQtys(slot.qtys), sizes, source: "slot" };
  // No hand-entered numbers → the sales import is the line's numbers (the
  // multi-buy ledger; a re-run bought off its import read "no numbers yet").
  const sold = enteredSizes((slot as any).sold_qtys);
  if (sold.length) return { total: sumQtys((slot as any).sold_qtys), sizes: sold, source: "sold" };
  return { total: 0, sizes: [], source: "none" };
};

/** Cut gate: every line the cut will birth has entered numbers. */
// Numbers are "in" for a line when the client entered them (qtys) OR the sale
// imported them (sold_qtys — the multi-buy ledger). A re-run bought twice off
// its sales import read "awaiting numbers" forever (FOG Aug 26, Sep 17 2026).
export const releaseNumbersDone = (slots: (SlotLike & { qtys?: Record<string, unknown> | null; sold_qtys?: Record<string, unknown> | null })[]): boolean => {
  // board cards can't cut yet (they order from the board), so a lineup with
  // any is never cut-ready
  if (slots.some(isBoardSlot)) return false;
  const cuttable = slots.filter(s => !isPipelineSlot(s));
  return cuttable.length > 0 && cuttable.every(s => sumQtys(s.qtys) > 0 || sumQtys(s.sold_qtys) > 0);
};

// ── Line state: one truth, two label registers ─────────────────────────
export type LineState =
  | "rerun_ready" | "design_pending" | "design_ready" | "art_in_progress" | "card_passed" | "card_gone" | "open_spot" | "variant"
  | "on_press" | "in_transit" | "landed" | "in_store";

export const lineState = (
  slot: SlotLike,
  item: ItemLike,
  opts: { releaseCut: boolean; briefState?: string | null; cardVerdict?: string | null },
): LineState => {
  if (isOpenSlot(slot)) return "open_spot";
  // a variant before its run: the design is known, its proof comes on the order
  if (isVariantSlot(slot) && !(slot.item_id ?? slot.itemId)) return "variant";
  if (isRerunSlot(slot) && !opts.releaseCut) return "rerun_ready";
  if (isCardSlot(slot) && !(slot.item_id ?? slot.itemId)) {
    // cardVerdict "gone" = the card was dropped or grouped away on the board
    if (opts.cardVerdict === "gone") return "card_gone";
    if (opts.cardVerdict === "pass") return "card_passed";
    return opts.cardVerdict === "asis" ? "design_ready" : "art_in_progress";
  }
  if (!(slot.item_id ?? slot.itemId)) return briefApproved(opts.briefState) ? "design_ready" : "design_pending";
  const it = item || {};
  if (it.webstore_entered_at) return "in_store";
  if (it.received_at_hpd || it.forwarded_at) return "landed";
  if (it.pipeline_stage === "shipped") return "in_transit";
  return "on_press";
};

/** Has this line physically arrived (store or warehouse)? Drives "x/y landed". */
export const lineLanded = (state: LineState): boolean => state === "landed" || state === "in_store";

export type LineTone = "green" | "amber" | "blue" | "purple";
type LineLabel = { label: string; tone: LineTone };

/** internal = ops register; client = hub register. Same states, two voices. */
export const LINE_LABELS: Record<"internal" | "client", Record<LineState, LineLabel>> = {
  internal: {
    rerun_ready: { label: "Run it back ✓", tone: "green" },
    design_pending: { label: "Design pending", tone: "amber" },
    design_ready: { label: "Design ✓", tone: "green" },
    art_in_progress: { label: "Art in progress", tone: "amber" },
    card_passed: { label: "Passed on the board", tone: "amber" },
    card_gone: { label: "Off the board", tone: "amber" },
    open_spot: { label: "Open spot", tone: "amber" },
    variant: { label: "New variant", tone: "green" },
    on_press: { label: "On press", tone: "blue" },
    in_transit: { label: "In transit", tone: "purple" },
    landed: { label: "Landed", tone: "green" },
    in_store: { label: "In store", tone: "green" },
  },
  client: {
    rerun_ready: { label: "Run it back", tone: "green" },
    design_pending: { label: "Design pending", tone: "amber" },
    design_ready: { label: "Design approved", tone: "green" },
    art_in_progress: { label: "Art in progress", tone: "amber" },
    card_passed: { label: "You passed on this", tone: "amber" },
    card_gone: { label: "No longer on the line", tone: "amber" },
    open_spot: { label: "Open spot", tone: "amber" },
    variant: { label: "New variant", tone: "green" },
    on_press: { label: "In production", tone: "blue" },
    in_transit: { label: "On its way", tone: "blue" },
    landed: { label: "Landed", tone: "green" },
    in_store: { label: "In your store", tone: "green" },
  },
};

// ── Phase 4 (Aug 20 2026): THE PRE-ORDER LEDGER. A line is a per-size
//    ledger of three numbers — sold (manual/import), bought (Σ linked buy
//    runs' curves), delivered (Σ received_qtys as buys land). Rolling buys
//    = N jobs per release via items.release_slot_id. Only sold is ever
//    typed by a human. ─────────────────────────────────────────────────

export type BuyItemLike = {
  buy_sheet_lines?: { size: string; qty_ordered: unknown }[] | null;
  received_qtys?: Record<string, unknown> | null;
};

export type Ledger = {
  sizes: string[];                       // union, caller sorts for display
  sold: Record<string, number>;
  bought: Record<string, number>;
  delivered: Record<string, number>;
  totals: { sold: number; bought: number; delivered: number };
};

const n = (v: unknown) => Math.max(0, Math.round(Number(v)) || 0);

export const buildLedger = (
  soldQtys: Record<string, unknown> | null | undefined,
  buyItems: BuyItemLike[],
): Ledger => {
  const sold: Record<string, number> = {};
  for (const [s, v] of Object.entries(soldQtys || {})) if (n(v) > 0) sold[s] = n(v);
  const bought: Record<string, number> = {};
  const delivered: Record<string, number> = {};
  for (const it of buyItems) {
    for (const l of (it.buy_sheet_lines || [])) bought[l.size] = (bought[l.size] || 0) + n(l.qty_ordered);
    for (const [s, v] of Object.entries(it.received_qtys || {})) delivered[s] = (delivered[s] || 0) + n(v);
  }
  const sizes = Array.from(new Set([...Object.keys(sold), ...Object.keys(bought), ...Object.keys(delivered)]));
  const tot = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);
  return { sizes, sold, bought, delivered, totals: { sold: tot(sold), bought: tot(bought), delivered: tot(delivered) } };
};

/** next_buy[size] = max(0, round(sold × (1 + overage%)) − bought). Integer-
 *  only; nearest-rounding verified against the Pre-Order Master sheet — it
 *  reproduces the real 2nd buy exactly where ceil over-suggests by one. */
export const suggestNextBuy = (ledger: Ledger, overagePct: number): Record<string, number> => {
  const pct = Math.max(0, Number(overagePct) || 0);
  const out: Record<string, number> = {};
  for (const s of Object.keys(ledger.sold)) {
    const want = Math.round(ledger.sold[s] * (1 + pct / 100));
    const need = Math.max(0, want - (ledger.bought[s] || 0));
    if (need > 0) out[s] = need;
  }
  return out;
};

/** A line is covered when every sold size has landed at least that many. */
export const lineCovered = (ledger: Ledger): boolean =>
  Object.keys(ledger.sold).every(s => (ledger.delivered[s] || 0) >= ledger.sold[s]);

/** A line is bought when every sold size has at least that many on order —
 *  the buying is done; what's left is waiting on the vendor. */
export const lineBought = (ledger: Ledger): boolean =>
  Object.keys(ledger.sold).every(s => (ledger.bought[s] || 0) >= ledger.sold[s]);

/** Finished = window passed AND every line covered. daysToClose from lib/dates. */
export const releaseFinished = (daysToClose: number | null, ledgers: Ledger[]): boolean =>
  daysToClose != null && daysToClose < 0 && ledgers.length > 0 && ledgers.every(lineCovered);

// ── Slot ledgers + the closed-release move ────────────────────────────
// A slot's runs: attached buys (items.release_slot_id → carried as _buys by
// the caller) plus, for a TRUE pipeline slot, the slot's own item (that item
// IS a run; a re-run's pre-cut item is the past campaign and never counts).
export const slotRuns = (s: any): any[] => {
  const runs = [...(s._buys || [])];
  if (isPipelineSlot(s) && s.items && !runs.some((b: any) => b.id === s.item_id)) {
    runs.push({ id: s.item_id, name: s.items.name, received_qtys: s.items.received_qtys, buy_sheet_lines: s.items.buy_sheet_lines, jobs: null });
  }
  return runs;
};
export const slotLedger = (s: any): Ledger => buildLedger(s.sold_qtys, slotRuns(s));
export const slotHasLedger = (s: any): boolean => slotRuns(s).length > 0 || sumQtys(s.sold_qtys) > 0;

export type ReleaseCoverage = { lines: number; covered: number; boughtOut: number; bought: boolean };
export const releaseCoverage = (slots: any[]): ReleaseCoverage => {
  const ledgered = (slots || []).filter(slotHasLedger);
  const ledgers = ledgered.map(slotLedger);
  return {
    lines: ledgered.length,
    covered: ledgers.filter(l => l.totals.sold > 0 && lineCovered(l)).length,
    boughtOut: ledgers.filter(l => l.totals.sold > 0 && lineBought(l)).length,
    bought: (slots || []).some((s: any) => (s._buys || []).length > 0),
  };
};

// What a CLOSED release needs from us (Sep 17 2026 — The House said
// "Numbers → cut" on a release bought out and waiting on the vendor):
//   nudge_numbers  — a cuttable line still has no numbers (client's move → nudge)
//   cut            — numbers in, nothing bought yet: the one-job cut
//   buy_more       — buys exist but a size is short of orders
//   waiting_vendor — bought out, not all landed: NOT a move, stays off The House
//   mark_done      — every line landed: close it out
//   board_order    — board cards or open spots on the lineup: they order from the board for now
export type ClosedMove = "nudge_numbers" | "cut" | "buy_more" | "waiting_vendor" | "mark_done" | "board_order";
export const closedReleaseMove = (slots: any[]): { move: ClosedMove; coverage: ReleaseCoverage } => {
  const coverage = releaseCoverage(slots);
  if (coverage.bought) {
    if (coverage.lines > 0 && coverage.covered === coverage.lines) return { move: "mark_done", coverage };
    if (coverage.lines > 0 && coverage.boughtOut === coverage.lines) return { move: "waiting_vendor", coverage };
    return { move: "buy_more", coverage };
  }
  if ((slots || []).some(isBoardSlot)) return { move: "board_order", coverage };
  return { move: releaseNumbersDone(slots) ? "cut" : "nudge_numbers", coverage };
};
