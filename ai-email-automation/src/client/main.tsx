/** main.tsx — Browser entry point: mounts <App /> and loads the stylesheet. */
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/app.css";
import { applyPalette, applyTheme, savedPalette, savedTheme } from "./lib/palette";

// Apply the saved palette and light/dark theme before the first render, so the page never flashes the default colours.
applyPalette(savedPalette());
applyTheme(savedTheme());

createRoot(document.getElementById("root")!).render(<App />);
