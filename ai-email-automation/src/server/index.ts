/**
 * index.ts — Entry point for `npm start` / `npm run dev`.
 * Starts the HTTP server and (by default) the embedded queue worker.
 */
import { config } from "./config";
import { bootstrap, ensureConfiguredAccount } from "./bootstrap";
import { createApp } from "./app";
import { logger } from "./lib/logger";
import { aiStatus } from "./ai/ai.service";
import { startWorkerLoop, stopWorkerLoop } from "./modules/queue/worker";

bootstrap();
const server = createApp();
server.listen(config.PORT, () => {
  const ai = aiStatus();
  logger.info(`AI Email Automation running at ${config.APP_URL} (port ${config.PORT})`);
  logger.info(`AI engine: ${ai.label}${ai.problem ? " — " + ai.problem : ""}`);
  if (!config.adminEmail) logger.info("No ADMIN_EMAIL set, so nobody can open the admin dashboard. Add ADMIN_EMAIL=you@example.com to .env to enable it.");
  // Optional account/sender setup from .env first, so the worker starts with the sender in place.
  void ensureConfiguredAccount().finally(() => {
    if (config.EMBEDDED_WORKER) startWorkerLoop();
    else logger.info("Embedded worker disabled; run `npm run worker` in another terminal.");
  });
});

const shutdown = () => {
  logger.info("Shutting down…");
  stopWorkerLoop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
