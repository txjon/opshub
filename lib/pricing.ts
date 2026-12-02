/**
 * Shared pricing engine — single source of truth for all cost calculations.
 * Used by: CostingTab (client), PO PDF route (server), Quote PDF route (server).
 *
 * All three consumers MUST use these functions to ensure consistent numbers.
 */

export function buildPrintersMap(decorators: any[]): Record<string, any> {
  const map: Record<string, any> = {};
  for (const d of decorators) {
    const key = d.short_code || d.name;
    if (d.pricing_data) {
      map[key] = { ...d.pricing_data, capabilities: d.capabilities || [] };
    } else {
      map[key] = { qtys: [], prices: {}, tagPrices: [], finishing: {}, setup: {}, specialty: {}, capabilities: d.capabilities || [] };
    }
  }
  return map;
}

export function lookupPrintPrice(printers: Record<string, any>, pk: string, qty: number, colors: number): number {
  const p = printers[pk]; if (!p || !p.qtys?.length) return 0;
  const minQty = p.qtys[0] || 0;
  if (qty < minQty && p.minimums?.print > 0) return p.minimums.print / qty;
  let idx = 0; for (let i = 0; i < p.qtys.length; i++) { if (qty >= p.qtys[i]) idx = i; }
  const c = Math.min(Math.max(Math.round(colors), 1), 12);
  return p.prices[c]?.[idx] ?? 0;
}

export function lookupTagPrice(printers: Record<string, any>, pk: string, qty: number): number {
  const p = printers[pk]; if (!p || !p.tagPrices?.length) return 0;
  const minQty = p.qtys?.[0] || 0;
  if (qty < minQty && p.minimums?.tagPrint > 0) return p.minimums.tagPrint / qty;
  let idx = 0; for (let i = 0; i < p.qtys.length; i++) { if (qty >= p.qtys[i]) idx = i; }
  return p.tagPrices[idx] ?? 0;
}

// Per-unit shipping buffer by garment type — an internal cost estimate folded
// into margin (not real freight). SINGLE source of truth (was duplicated in
// both calc branches). A per-item override (costProd.shipRate, set in the job's
// Shipping modal) wins when present — including an explicit 0.
export const DEFAULT_SHIP_RATES: Record<string, number> = {
  bandana:0.25, banner:1.5, beanie:0.3, crewneck:1.5, flag:0.4, hat:0.6,
  hoodie:1.5, jacket:1.5, koozie:0.1, lighter:0.15, longsleeve:0.8, pants:0.8,
  patch:0.10, pin:0.25, poster:0.1, shorts:0.5, socks:0.5, sticker:0.01,
  tee:0.65, tote:0.75, towel:0.75, water_bottle:0.75,
};

// Effective per-unit shipping rate for a costProd: an explicit per-item
// override (incl. 0) wins; otherwise the garment-type default.
export function effectiveShipRate(p: any): number {
  if (p && p.shipRate != null && p.shipRate !== "") return parseFloat(p.shipRate) || 0;
  return DEFAULT_SHIP_RATES[p?.garment_type || ""] ?? 0;
}

// Products that are not blank garments: no blank to buy, no print grid.
// THE list: lifecycle, item-state and the alerts digest read it from here.
export const NON_GARMENT = ["accessory","patch","sticker","poster","pin","koozie","banner","flag","lighter","towel","water_bottle","samples","custom","key_chain","woven_labels","bandana","socks","tote","custom_bag","pillow","rug","pens","napkins","balloons","stencils"];

// Does this item have a blank to buy? (Dec 1 2026) Anything with a blank
// assigned does (a "custom" windbreaker on an Independent Trading blank);
// a garment does even before one is picked; a sticker, patch or other
// non-garment with no blank has nothing to buy. ONE rule for the job page's
// card-purchase list and the Action list.
export const needsBlankBuy = (it: { garment_type?: string | null; blank_vendor?: string | null; blank_sku?: string | null }): boolean =>
  !!(it.blank_vendor || it.blank_sku) || !NON_GARMENT.includes(it.garment_type || "");

