// PURE presentational body of the product proof — NO "use client", NO hooks, so
// it renders identically in the browser (via ProofDocView) AND server-side via
// renderToStaticMarkup → Browserless (the PDF). This is THE single source of the
// proof document layout: change it here and both web + PDF update. The only
// interactive/measured piece — the mockup crop widget — is injected as
// `mockupSlot` (interactive MockupFrame on web; a static <img> in the PDF).
import React from "react";
import { sortSizes } from "@/lib/theme";
import { isTagLoc } from "@/lib/proof-client";

const LBL = { fontSize: 8.5, fontWeight: 700, color: "#a0a0ad", textTransform: "uppercase", letterSpacing: "0.05em" };
const SEC = { fontSize: 9, fontWeight: 800, color: "#a0a0ad", textTransform: "uppercase", letterSpacing: "0.06em" };
// Tag-ness rides on the location (isTagLoc), not its name: a renamed tag
// ("Tag - 60/40") stays a tag.
// A tag row's chips are SIZES (one tag print per size); each chip's hex is the
// ink. Read-only, the old render labeled them "Colors" and drew white ink as a
// white square on white paper, so a client saw empty checkboxes and no ink
// (HPD-2610-033, Nov 2026). Now: a Sizes line plus a named Ink line.
// PSD-pulled inks are pixel averages (#fcfcfc, #76777b), so name by nearest
// neutral; a real color (saturated) keeps its hex.
const inkName = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return String(hex || "").toUpperCase();
  const n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
  if (hi - lo > 28) return "#" + m[1].toUpperCase();
  return hi >= 225 ? "White" : hi <= 60 ? "Black" : "Grey";
};
const InkSwatch = ({ hex }) => <span style={{ width: 11, height: 11, borderRadius: 3, background: hex, border: "1px solid #9a9aa6", flexShrink: 0 }} />;
// Inline on one line: "INK ■ Grey   SIZES S · M · L". Reads left to right in
// the locations list, same as a print location's color chips.
function TagSizesInk({ colors }) {
  const sizes = sortSizes(colors.map(c => c.name).filter(Boolean));
  const order = (n) => sizes.indexOf(n);
  const groups = [];
  for (const c of colors) {
    if (!c.hex) continue;
    const ink = inkName(c.hex);
    const g = groups.find(x => x.ink === ink);
    if (g) { if (c.name) g.sizes.push(c.name); } else groups.push({ ink, hex: c.hex, sizes: c.name ? [c.name] : [] });
  }
  groups.forEach(g => g.sizes.sort((x, y) => order(x) - order(y)));
  return (
    <>
      <span style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: "4px 10px" }}>
        <span style={LBL}>Ink</span>
        {groups.map((g, k) => (
          <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" }}>
            <InkSwatch hex={g.hex} />{g.ink}{groups.length > 1 && g.sizes.length ? <span style={{ color: "#8a8a96" }}> ({g.sizes.join(", ")})</span> : null}
          </span>
        ))}
        {!groups.length && <span style={{ color: "#a0a0ad" }}>—</span>}
      </span>
      <span style={{ display: "inline-flex", alignItems: "baseline", gap: 8 }}>
        <span style={LBL}>Sizes</span>
        <span>{sizes.join(" · ") || "—"}</span>
      </span>
    </>
  );
}

// Inline text field that looks like the doc text until you focus it. Read-only
// (no onChange) → plain span identical to the old render.
function Ed({ value, onChange, placeholder, style, multiline, fill }) {
  if (!onChange) return <span style={style}>{value || placeholder || ""}</span>;
  const chars = String(value || placeholder || "").length;
  const autoW = `${Math.min(Math.max(chars + 1, 4), 46)}ch`;
  const shared = {
    value: value || "",
    onChange: (e) => onChange(e.target.value),
    placeholder,
    style: {
      ...style, fontFamily: "inherit", color: "inherit",
      border: "none", borderBottom: "1.5px dotted #b9b9c2", background: "transparent",
      outline: "none", padding: "0 1px", borderRadius: 0,
      ...(multiline || fill ? { width: "100%", boxSizing: "border-box" } : { width: autoW, maxWidth: "100%" }),
      ...(multiline ? { resize: "vertical", minHeight: 44, lineHeight: 1.45 } : {}),
    },
  };
  return multiline ? <textarea rows={2} {...shared} /> : <input {...shared} />;
}

