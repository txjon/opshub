// Garment templates for the mockup engine (lib/mockup/engine.ts). Each view is
// a set of grayscale maps in public/mockup-templates/<id>/<view>/ made by the
// mockup lab's scripts (~/mockup-lab: extract-template.mjs from a recolor PSD,
// photo-template.mjs from a flat white-garment photo). Adding a garment = run
// a script, copy the folder, add an entry here.

export type MockupSide = "front" | "back";
export type Box = { x: number; y: number; w: number; h: number };
// `top` = the art's top edge; positions in template pixels
export type Placement = { cx: number; top: number; w: number };

export type ViewSpec = {
  base: string;          // folder with mask / shadows / highlights / displace .png
  size: number;          // square canvas, px
  garment: Box;          // the garment's bounds on the canvas
  sheen: number;         // highlights (screen) opacity the template was built with
};

export type GarmentTemplate = {
  id: string;
  name: string;
  views: Record<MockupSide, ViewSpec>;
  // where art lands when it's first picked, and the quick-place buttons
  placements: Record<"fullFront" | "leftChest" | "fullBack", Placement>;
  centerX: number;
};

export const GARMENTS: GarmentTemplate[] = [
  {
    id: "nl-tee",
    name: "NL Tee",
    views: {
      // NL_TEE_FRONT.psd (Tapstitch-style recolor template)
      front: { base: "/mockup-templates/nl-tee/front", size: 2048, garment: { x: 207, y: 200, w: 1647, h: 1647 }, sheen: 0.2 },
      // built from "Tee Back.psd" with the front's curves (NL_TEE_BACK.psd was a copy of the front)
      back: { base: "/mockup-templates/nl-tee/back", size: 2048, garment: { x: 207, y: 200, w: 1647, h: 1647 }, sheen: 0.2 },
    },
    placements: {
      fullFront: { cx: 1027, top: 560, w: 620 },
      leftChest: { cx: 1290, top: 570, w: 230 },
      fullBack: { cx: 1027, top: 520, w: 700 },
    },
    centerX: 1027,
  },
];