/**
 * THE blank cost of a product: per-size price × per-size qty, and the same with
 * the buffer folded in. `raw` is what the blanks cost at list; `buffered` is
 * what costing and margin are built on, and what a logged purchase is measured
 * against. The buffer is there to absorb supplier shipping, sudden price
 * changes and purchasing discrepancies (Jon, Oct 2026), so a logged purchase
 * should normally land between the two.
 *
 * Never estimate blanks as one average × total qty: 2XL+ upcharges make a plain
 * average overstate a normal size run (HPD-2608-013: $1,023.57 shown against a
 * real $963.27).
 */
export function blankCostTotals(p: any): { raw: number; buffered: number; buffer: number } {
  const qty = p.totalQty || 0;
  const isNonGarment = NON_GARMENT.includes(p.garment_type);
  // Blank cost buffer: LA Apparel 10%, all others 5%. Non-garment items
  // historically never carried a blank cost — their custom-cost lines embed
  // it (the legacy catalog way) — and stale blank_costs on moved/legacy rows
  // are zeroed defensively. GATED CHANGE (Jon, Sep 23 — HPD-2609-038 totes):
  // a non-garment item whose blank came from the PICKER (blank_vendor set on
  // the costProd) has a REAL blank cost and counts it. Sweep before the
  // change: every legacy non-garment blankCosts row had blankVendor null and
  // sat on a complete job — only the picker-assigned ones re-price.
  const vendor = (p.blank_vendor || p.blankVendor || "");
  const is10pct = vendor.startsWith("LA Apparel") || vendor.startsWith("Cotton Collective");
  // Passthrough items carry NO blank buffer — the client is billed the exact cost
  // and HPD pays it straight to the vendor, so there's no over-order/spoilage
  // allowance to fold in. Normal items: LA Apparel/Cotton Collective 10%, else 5%.
  const blankBuffer = p.passthrough ? 1.0 : (is10pct ? 1.10 : 1.05);
  const hasPickedBlank = !!String(vendor).trim();
  const raw = (isNonGarment && !hasPickedBlank) ? 0 : (() => {
    if (p.blankCosts && Object.keys(p.blankCosts).length > 0) {
      let total = 0;
      Object.entries(p.blankCosts).forEach(([sz, cost]: [string, any]) => { total += (cost || 0) * (p.qtys?.[sz] || 0); });
      return total;
    }
    return (p.blankCostPerUnit || 0) * qty;
  })();
  return { raw, buffered: raw * blankBuffer, buffer: blankBuffer };
}

// Non-garment items historically price decoration through CUSTOM COST lines
// only (no blank, print, finishing, or setup) — the location grid on them was
// spec for the PSD/proof, not money. That silently zeroed real screen-print
// pricing on bags/totes built the new way (HPD-2606-027 candy bag, Jul 29).
// GATED CHANGE (Jon): a non-garment item with REAL print locations and NO
// custom cost lines falls through to the normal decoration engine (vendor
// rates, screens, share groups) — blank cost stays 0 (blankCostTotals).
// The gate protects the back catalog: legacy accessories carry customCosts
// AND PSD-seeded ghost locations, and must never double-count.
// THE gate: the decoration panel reads it too, so it can say its print, tag
// and packaging prices are not counted (HPD-2610-030: a tee typed "custom"
// showed $0.65 per location while costing ignored them).
export function pricesCustomCostsOnly(p: any): boolean {
  if (!NON_GARMENT.includes(p?.garment_type)) return false;
  const hasPricedLocations = Object.values(p.printLocations || {}).some(
    (l: any) => l && l.location && (parseFloat(l.screens) || 0) > 0 && (l.printer || p.printVendor)
  );
  const hasCustomCosts = (p.customCosts || []).some((c: any) => (parseFloat(c.perUnit || c.amount) || 0) !== 0);
  return !(hasPricedLocations && !hasCustomCosts);
}

