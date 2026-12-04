// The product name rules for a Planner order (lib/planner-order), shared by
// the order screen (its "→ new name" preview) and the server (the rename), so
// what the screen shows is what Drive gets. Pure: no server imports.

// "Fantasy Hat Mockup" names a picture, not a product
export const suggestName = (s: string | null | undefined) => (s || "").replace(/\s*\bmock-?ups?\b\s*/gi, " ").replace(/\s+/g, " ").trim();
// a product name that is safe as a file name
export const cleanName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
export const extOf = (name: string) => /\.[a-z0-9]{2,5}$/i.exec(name || "")?.[0].toLowerCase() || "";

// Each picked file's new name, in pick order: the card's picture is the
// Mockup, everything else Art; a second of a kind is numbered.
// "Fantasy Hat - Mockup.png", "Fantasy Hat - Art.pdf", "Fantasy Hat - Art 2.psd"
export function productFileNames(product: string, files: { name: string; face: boolean }[]): string[] {
  const name = cleanName(product);
  const seen: Record<string, number> = {};
  return files.map(f => {
    const role = f.face ? "Mockup" : "Art";
    const k = (seen[role] = (seen[role] || 0) + 1);
    return `${name} - ${role}${k > 1 ? ` ${k}` : ""}${extOf(f.name)}`;
  });
}
