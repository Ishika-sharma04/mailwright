/**
 * palette.ts — The colour palette the user picked in the top bar.
 *
 * Applied as <html data-palette="…">; the colours themselves live in app.css.
 * Stored per browser (localStorage); storage can be blocked, so every access is
 * guarded and the default palette is used when nothing is saved.
 */
export const PALETTES = [
  { id: "blue", label: "Ocean blue", swatch: ["#2747d6", "#e8edfd"] },
  { id: "gold", label: "Black & gold", swatch: ["#d4a537", "#14120e"] },
  { id: "pink", label: "Rose pink", swatch: ["#d6336c", "#fde4ee"] },
] as const;

export type PaletteId = (typeof PALETTES)[number]["id"];

const KEY = "mailwright.palette";

export function savedPalette(): PaletteId {
  try {
    const v = localStorage.getItem(KEY);
    if (PALETTES.some((p) => p.id === v)) return v as PaletteId;
  } catch { /* storage blocked: use the default */ }
  return "blue";
}

export function applyPalette(id: PaletteId): void {
  document.documentElement.dataset.palette = id;
  try { localStorage.setItem(KEY, id); } catch { /* not remembered, still applied */ }
}
