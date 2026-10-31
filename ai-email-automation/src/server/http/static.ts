/**
 * static.ts — Serves the built React app (dist/) and public/ assets.
 * Any non-API GET that does not match a file returns index.html so the
 * client-side router can handle URLs like /app/campaigns/123.
 * Path traversal ("../") is prevented by resolving and checking the prefix.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".woff2": "font/woff2",
};

const ROOTS = [resolve("dist"), resolve("public")];

export function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): void {
  for (const root of ROOTS) {
    const filePath = resolve(join(root, normalize(decodeURIComponent(pathname))));
    if (!filePath.startsWith(root)) continue;
    if (existsSync(filePath) && statSync(filePath).isFile()) {
      const hashed = /app\.[A-Z0-9]{8}\.(js|css)$/.test(filePath);
      res.writeHead(200, {
        "Content-Type": TYPES[extname(filePath)] ?? "application/octet-stream",
        "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
      });
      createReadStream(filePath).pipe(res);
      return;
    }
  }
  const index = resolve("dist", "index.html");
  if (!existsSync(index)) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("The web client has not been built yet. Run `npm run build` (or `npm run dev`).");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
  createReadStream(index).pipe(res);
}
