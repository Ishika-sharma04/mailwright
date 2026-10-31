/**
 * dev.mjs — `npm run dev`: rebuilds the client on change and restarts the
 * server on change. Both processes stop together with Ctrl+C.
 */
import { spawn } from "node:child_process";

const procs = [
  spawn(process.execPath, ["scripts/build-client.mjs", "--watch"], { stdio: "inherit" }),
  spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--watch-path=src/server", "--watch-path=src/shared", "--import", "tsx", "src/server/index.ts"], { stdio: "inherit" }),
];
const stop = () => { procs.forEach((p) => p.kill("SIGTERM")); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