// A dashed "+ add" affordance (edit-only).
function AddBtn({ onClick, children, block, disabled, title, accent }) {
  return (
    <button onClick={onClick} disabled={disabled} title={title} style={{
      display: block ? "grid" : "inline-flex", placeItems: "center", alignItems: "center",
      fontSize: 11, fontWeight: 700, color: accent ? "#b45309" : "#6b6b78", background: "#fff",
      border: `1px dashed ${accent ? "#f59e0b" : "#dcdce0"}`, borderRadius: 6, padding: "3px 10px", cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.6 : 1,
      fontFamily: "'IBM Plex Sans', system-ui, sans-serif",
    }}>{children}</button>
  );
}


// Layout is in a scoped stylesheet (not inline) because it has to respond to
// the WIDTH IT IS SHOWN AT: two columns on paper and wide screens, one column
// on a phone or a narrow editor pane. Container queries, not media queries:
// the client hub's proof viewer and the editor are narrower than the screen.
//
// Wide (paper, desktop): title + side panel on the left, mockup on the right,
// then the print locations as a full-width list that reads left to right.
// Narrow (phone): title, mockup, LOCATIONS, then the side panel. The client
// sees the art and then what will be printed, before the handling details.
const PROOF_CSS = `
.proof-doc { container-type: inline-size; }
.proof-grid { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-areas: "title" "mock" "locs" "side" "appr"; }
.proof-grid.proof-no-mock { grid-template-areas: "title" "side" "locs" "appr"; }
.proof-a-title { grid-area: title; }
.proof-a-mock { grid-area: mock; min-width: 0; }
.proof-a-side { grid-area: side; align-self: start; }
.proof-a-locs { grid-area: locs; }
.proof-a-appr { grid-area: appr; }
.proof-loc-head > * + * { margin-top: 2px; }
@container (max-width: 599px) {
  .proof-header svg { height: 20px !important; width: auto !important; margin-bottom: 4px !important; }
  .proof-header-title { font-size: 15px !important; }
}
@container (min-width: 600px) {
  .proof-grid:not(.proof-no-mock) {
    grid-template-columns: minmax(0, 36%) minmax(0, 1fr); column-gap: 24px;
    grid-template-rows: auto 1fr;
    grid-template-areas: "title mock" "side mock" "locs locs" "appr appr";
  }
  .proof-loc-head { display: grid; grid-template-columns: 140px 130px minmax(0, 1fr); column-gap: 14px; align-items: baseline; }
  .proof-loc-head > * + * { margin-top: 0; }
  .proof-loc-detail { padding-left: 154px; }
}
`;

