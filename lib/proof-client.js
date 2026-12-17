// Proof helpers shared by the proof editor (ArtTab) and job detail. The
// jsPDF proof builder that lived here (generateProofPdfClient + preloadLogo)
// went with the Toolkit mockup card in Dec 2026; proofs render through
// ProofDocBody → Browserless (app/api/pdf/proof).

// Bump whenever the PDF LAYOUT changes (not the data). The editor stamps this
// onto proof_spec when it bakes to Drive; on the next open, a Drive PDF baked
// with an older version is treated as stale and re-baked on exit — so a layout
// change reaches Drive without the user having to edit anything. v2 = document
// title/subtext header (was ITEM/BLANK boxes) + tag sizes as chips (2026-07-20).
// v3 = THE CURE: Browserless render of ProofDocBody replaces jsPDF (2026-07-20).
// v2 stamps were written by the retired jsPDF path — those Drive PDFs have the
// old layout (footer, bullet finishing), so they must re-bake once.
// v4 = print-fit pass: PDF-only stylesheet in lib/proof-html.ts (tighter
// spacing, 72% mockup, break rules) so typical proofs print on one Letter page.
export const PROOF_RENDERER_VERSION = 4;

// Default summary-bar text — "2 locations · 6 colors · Piece Package…".
// Exported so the proof editor sidebar shows exactly the line the PDF
// will render when no custom summaryText override is set.
// A proof location is a TAG print when it was made as one (isTag, set by
// "+ tag" and the PSD tag-file pull) — so renaming it "Tag - 60/40" keeps it a
// tag (Jon, Dec 14 2026). Older specs have no flag: a name that starts with
// "tag"/"tags" still counts.
export function isTagLoc(loc) {
  if (!loc) return false;
  if (loc.isTag === true) return true;
  if (loc.isTag === false) return false;
  return /^tags?\b/i.test(String(loc.placement || '').trim());
}

export function deriveProofSummary(printInfo, instructions) {
  const isTag = isTagLoc;
  const nonTagRows = (printInfo || []).filter(p => !isTag(p));
  const tagRows = (printInfo || []).filter(isTag);
  const totalLocations = nonTagRows.length;
  const totalColors = nonTagRows.reduce((a, p) => a + (p.colors?.length || 0), 0);
  const totalTags = tagRows.reduce((a, p) => a + (p.colors?.length || 0), 0);
  const summaryParts = [`${totalLocations} location${totalLocations !== 1 ? 's' : ''}`, `${totalColors} color${totalColors !== 1 ? 's' : ''}`];
  if (totalTags > 0) summaryParts.push(`${totalTags} size tag${totalTags !== 1 ? 's' : ''}`);
  const instrArr = Array.isArray(instructions) ? instructions : (instructions ? [instructions] : []);
  for (const instr of instrArr) { summaryParts.push(instr); }
  return summaryParts.join('\n');
}


// Placeholder approval disclaimer: wording NOT finalized (Jon 2026-07-19).
// Editable per proof; carried on proof_spec.disclaimer. The client hub also
// shows it under the mockup of an item that has no proof document.
// TODO: make this a company-level default once the legal wording is locked.
export const PROOF_DISCLAIMER = "This proof is provided for your review and approval prior to production. Please review all artwork, spelling, ink colors, print placement, and garment sizing carefully: approval authorizes production exactly as shown. Colors are reproduced as accurately as the display and printing process allow and may vary from the final printed inks; refer to Pantone references for precise color matching. Production timelines commence upon written approval, and changes requested thereafter may affect pricing and delivery.";