export function calcCostProduct(p: any, margin: string, inclShip: boolean, inclCC: boolean, allProds: any[], printers: Record<string, any>) {
  const qty = p.totalQty || 0; if (qty === 0) return null;
  const blankCost = blankCostTotals(p).buffered;

  if (pricesCustomCostsOnly(p)) {
    const customTotal = (p.customCosts || []).reduce((a: number, c: any) => {
      const v = parseFloat(c.perUnit || c.amount) || 0;
      const isFlat = c.flat === true || c.flat === "true";
      return a + (isFlat ? v : v * qty);
    }, 0);
    const poTotal = customTotal;
    const shipRate = effectiveShipRate(p);
    const shipping = inclShip && shipRate > 0 ? qty * shipRate : 0;
    const totalCost = blankCost + poTotal + shipping;  // blankCost > 0 only for picker-assigned blanks
    const marginPct = (parseFloat((margin || "30%").replace("%", "")) / 100) || 0.30;
    const ccRate = inclCC ? 0.03 : 0;
    const divisor = 1 - marginPct - ccRate;
    const autoGrossRev = divisor > 0 ? (totalCost / divisor) : 0;
    const grossRevFinal = (p.sellOverride != null) ? p.sellOverride * qty : autoGrossRev;
    const sellPerUnitFinal = qty > 0 ? grossRevFinal / qty : 0;
    const ccFees = grossRevFinal * ccRate;
    const totalCostWithCC = totalCost + ccFees;
    const netProfit = grossRevFinal - totalCostWithCC;
    return {
      qty, blankCost, printTotal: 0, finTotal: 0, specTotal: 0, setupTotal: 0,
      poTotal, shipping, ccFees, grossRev: grossRevFinal, totalCost: totalCostWithCC,
      netProfit, sellPerUnit: sellPerUnitFinal,
      margin_pct: grossRevFinal > 0 ? netProfit / grossRevFinal : 0,
      profitPerPiece: qty > 0 ? netProfit / qty : 0,
      customTotal, perUnitPORate: 0,
    };
  }

  // Print total + shared screen tracking
  let printTotal = 0;
  let sharedScreensToSkip = 0;
  const seenShareGroups: Record<string, boolean> = {};

  for (let loc = 1; loc <= 6; loc++) {
    const ld = p.printLocations?.[loc];
    const printer = ld?.printer || p.printVendor;
    if (printer && ld?.screens > 0) {
      const isShared = !!(ld.shared) && ld.shareGroup;
      const groupKey = isShared ? ld.shareGroup.trim().toLowerCase() : "";

      // Share group: qty × matching locations per item
      let sharedQty = 0;
      if (isShared) {
        sharedQty = allProds.reduce((sum: number, cp: any) => {
          const matchingLocs = Object.values(cp.printLocations || {}).filter((l: any) => l.shared && l.shareGroup && l.shareGroup.trim().toLowerCase() === groupKey && l.screens > 0);
          return sum + (matchingLocs.length > 0 ? (cp.totalQty || 0) * matchingLocs.length : 0);
        }, 0);
      }

      // Screen fee dedup: within same item + across items
      if (isShared) {
        if (seenShareGroups[groupKey]) {
          sharedScreensToSkip += (parseFloat(ld.screens) || 0);
        } else {
          seenShareGroups[groupKey] = true;
          const firstIdx = allProds.findIndex((cp: any) => Object.values(cp.printLocations || {}).some((l: any) => l.shared && l.shareGroup && l.shareGroup.trim().toLowerCase() === groupKey && l.screens > 0));
          const myIdx = allProds.findIndex((cp: any) => cp.id === p.id);
          if (firstIdx >= 0 && myIdx > firstIdx) sharedScreensToSkip += (parseFloat(ld.screens) || 0);
        }
      }

      const effectiveQty = isShared && sharedQty > 0 ? sharedQty : qty;
      printTotal += lookupPrintPrice(printers, printer, effectiveQty, ld.screens);
    }
  }

  // Tag print
  if (p.tagPrint && p.printVendor) {
    const tagGroup = p.tagShareGroup || "";
    let tagEffQty = qty;
    if (tagGroup && allProds) {
      tagEffQty = allProds.reduce((sum: number, cp: any) => {
        if (cp.tagPrint && cp.tagShareGroup && cp.tagShareGroup.trim().toLowerCase() === tagGroup.trim().toLowerCase()) return sum + (cp.totalQty || 0);
        return sum;
      }, 0) || qty;
    }
    printTotal += lookupTagPrice(printers, p.printVendor, tagEffQty);
  }

  // Finishing
  let finUnitRate = 0;
  if (p.finishingQtys && p.printVendor) {
    const pr = printers[p.printVendor];
    if (pr) {
      if (p.finishingQtys["Packaging_on"]) {
        const variant = p.isFleece ? "Fleece" : (p.finishingQtys["Packaging_variant"] || "Tee");
        finUnitRate += (pr.packaging?.[variant] || pr.finishing?.[variant] || 0);
      }
      Object.keys(p.finishingQtys || {}).forEach((fk: string) => {
        if (fk.endsWith("_on") && p.finishingQtys[fk]) {
          const key = fk.replace("_on", "");
          if (key !== "Packaging") { finUnitRate += (pr.specialty?.[key] || pr.finishing?.[key] || 0); }
        }
      });
    }
  }

  // Specialty (deduped for share groups)
  let specUnitRate = 0;
  if (p.specialtyQtys && p.printVendor) {
    const pr = printers[p.printVendor];
    if (pr) {
      const seenSG: Record<string, boolean> = {};
      const activeLocsDeduped = [1, 2, 3, 4, 5, 6].filter(loc => {
        const ld = p.printLocations?.[loc];
        if (!ld?.location && !ld?.screens) return false;
        if (ld.shared && ld.shareGroup) { const gk = ld.shareGroup.trim().toLowerCase(); if (seenSG[gk]) return false; seenSG[gk] = true; }
        return true;
      }).length || 0;
      const activeLocsRaw = [1, 2, 3, 4, 5, 6].filter(loc => { const ld = p.printLocations?.[loc]; return ld?.location || ld?.screens > 0; }).length || 0;

      Object.keys(pr.specialty || {}).forEach((key: string) => {
        const isFleece = key === "Fleece Upcharge";
        const isOn = isFleece ? p.isFleece : p.specialtyQtys[key + "_on"];
        if (isOn) {
          const storedCount = p.specialtyQtys[key + "_count"] || 0;
          const count = isFleece ? (activeLocsRaw + (p.tagPrint ? 1 : 0)) : (storedCount > 0 && storedCount < activeLocsDeduped ? storedCount : activeLocsDeduped);
          specUnitRate += (pr.specialty?.[key] || 0) * count;
        }
      });
    }
  }

  // Setup fees — NOT gated on p.setupFees existing: auto fees (screens, tag
  // screens, specialty-linked) derive from print data alone, and V2-costed
  // products may carry no setupFees object (the missing-screen-fees bug,
  // Jul 26 — sells excluded screens while the panel displayed them).
  let setupTotal = 0;
  {
    const pr = printers[p.printVendor || p.setupFees?.printer];
    if (pr) {
      const autoScreens = Math.max(0, [1, 2, 3, 4, 5, 6].reduce((a: number, loc: number) => a + (parseFloat(p.printLocations?.[loc]?.screens) || 0), 0) - sharedScreensToSkip);
      // V2-assembled products carry qtys (from buy_sheet_lines) but never a sizes
      // array — fall back to qtys keys or tag screens count 0 and the fee is
      // silently dropped from quotes (Drake's Icon Screening bug, 2026-08-13).
      const activeSizes = ((p.sizes && p.sizes.length ? p.sizes : Object.keys(p.qtys || {})) as string[]).filter((sz: string) => (p.qtys?.[sz] || 0) > 0).length;
      const sg2: Record<string, boolean> = {};
      const activeLocsDeduped2 = [1, 2, 3, 4, 5, 6].filter(loc => { const ld = p.printLocations?.[loc]; if (!ld?.location && !ld?.screens) return false; if (ld.shared && ld.shareGroup) { const gk = ld.shareGroup.trim().toLowerCase(); if (sg2[gk]) return false; sg2[gk] = true; } return true; }).length || 0;

      const isScreensKey = (k: string) => k === "Screens" || k.toLowerCase() === "screens";
      const isTagScreensKey = (k: string) => k === "TagScreens" || k === "Tag Screens" || k.toLowerCase().replace(/\s/g, "") === "tagscreens";
      const getSpecCountCalc = (setupKey: string): number | null => {
        const skLower = setupKey.toLowerCase();
        const specOnKeys = Object.keys(p.specialtyQtys || {}).filter((sk: string) => sk.endsWith("_on") && p.specialtyQtys[sk]);
        for (const sk of specOnKeys) {
          const specName = sk.replace("_on", "").toLowerCase();
          if (skLower.includes(specName)) {
            if (skLower.includes("puff") && skLower.includes("screen")) {
              const spg: Record<string, boolean> = {};
              return [1, 2, 3, 4, 5, 6].reduce((sum: number, loc: number) => {
                const ld = p.printLocations?.[loc];
                if (!ld?.location || !ld?.screens || !ld.puffColors) return sum;
                if (ld.shared && ld.shareGroup) { const gk = ld.shareGroup.trim().toLowerCase(); if (spg[gk]) return sum; spg[gk] = true; }
                return sum + (ld.puffColors || 0);
              }, 0);
            }
            const sc = p.specialtyQtys?.[sk.replace("_on", "_count")] || 0;
            return sc > 0 && sc < activeLocsDeduped2 ? sc : activeLocsDeduped2;
          }
        }
        return null;
      };

      Object.keys(pr.setup || {}).forEach((k: string) => {
        if (isScreensKey(k)) setupTotal += (pr.setup[k] || 0) * autoScreens;
        else if (isTagScreensKey(k) && !p.tagRepeat) setupTotal += (pr.setup[k] || 0) * (p.tagPrint ? activeSizes : (p.setupFees?.tagSizes || 0));
        else {
          const specCount = getSpecCountCalc(k);
          if (specCount !== null) setupTotal += (pr.setup[k] || 0) * specCount;
          else setupTotal += (pr.setup[k] || 0) * (p.setupFees?.[k] || 0);
        }
      });
    }
    if ((p.setupFees?.manualCost || 0) > 0) setupTotal += p.setupFees.manualCost;
  }

  // Custom costs
  const customTotal = (p.customCosts || []).reduce((a: number, c: any) => {
    const v = parseFloat(c.perUnit || c.amount) || 0;
    const isFlat = c.flat === true || c.flat === "true";
    return a + (isFlat ? v : v * qty);
  }, 0);

  // Totals
  const perUnitPORate = printTotal + finUnitRate + specUnitRate;
  const poTotal = perUnitPORate * qty + setupTotal + customTotal;
  const shipRate = effectiveShipRate(p);
  const shipping = inclShip && shipRate > 0 ? qty * shipRate : 0;
  const totalCost = blankCost + poTotal + shipping;
  const marginPct = (parseFloat((margin || "30%").replace("%", "")) / 100) || 0.30;
  const ccRate = inclCC ? 0.03 : 0;
  const divisor = 1 - marginPct - ccRate;
  const autoGrossRev = divisor > 0 ? (totalCost / divisor) : 0;
  const grossRevFinal = (p.sellOverride != null) ? p.sellOverride * qty : autoGrossRev;
  const sellPerUnitFinal = qty > 0 ? grossRevFinal / qty : 0;
  const ccFees = grossRevFinal * ccRate;
  const totalCostWithCC = totalCost + ccFees;
  const netProfit = grossRevFinal - totalCostWithCC;

  return {
    qty, blankCost, printTotal: printTotal * qty, finTotal: finUnitRate * qty,
    specTotal: specUnitRate, setupTotal, poTotal, shipping, ccFees,
    grossRev: grossRevFinal, totalCost: totalCostWithCC, netProfit,
    sellPerUnit: sellPerUnitFinal,
    margin_pct: grossRevFinal > 0 ? netProfit / grossRevFinal : 0,
    profitPerPiece: qty > 0 ? netProfit / qty : 0,
    customTotal, perUnitPORate,
  };
}

