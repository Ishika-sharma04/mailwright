/** main.tsx — Browser entry point: mounts <App /> and loads the stylesheet. */
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/app.css";

createRoot(document.getElementById("root")!).render(<App />);
