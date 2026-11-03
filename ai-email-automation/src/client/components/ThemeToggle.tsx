/** ThemeToggle.tsx — Sun/moon button that switches between the light and dark theme. */
import { useState } from "react";
import { LuMoon, LuSun } from "react-icons/lu";
import { applyTheme, savedTheme, type ThemeId } from "../lib/palette";

export function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeId>(savedTheme);
  const next: ThemeId = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={`Switch to ${next} mode`}
      title={`Switch to ${next} mode`}
      onClick={() => { applyTheme(next); setTheme(next); }}
    >
      {theme === "dark" ? <LuSun /> : <LuMoon />}
    </button>
  );
}