/**
 * Calculate itemized decoration line items for PO display.
 * Returns an array of { label, qty, rate, total } for each decoration charge.
 * Used by: PO PDF route, Vendor Portal API.
 */
export function calcDecorationLines(
  p: any,
  allProds: any[],
  printers: Record<string, any>
): { label: string; qty: number; rate: number; total: number }[] {
  const lines: { label: string; qty: number; rate: number; total: number }[] = [];
  const pr = printers[p.printVendor];
  if (!pr) return lines;
  const qty = p.totalQty || 0;
  if (qty === 0) return lines;

  // Print locations
  const activeLocs = [1,2,3,4,5,6].filter(loc => {
    const ld = p.printLocations?.[loc];
    return ld?.location || ld?.screens > 0;
  });

  let sharedScreensToSkip = 0;
  const seenShareGroups: Record<string, boolean> = {};
  for (const loc of activeLocs) {
    const ld = p.printLocations[loc];
    if (!ld?.location && !ld?.screens) continue;
    const screens = parseFloat(ld.screens) || 0;
    if (screens === 0) continue;
    const isShared = !!(ld.shared) && ld.shareGroup;
    const groupKey = isShared ? ld.shareGroup.trim().toLowerCase() : "";
    const effectiveQty = isShared ? allProds.reduce((sum: number, cp: any) => {
      const matchingLocs = Object.values(cp.printLocations || {}).filter((l: any) => l.shared && l.shareGroup && l.shareGroup.trim().toLowerCase() === groupKey && l.screens > 0);
      return sum + (matchingLocs.length > 0 ? (cp.totalQty || 0) * matchingLocs.length : 0);
    }, 0) || qty : qty;
    const rate = lookupPrintPrice(printers, ld.printer || p.printVendor, effectiveQty, screens);
    // Skip $0 print-location lines — a location with no resolved rate (e.g. an
    // embroidery/accessory spot priced via a custom cost, or a printer with no
    // screen-print table) would otherwise show a duplicate ghost $0.00 line on
    // the locked costing view + vendor portal. Real charges still render.
    if (rate > 0) lines.push({ label: ld.location || `Location ${loc}`, qty, rate, total: rate * qty });
    if (isShared) {
      if (seenShareGroups[groupKey]) {
        sharedScreensToSkip += screens;
      } else {
        seenShareGroups[groupKey] = true;
        const firstIdx = allProds.findIndex((cp: any) => Object.values(cp.printLocations || {}).some((l: any) => l.shared && l.shareGroup && l.shareGroup.trim().toLowerCase() === groupKey && l.screens > 0));
        const myIdx = allProds.findIndex((cp: any) => cp.id === p.id);
        if (firstIdx >= 0 && myIdx > firstIdx) sharedScreensToSkip += screens;
      }
    }
  }

  // Tag print
  if (p.tagPrint) {
    const tagGroup = p.tagShareGroup || "";
    let tagEffQty = qty;
    if (p.tagShared && tagGroup && allProds) {
      tagEffQty = allProds.reduce((sum: number, cp: any) => {
        if (cp.tagPrint && cp.tagShared && cp.tagShareGroup && cp.tagShareGroup.trim().toLowerCase() === tagGroup.trim().toLowerCase()) return sum + (cp.totalQty || 0);
        return sum;
      }, 0) || qty;
    }
    const tagRate = lookupTagPrice(printers, p.printVendor, tagEffQty);
    lines.push({ label: "Tag print", qty, rate: tagRate, total: tagRate * qty });
  }

  // Finishing — dynamic from decorator pricing
  if (p.finishingQtys) {
    if (p.finishingQtys["Packaging_on"]) {
      const variant = p.isFleece ? "Fleece" : (p.finishingQtys["Packaging_variant"] || "Tee");
      const rate = pr.packaging?.[variant] || pr.finishing?.[variant] || 0;
      if (rate > 0) lines.push({ label: `Packaging (${variant})`, qty, rate, total: rate * qty });
    }
    for (const fk of Object.keys(p.finishingQtys)) {
      if (fk.endsWith("_on") && p.finishingQtys[fk] && fk !== "Packaging_on") {
        const key = fk.replace("_on", "");
        const rate = pr.finishing?.[key] || pr.specialty?.[key] || 0;
        if (rate > 0) lines.push({ label: key, qty, rate, total: rate * qty });
      }
    }
    if (p.isFleece && pr.specialty?.["Fleece Upcharge"]) {
      const locsCount = activeLocs.length + (p.tagPrint ? 1 : 0);
      const rate = (pr.specialty["Fleece Upcharge"] || 0) * locsCount;
      if (rate > 0) lines.push({ label: "Fleece Upcharge", qty, rate, total: rate * qty });
    }
  }

  // Specialty — dynamic from decorator pricing (deduped for share groups)
  const sg2: Record<string, boolean> = {};
  const activeLocsDeduped = [1,2,3,4,5,6].filter(loc => {
    const ld = p.printLocations?.[loc];
    if (!ld?.location && !ld?.screens) return false;
    if (ld.shared && ld.shareGroup) { const gk = ld.shareGroup.trim().toLowerCase(); if (sg2[gk]) return false; sg2[gk] = true; }
    return true;
  }).length || 0;

  if (p.specialtyQtys) {
    for (const key of Object.keys(pr.specialty || {})) {
      const isFleece = key.toLowerCase().includes("fleece");
      if (isFleece) continue;
      if (p.specialtyQtys[key + "_on"]) {
        const stored = p.specialtyQtys[key + "_count"] || 0;
        const count = stored > 0 && stored < activeLocsDeduped ? stored : activeLocsDeduped;
        const rate = (pr.specialty[key] || 0) * count;
        if (rate > 0) lines.push({ label: key.replace(/([A-Z])/g, " $1").trim(), qty, rate, total: rate * qty });
      }
    }
  }

  // Setup fees — dynamic from decorator pricing. NOT gated on p.setupFees
  // existing (auto fees derive from print data; see calcCostProduct note).
  {
    const sf = p.setupFees || {};
    const isScreensKey = (k: string) => k === "Screens" || k.toLowerCase() === "screens";
    const isTagScreensKey = (k: string) => k === "TagScreens" || k === "Tag Screens" || k.toLowerCase().replace(/\s/g, "") === "tagscreens";
    const autoScreens = Math.max(0, [1,2,3,4,5,6].reduce((a: number, loc: number) => a + (parseFloat(p.printLocations?.[loc]?.screens) || 0), 0) - sharedScreensToSkip);
    // V2-assembled products carry qtys (from buy_sheet_lines) but never a sizes
      // array — fall back to qtys keys or tag screens count 0 and the fee is
      // silently dropped from quotes (Drake's Icon Screening bug, 2026-08-13).
      const activeSizes = ((p.sizes && p.sizes.length ? p.sizes : Object.keys(p.qtys || {})) as string[]).filter((sz: string) => (p.qtys?.[sz] || 0) > 0).length;

    const getSpecCount = (setupKey: string): number | null => {
      const skLower = setupKey.toLowerCase();
      for (const sk of Object.keys(p.specialtyQtys || {})) {
        if (sk.endsWith("_on") && p.specialtyQtys[sk]) {
          const specName = sk.replace("_on", "").toLowerCase();
          if (skLower.includes(specName)) {
            if (skLower.includes("puff") && skLower.includes("screen")) {
              const spg: Record<string, boolean> = {};
              return [1,2,3,4,5,6].reduce((sum: number, loc: number) => {
                const ld = p.printLocations?.[loc];
                if (!ld?.location || !ld?.screens || !ld.puffColors) return sum;
                if (ld.shared && ld.shareGroup) { const gk = ld.shareGroup.trim().toLowerCase(); if (spg[gk]) return sum; spg[gk] = true; }
                return sum + (ld.puffColors || 0);
              }, 0);
            }
            const sc = p.specialtyQtys[sk.replace("_on", "_count")] || 0;
            return sc > 0 && sc < activeLocsDeduped ? sc : activeLocsDeduped;
          }
        }
      }
      return null;
    };

    for (const k of Object.keys(pr.setup || {})) {
      const unitCost = pr.setup[k] || 0;
      if (unitCost === 0) continue;
      let feeQty = 0;
      let label = k;

      if (isScreensKey(k)) {
        feeQty = autoScreens;
        label = `Screen fees (${autoScreens} screens)`;
      } else if (isTagScreensKey(k)) {
        if (p.tagRepeat) continue;
        feeQty = p.tagPrint ? activeSizes : (sf.tagSizes || 0);
        if (feeQty === 0) continue;
        label = `Tag screen fees (${feeQty} sizes)`;
      } else {
        const specCount = getSpecCount(k);
        if (specCount !== null) {
          feeQty = specCount;
          label = `${k} (${feeQty})`;
        } else {
          feeQty = sf[k] || 0;
          if (feeQty === 0) continue;
          label = `${k} (${feeQty})`;
        }
      }

      if (feeQty > 0) lines.push({ label, qty: feeQty, rate: unitCost, total: unitCost * feeQty });
    }

    if (sf.manualCost > 0) {
      lines.push({ label: "Setup (manual)", qty: 1, rate: sf.manualCost, total: sf.manualCost });
    }
  }

  // Custom costs (per unit × qty, or flat)
  for (const c of (p.customCosts || [])) {
    const v = parseFloat(c.perUnit || c.amount) || 0;
    if (v > 0) {
      const isFlat = c.flat === true || c.flat === "true";
      if (isFlat) lines.push({ label: c.desc || c.label || "Custom", qty: 1, rate: v, total: v });
      else lines.push({ label: c.desc || c.label || "Custom", qty, rate: v, total: v * qty });
    }
  }

  return lines;
}
