/**
 * palette.ts — The colour palette and light/dark theme the user picked.
 *
 * Applied as <html data-palette="…" data-theme="light|dark">; the colours
 * themselves live in app.css.
 * Stored per browser (localStorage); storage can be blocked, so every access is
 * guarded and the default palette is used when nothing is saved.
 */
export const PALETTES = [
  { id: "blue", label: "Navy & stone", swatch: ["#24456b", "#f4f2ee"] },
  { id: "sage", label: "Sage", swatch: ["#3f6b57", "#f3f4f0"] },
  { id: "pink", label: "Rose", swatch: ["#8e3b52", "#f6f1f0"] },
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

// ---- Light / dark, chosen separately from the palette (every palette has both). ----
export type ThemeId = "light" | "dark";
const THEME_KEY = "mailwright.theme";

/** Light unless the user switched to dark in this browser. */
export function savedTheme(): ThemeId {
  try {
    if (localStorage.getItem(THEME_KEY) === "dark") return "dark";
  } catch { /* storage blocked: use light */ }
  return "light";
}

export function applyTheme(theme: ThemeId): void {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* not remembered, still applied */ }
}
