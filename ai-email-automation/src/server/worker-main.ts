/**
 * worker-main.ts — Standalone queue worker (`npm run worker`).
 * Use with EMBEDDED_WORKER=false on the web server, or alongside it — job
 * claiming is atomic, so running both is safe.
 */
import { bootstrap } from "./bootstrap";
import { logger } from "./lib/logger";
import { startWorkerLoop, stopWorkerLoop } from "./modules/queue/worker";

bootstrap();
startWorkerLoop();
const stop = () => {
  logger.info("Worker stopping…");
  stopWorkerLoop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
