// Reads print info (placements, inks, bounds) out of a production PSD for the
// proof generator. The single-template mockup compositor that also lived here
// (buildMockupClient + public/templates/Tee Mockup Template.psd) was replaced
// in Dec 2026 by lib/mockup/engine (Studio card folders → Mockup).

// Placement names for the proof-info extractor. Unmapped group names pass
// through with their original name (e.g. "Right Sleeve") so the proof shows
// the real placement.
export const PLACEMENT_MAP = {
  'Front':        'Full Front',
  'Full Front':   'Full Front',
  'Back':         'Full Back',
  'Full Back':    'Full Back',
  'Left Chest':   'Left Chest',
  'Right Chest':  'Right Chest',
  'Left Sleeve':  'Left Sleeve',
  'Right Sleeve': 'Right Sleeve',
  'Neck':         'Neck',
  'Hood':         'Hood',
  'Pocket':       'Pocket',
};

// Groups that aren't print-art (template scaffolding / auto-added
// helpers in the source PSD).
export const SKIP_GROUPS = ['Shirt Color', 'Shadows', 'Highlights', 'Mask', 'Client Art'];

// Layer names that are template helpers, not real separations. "Base"
// is intentionally NOT here — Base is a real white underlayer pull
// that belongs on the proof as its own separation.
export const NON_INK_NAMES = new Set([
  'reference', 'guide', 'guides', 'template', 'preview',
  'composite', 'bg', 'background', 'blank',
]);

export function sampleLayerColor(canvas) {
  if (!canvas) return '#888888';
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let rSum = 0, gSum = 0, bSum = 0, count = 0;
  for (let i = 0; i < data.length; i += 40) {
    if (data[i + 3] > 128) {
      rSum += data[i];
      gSum += data[i + 1];
      bSum += data[i + 2];
      count++;
    }
  }
  if (count === 0) return '#888888';
  const r = Math.round(rSum / count).toString(16).padStart(2, '0');
  const g = Math.round(gSum / count).toString(16).padStart(2, '0');
  const b = Math.round(bSum / count).toString(16).padStart(2, '0');
  return '#' + r + g + b;
}

// Single source of truth for turning a parsed PSD into per-location
// print-info entries that feed the proof PDF + Art Studio UI. Same
// rules as Photoshop's "group size" readout:
//   Bounds — only real-ink layers (visible + rendered canvas + not a
//            template helper). Blank Pantone-callout layers and hidden
//            reference layers are excluded so they don't inflate the
//            reported size past what Photoshop shows.
//   Colors — every visible layer that isn't a template helper. That
//            includes Base (rendered white), every ink layer, AND
//            blank Pantone-callout layers (gray swatch, name only)
//            so the printer still sees them.
// opts.keepHiddenLocations (proof-spec path only): if a group's VISIBLE layers
// yield no bounds — e.g. the whole print is toggled off in the PSD — fall back
// to the hidden layers' geometry so the print LOCATION still lands on the proof
// instead of silently vanishing. The mockup path leaves this off, so a hidden
// print never renders into a mockup.
export function extractPrintInfoFromPsd(psd, opts = {}) {
  const keepHiddenLocations = opts.keepHiddenLocations === true;
  // Pixel access is pluggable: the browser passes ag-psd canvases (default);
  // the server reads raw channels for CMYK/16-bit files ag-psd can't render
  // (lib/psd-print-info). Same rules either way.
  const hasPixels = opts.hasPixels || ((layer) => !!layer.canvas);
  const sampleColor = opts.sampleColor || ((layer) => sampleLayerColor(layer.canvas));
  const info = [];
  if (!psd || !Array.isArray(psd.children)) return info;
  // Reverse to match Photoshop panel order: top-of-panel first.
  const groups = [...psd.children].reverse();
  for (const group of groups) {
    if (!group || SKIP_GROUPS.includes(group.name)) continue;
    const name = group.name || '';
    const isTag = name.toLowerCase() === 'tag' || name.toLowerCase() === 'tags';
    if (!isTag && (!group.children || group.children.length === 0)) continue;

    let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;
    // Fallback bounds/colors that INCLUDE hidden layers (still excluding non-ink
    // and truly empty layers). Only consulted when keepHiddenLocations is set
    // and the visible pass found nothing.
    let fL = Infinity, fT = Infinity, fR = -Infinity, fB = -Infinity;
    const colors = [];
    const colorsInclHidden = [];

    for (const layer of (group.children || [])) {
      const ln = (layer.name || '').toLowerCase().trim();
      const isBase = ln === 'base';
      const isHidden = layer.hidden === true;
      const isNonInk = NON_INK_NAMES.has(ln);
      const isBlank = !hasPixels(layer);
      const excludeFromBounds = isHidden || isNonInk || isBlank;

      if (isTag) {
        // Tag groups: one representative bounding box (first non-excluded layer).
        if (!excludeFromBounds && minL === Infinity) {
          minL = layer.left || 0;
          minT = layer.top || 0;
          maxR = layer.right || 0;
          maxB = layer.bottom || 0;
        }
      } else if (!excludeFromBounds) {
        minL = Math.min(minL, layer.left || 0);
        minT = Math.min(minT, layer.top || 0);
        maxR = Math.max(maxR, layer.right || 0);
        maxB = Math.max(maxB, layer.bottom || 0);
      }

      // Fallback pass: an inked layer counts even if hidden.
      if (keepHiddenLocations && !isNonInk && !isBlank) {
        fL = Math.min(fL, layer.left || 0);
        fT = Math.min(fT, layer.top || 0);
        fR = Math.max(fR, layer.right || 0);
        fB = Math.max(fB, layer.bottom || 0);
        colorsInclHidden.push({ name: layer.name, hex: isBase ? '#ffffff' : sampleColor(layer) });
      }

      if (!isHidden && !isNonInk) {
        let hex;
        if (isBase) hex = '#ffffff';
        else hex = sampleColor(layer);
        colors.push({ name: layer.name, hex });
      }
    }

    let artW = maxR - minL;
    let artH = maxB - minT;
    let outColors = colors;
    // Whole location toggled off? Recover it from the hidden-layer geometry so
    // the proof still lists the print (mockup path never sets this flag).
    if ((artW <= 0 || artH <= 0 || !isFinite(artW) || !isFinite(artH)) && keepHiddenLocations) {
      const fW = fR - fL, fH = fB - fT;
      if (isFinite(fW) && isFinite(fH) && fW > 0 && fH > 0) {
        minL = fL; minT = fT; maxR = fR; maxB = fB;
        artW = fW; artH = fH;
        if (colors.length === 0) outColors = colorsInclHidden;
      }
    }
    if (artW <= 0 || artH <= 0) continue;

    info.push({
      placement: PLACEMENT_MAP[name] || name,
      groupName: name,
      widthInches: (artW / 300).toFixed(2),
      heightInches: (artH / 300).toFixed(2),
      colors: outColors,
      bounds: { minL, minT, maxR, maxB, artW, artH },
    });
  }
  return info;
}
