/** main.tsx — Browser entry point: mounts <App /> and loads the stylesheet. */
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/app.css";
import { applyPalette, savedPalette } from "./lib/palette";

// Apply the saved colour palette before the first render, so the page never flashes the default colours.
applyPalette(savedPalette());

createRoot(document.getElementById("root")!).render(<App />);
