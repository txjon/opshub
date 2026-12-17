import { mockupFrameAspect, computeMockupLayout } from "@/lib/mockup-crop";

// THE CURE (2026-07-20): the proof PDF is rendered from the SAME component as
// the web proof — ProofDocBody — via renderToStaticMarkup → Browserless. Any
// change to ProofDocBody's layout flows to the PDF automatically; no second
// hand-synced renderer for the ArtTab flow.
//
// react-dom/server + ProofDocBody are imported DYNAMICALLY (not statically):
// ProofDocBody is also a client component (via ProofDocView), and Next's App
// Router forbids statically linking react-dom/server into any client-reachable
// module. Dynamic import keeps this server-only at runtime and dodges the guard.
// This function is only ever called from the nodejs route /api/pdf/proof.
//
// The mockup's crop is three numbers on the spec (zoom, offsetX, offsetY), and
// this renders them.
//
// It used to need a PRE-CROPPED image because MockupFrame measures the picture
// in a browser and nothing here could. Now the caller passes `mockupSize` (read
// from the file's own header, lib/image-size) and the same computeMockupLayout
// the editor uses places the image, expressed in percentages so it holds at any
// rendered width. No second copy of every mockup in Drive, and a crop no longer
// silently disappears from the PDF.
//
// WITHOUT `mockupSize` the old contract still applies: the image is assumed to
// be pre-cropped and spec.mockupCrop is stripped. /api/pdf/proof still works
// that way, and passing both would crop twice.

export async function renderProofHtml(opts: {
  spec: any;
  itemName?: string;
  clientName?: string;
  brandName?: string;
  logoSvg?: string;
  mockupUrl?: string | null;
  /** The mockup's true pixel size. Present = apply spec.mockupCrop here. */
  mockupSize?: { w: number; h: number } | null;
  font?: string;
  mono?: string;
}): Promise<string> {
  const {
    spec,
    itemName = "",
    clientName = "",
    brandName = "",
    logoSvg = "",
    mockupUrl = null,
    mockupSize = null,
    font = "Inter, system-ui, sans-serif",
    mono = "'IBM Plex Mono', ui-monospace, monospace",
  } = opts;

  const [{ default: React }, { renderToStaticMarkup }, { default: ProofDocBody }] = await Promise.all([
    import("react"),
    import("react-dom/server"),
    import("@/components/ProofDocBody"),
  ]);

  // Keep the crop on the spec only when we are the ones applying it.
  const applyCrop = !!(mockupSize && mockupSize.w > 0 && mockupSize.h > 0);
  const specForRender = { ...(spec || {}), mockupCrop: null };

  // The frame is shaped like the mockup (mockupFrameAspect), the same rule the
  // web frame uses, so a crop lands where the editor put it. Without
  // mockupSize the image arrives pre-cropped to that shape (ArtTab bakes it),
  // so it is shown at its own proportions.
  const aspect = applyCrop ? mockupFrameAspect(mockupSize!.w, mockupSize!.h, (spec || {}).mockupCrop) : null;

  // Percentages, so the same numbers hold whatever width the frame renders at.
  const placed = applyCrop ? (() => {
    const FW = 1000, FH = FW / aspect!;
    const l = computeMockupLayout(mockupSize!.w, mockupSize!.h, FW, FH, (spec || {}).mockupCrop);
    const pct = (n: number, of: number) => `${(n / of) * 100}%`;
    return { left: pct(l.left, FW), top: pct(l.top, FH), width: pct(l.dispW, FW), height: pct(l.dispH, FH) };
  })() : null;

  // Static mockup slot: no measurement or hooks, so it renders on the server.
  // It fills the proof's mockup column (right of the title and spec on paper).
  const mockupSlot = mockupUrl
    ? React.createElement(
        "div",
        { style: { padding: "14px 0 4px" } },
        placed
          ? React.createElement(
              "div",
              { style: { position: "relative", width: "100%", aspectRatio: `${aspect}`, overflow: "hidden", borderRadius: 10, background: "#fff" } },
              React.createElement("img", {
                src: mockupUrl, alt: "",
                style: { position: "absolute", left: placed.left, top: placed.top, width: placed.width, height: placed.height, objectFit: "fill" },
              })
            )
          : React.createElement("img", {
              src: mockupUrl, alt: "",
              style: { display: "block", width: "100%", height: "auto", maxHeight: "6in", objectFit: "contain", borderRadius: 10 },
            })
      )
    : null;

  const body = renderToStaticMarkup(
    React.createElement(ProofDocBody as any, {
      spec: specForRender,
      mockupSlot,
      clientName,
      itemName,
      brandName,
      logoSvg,
      font,
      mono,
    })
  );

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=IBM+Plex+Sans:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600;700&display=swap" rel="stylesheet"/>
<style>
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: ${font}; color: #1a1a1a; -webkit-font-smoothing: antialiased; }
  img { max-width: 100%; }

  /* ── Print fit ──────────────────────────────────────────────────────────
     This HTML is rendered ONLY for the Letter PDF (the web proof renders
     ProofDocBody with its own styles). These overrides tighten type so a
     typical 1 to 4 location proof fits one page, and set the break rules so a
     longer one breaks cleanly: between location rows, never inside one, and
     never an orphaned Approval block. !important beats the inline styles. */
  .proof-header { padding-bottom: 8px !important; }
  .proof-titleblock { padding: 14px 0 2px !important; }
  .proof-title { font-size: 25px !important; }
  .proof-sub { font-size: 12.5px !important; margin-top: 4px !important; }
  .proof-notes { padding: 8px 12px !important; }
  .proof-locs { break-inside: auto; }
  .proof-loc { break-inside: avoid; padding: 8px 2px !important; }
  .proof-approval { break-before: avoid; break-inside: avoid; }
  .proof-approval-text { font-size: 8.5px !important; }
</style></head>
<body>${body}</body></html>`;
}