export default function ProofDocBody({
  spec,
  mockupSlot = null,
  clientName = "",
  itemName = "",
  brandName = "",
  logoSvg = "",
  edit = null,
  font = "Inter, system-ui, sans-serif",
  mono = "ui-monospace, 'SF Mono', Menlo, monospace",
}) {
  const s = spec || {};
  const E = edit || null;
  const locations = Array.isArray(s.locations) ? s.locations : [];
  const methods = Array.isArray(s.methods) ? s.methods : [];
  const notes = s.notes || "";
  const finishing = Array.isArray(s.finishing) ? s.finishing : (Array.isArray(s.instructions) ? s.instructions : []);
  const addOns = Array.isArray(s.addOns) ? s.addOns : [];
  const isFleece = !!s.isFleece;
  const lcNum = Number(s.locationCount);
  const locationCount = (s.locationCount != null && s.locationCount !== "" && Number.isFinite(lcNum)) ? lcNum : locations.length;
  const blankVendor = s.blankVendor || "—";
  const blankColor = s.blankColor || "";
  const disclaimer = s.disclaimer || "";
  const printType = s.printType || "";
  const hasMockup = !!mockupSlot;
  const pillBtn = { fontFamily: "'IBM Plex Sans', system-ui, sans-serif" };

  // NOTE: the "proof-*" classNames are the layout (PROOF_CSS above) AND the
  // PDF's print-fit hooks (lib/proof-html.ts). Nothing else in the app targets
  // them. Keep them when editing this layout.
  return (
    <div className="proof-doc" style={{ maxWidth: 760, margin: "0 auto", fontFamily: font, color: "#1a1a1a" }}>
      <style dangerouslySetInnerHTML={{ __html: PROOF_CSS }} />
      {/* Header */}
      <div className="proof-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 12, borderBottom: "2px solid #1a1a1a", paddingBottom: 10 }}>
        {logoSvg
          ? <span style={{ display: "inline-block", lineHeight: 0 }} dangerouslySetInnerHTML={{ __html: logoSvg }} />
          : <div style={{ fontSize: 21, fontWeight: 800 }}>{brandName || clientName || "—"}</div>}
        <div style={{ textAlign: "right" }}>
          <div className="proof-header-title" style={{ fontSize: 19, fontWeight: 900, letterSpacing: "-0.02em", whiteSpace: "nowrap" }}>PRODUCT PROOF</div>
          {clientName && <div style={{ fontSize: 11, fontWeight: 600, color: "#6b6b78", marginTop: 2 }}>Prepared for {clientName}</div>}
        </div>
      </div>

      <div className={`proof-grid${hasMockup ? "" : " proof-no-mock"}`}>
        {/* Item title + blank */}
        <div className="proof-a-title proof-titleblock" style={{ padding: "16px 0 4px" }}>
          <div className="proof-title" style={{ fontSize: 28, fontWeight: 800, letterSpacing: "-0.015em", lineHeight: 1.12, overflowWrap: "break-word" }}>{itemName || "—"}</div>
          {(() => {
            const sub = [blankVendor === "—" ? "" : blankVendor, blankColor].filter(Boolean).join(" · ");
            return sub ? <div className="proof-sub" style={{ fontSize: 14, color: "#6b6b78", marginTop: 5 }}>{sub}</div> : null;
          })()}
        </div>

        {/* Mockup (injected: interactive on web, static image in the PDF) */}
        {hasMockup && <div className="proof-a-mock">{mockupSlot}</div>}

        {/* Side panel: instructions, spec, finishing */}
        <div className="proof-a-side" style={{ display: "flex", flexDirection: "column", gap: 14, paddingTop: 12 }}>
          {(notes || E?.setNotes) && (
            <div className="proof-notes" style={{ borderLeft: "4px solid #1a1a1a", background: "#f4f4f5", borderRadius: "0 8px 8px 0", padding: "10px 14px" }}>
              <div style={{ fontSize: 8.5, fontWeight: 800, color: "#1a1a1a", textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: 4 }}>Special Instructions</div>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#1a1a1a", whiteSpace: "pre-wrap", lineHeight: 1.4 }}>
                <Ed value={notes} onChange={E?.setNotes} placeholder="Add special instructions…" multiline style={{ fontSize: 13.5, fontWeight: 700 }} />
              </div>
            </div>
          )}

          <div>
            <div style={{ ...SEC, marginBottom: 6 }}>Product spec</div>
            <div style={{ border: "1px solid #e0e0e4", borderRadius: 10 }}>
              {[
                ["Method", methods[0] || "—", E?.setMethod, E?.methodOptions],
                ["Type", printType || "—", E?.setType, E?.typeOptions],
                ["Locations", String(locationCount), null, null],
                ...(isFleece ? [["Fleece", "Yes", null, null]] : []),
              ].map(([k, v, onChange, opts], i) => {
                const dlId = `pv-opts-${k.toLowerCase()}`;
                return (
                  <div key={k} className="proof-spec-row" style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, padding: "8px 12px", borderTop: i ? "1px solid #eee" : "none" }}>
                    <span style={LBL}>{k}</span>
                    <span style={{ fontSize: 13, fontWeight: 700, textAlign: "right", minWidth: 0 }}>
                      {onChange ? (
                        <>
                          <input list={opts ? dlId : undefined} value={v === "—" ? "" : v} onChange={(e) => onChange(e.target.value)} placeholder={k}
                            style={{ fontSize: 13, fontWeight: 700, fontFamily: "inherit", color: "inherit", border: "none", borderBottom: "1.5px dotted #b9b9c2", background: "transparent", outline: "none", width: "100%", maxWidth: 170, padding: 0, textAlign: "right", boxSizing: "border-box" }} />
                          {opts && <datalist id={dlId}>{opts.map(o => <option key={o} value={o} />)}</datalist>}
                        </>
                      ) : v}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {(finishing.length > 0 || E?.addFinishing) && (
            <div>
              <div style={{ ...SEC, marginBottom: 6 }}>Finishing &amp; handling</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {finishing.map((it, i) => (
                  <div key={i} className="proof-chip" style={{ border: "1px solid #e0e0e4", borderRadius: 8, padding: "8px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 800 }}>{it}</span>
                    {E?.removeFinishing && i >= (E.costingFinishingCount || 0) && <button onClick={() => E.removeFinishing(i)} title="Remove" style={{ background: "none", border: "none", color: "#c3c3cc", cursor: "pointer", fontSize: 12, padding: 0, lineHeight: 1 }}>×</button>}
                  </div>
                ))}
                {E?.addFinishing && (
                  <div>
                    <input list="pv-finishing" placeholder="+ finishing"
                      onKeyDown={(e) => { if (e.key === "Enter" && e.target.value.trim()) { E.addFinishing(e.target.value.trim()); e.target.value = ""; } }}
                      onChange={(e) => { const v = e.target.value; if (v && (E.finishingOptions || []).includes(v)) { E.addFinishing(v); e.target.value = ""; } }}
                      style={{ ...pillBtn, width: "100%", boxSizing: "border-box", fontSize: 12, fontWeight: 700, color: "#6b6b78", background: "#fff", border: "1px dashed #dcdce0", borderRadius: 8, padding: "8px 12px", outline: "none" }} />
                    {E.finishingOptions && <datalist id="pv-finishing">{E.finishingOptions.map(o => <option key={o} value={o} />)}</datalist>}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Legacy item-level add-ons (kept for older specs) */}
          {addOns.length > 0 && (
            <div>
              <div style={{ ...SEC, marginBottom: 6 }}>Add-ons</div>
              <ul style={{ margin: 0, padding: "0 0 0 16px", listStyle: "disc" }}>
                {addOns.map((s2, i) => <li key={i} style={{ fontSize: 13, fontWeight: 700, lineHeight: 1.35, marginBottom: 3 }}>{s2}</li>)}
              </ul>
            </div>
          )}
        </div>

        {/* Print locations: one row each, read left to right. Header line is
            name, print size, placement; the inks (or a tag's ink + sizes) sit
            underneath, lined up under the size column. */}
        <div className="proof-a-locs proof-locs" style={{ borderTop: "2px solid #1a1a1a", paddingTop: 10, marginTop: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
            <div style={SEC}>Locations</div>
            {E && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "flex-end" }}>
                {E.pullFromPsd && (
                  <AddBtn onClick={E.pullFromPsd} disabled={E.pullingPsd} accent={E.psdNewer}
                    title={E.psdNewer ? "A newer PSD was uploaded since this proof was seeded" : "Replace location names, sizes and colors from this item's print-ready PSD. Callouts, method, instructions and notes are kept."}>
                    {E.pullingPsd ? "Pulling…" : (E.psdNewer ? "↻ pull from PSD · newer file" : "↻ pull from PSD")}
                  </AddBtn>
                )}
                {E.addLocation && <AddBtn onClick={E.addLocation}>+ location</AddBtn>}
                {E.addTag && <AddBtn onClick={E.addTag}>+ tag</AddBtn>}
              </div>
            )}
          </div>
          {locations.length === 0 && !E ? <div style={{ fontSize: 12, color: "#a0a0ad", padding: "6px 0" }}>No print locations yet.</div> : (
            <div style={{ borderTop: "1px solid #e0e0e4" }}>
              {locations.map((p, i) => {
                const tag = isTagLoc(p);
                const colors = p.colors || [];
                const specialties = p.specialties || [];
                return (
                  <div key={i} className="proof-loc" style={{ padding: "10px 2px", borderBottom: "1px solid #e0e0e4", breakInside: "avoid" }}>
                    <div className="proof-loc-head" style={E ? { alignItems: "start" } : undefined}>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6, fontSize: 14, fontWeight: 800 }}>
                        <Ed value={p.placement} onChange={E?.updateLocation ? (v) => E.updateLocation(i, { placement: v }) : null} placeholder="Placement" style={{ fontSize: 14, fontWeight: 800 }} />
                        {E?.removeLocation && <button onClick={() => E.removeLocation(i)} title="Remove location" style={{ background: "none", border: "none", color: "#c3c3cc", cursor: "pointer", fontSize: 12, lineHeight: 1, padding: 0 }}>✕</button>}
                      </div>
                      <div style={{ fontFamily: mono, fontSize: 12.5 }}>
                        {(p.sizeText || E?.updateLocation)
                          ? <Ed value={p.sizeText} onChange={E?.updateLocation ? (v) => E.updateLocation(i, { sizeText: v }) : null} placeholder='W" × H"' style={{ fontFamily: mono, fontSize: 12.5 }} />
                          : <span style={{ color: "#a0a0ad" }}>—</span>}
                      </div>
                      <div style={{ fontSize: 12.5, color: "#4a4a55", lineHeight: 1.4 }}>
                        {(p.callout || E?.updateLocation) && <Ed value={p.callout} onChange={E?.updateLocation ? (v) => E.updateLocation(i, { callout: v }) : null} placeholder="Placement callout…" style={{ fontSize: 12.5 }} multiline fill />}
                      </div>
                    </div>

                    <div className="proof-loc-detail" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "5px 12px", marginTop: 7, fontSize: 12 }}>
                      {tag && !E && colors.length > 0 ? <TagSizesInk colors={colors} /> : (
                        <>
                          <span style={LBL}>{tag ? (E ? "Sizes · ink" : "Sizes") : (E ? "Colors" : `${colors.length} ${colors.length === 1 ? "color" : "colors"}`)}</span>
                          {colors.map((c, j) => (
                            <span key={j} style={{ display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" }}>
                              {E?.updateColor ? (
                                <label style={{ width: 13, height: 13, borderRadius: 3, background: c.hex || "#9aa0ae", border: "1px solid #e0e0e4", flexShrink: 0, cursor: "pointer", position: "relative", overflow: "hidden", display: "inline-block" }}>
                                  <input type="color" value={c.hex || "#9aa0ae"} onChange={(e) => E.updateColor(i, j, { hex: e.target.value })} style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }} />
                                </label>
                              ) : (
                                <span style={{ width: 11, height: 11, borderRadius: 3, background: c.hex || "#9aa0ae", border: "1px solid #c9c9d0", flexShrink: 0 }} />
                              )}
                              <Ed value={c.name} onChange={E?.updateColor ? (v) => E.updateColor(i, j, { name: v, ...(!c.hex && E.resolveHex && E.resolveHex(v) ? { hex: E.resolveHex(v) } : {}) }) : null} placeholder="Color" style={{ fontSize: 12 }} />
                              {E?.removeColor && <button onClick={() => E.removeColor(i, j)} title="Remove" style={{ background: "none", border: "none", color: "#c3c3cc", cursor: "pointer", fontSize: 10, padding: 0, lineHeight: 1 }}>×</button>}
                            </span>
                          ))}
                          {!colors.length && !E && <span style={{ color: "#a0a0ad" }}>—</span>}
                          {E?.addColor && <button onClick={() => E.addColor(i)} style={{ ...pillBtn, fontSize: 10, fontWeight: 700, color: "#6b6b78", background: "#fff", border: "1px dashed #dcdce0", borderRadius: 5, padding: "1px 7px", cursor: "pointer" }}>+ color</button>}
                        </>
                      )}

                      {/* Tag "set all ink" (edit-only) */}
                      {E?.setAllInk && tag && colors.length > 0 && (
                        <div style={{ flexBasis: "100%", display: "flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
                          <span style={{ ...LBL, fontSize: 8 }}>Set all ink</span>
                          {[["Black", "#000000"], ["Grey", "#7a7a82"], ["White", "#ffffff"]].map(([lb, hx]) => (
                            <button key={lb} onClick={() => E.setAllInk(i, hx)} title={`All chips → ${lb}`} style={{ ...pillBtn, display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10, fontWeight: 600, color: "#6b6b78", background: "#fff", border: "1px solid #dcdce0", borderRadius: 5, padding: "1px 6px", cursor: "pointer" }}>
                              <span style={{ width: 10, height: 10, borderRadius: 2, background: hx, border: "1px solid #dcdce0" }} />{lb}
                            </button>
                          ))}
                          <label style={{ ...pillBtn, fontSize: 10, fontWeight: 600, color: "#6b6b78", background: "#fff", border: "1px solid #dcdce0", borderRadius: 5, padding: "1px 6px", cursor: "pointer", position: "relative", overflow: "hidden" }}>
                            Custom<input type="color" onChange={(e) => E.setAllInk(i, e.target.value)} style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }} />
                          </label>
                        </div>
                      )}

                      {/* Per-location add-ons: toggles while editing, a plain list on the proof */}
                      {E?.toggleSpecialty && (E.addOnOptions || []).length > 0 ? (
                        <div style={{ flexBasis: "100%", display: "flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
                          <span style={LBL}>Add-ons</span>
                          {E.addOnOptions.map(sp => {
                            const on = specialties.includes(sp);
                            return <button key={sp} onClick={() => E.toggleSpecialty(i, sp)} title={on ? `${sp} on this print — click to remove` : `Add ${sp} to this print`}
                              style={{ ...pillBtn, fontSize: 11, fontWeight: on ? 700 : 500, color: on ? "#fff" : "#6b6b78", background: on ? "#1a1a1a" : "#fff", border: `1px solid ${on ? "#1a1a1a" : "#dcdce0"}`, borderRadius: 6, padding: "2px 9px", cursor: "pointer" }}>{sp}</button>;
                          })}
                        </div>
                      ) : (specialties.length > 0 && (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, marginLeft: 8 }}>
                          <span style={LBL}>Add-ons</span><span style={{ fontWeight: 700 }}>{specialties.join(", ")}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Approval disclaimer */}
        {(disclaimer || E?.setDisclaimer) && (
          <div className="proof-a-appr proof-approval" style={{ paddingTop: 12, marginTop: 4 }}>
            <div style={{ ...SEC, marginBottom: 5 }}>Approval</div>
            <div className="proof-approval-text" style={{ fontSize: 10.5, color: "#6b6b78", lineHeight: 1.5 }}>
              <Ed value={disclaimer} onChange={E?.setDisclaimer} placeholder="Approval disclaimer…" multiline fill style={{ fontSize: 10.5, color: "#6b6b78" }} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
