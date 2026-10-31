/**
 * build-client.mjs — Bundles the React app with esbuild into dist/.
 * Output file names include a content hash so browsers can cache them
 * forever; dist/index.html is regenerated to point at the new names.
 * Usage: node scripts/build-client.mjs [--watch]
 */
import { build, context } from "esbuild";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const watch = process.argv.includes("--watch");
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

const writeIndex = (outputs) => {
  const js = Object.keys(outputs).find((f) => f.endsWith(".js"));
  const css = Object.keys(outputs).find((f) => f.endsWith(".css"));
  writeFileSync(
    "dist/index.html",
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mailwright</title>
<meta name="description" content="Personalised email campaigns with AI, reviewed and approved by you.">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
${css ? `<link rel="stylesheet" href="/assets/${basename(css)}">` : ""}
</head>
<body>
<a class="sr-only" href="#main">Skip to content</a>
<div id="root"></div>
<script type="module" src="/assets/${basename(js)}"></script>
</body>
</html>
`,
  );
};

const options = {
  entryPoints: ["src/client/main.tsx"],
  bundle: true,
  format: "esm",
  target: ["es2022"],
  outdir: "dist/assets",
  entryNames: "app.[hash]",
  jsx: "automatic",
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  metafile: true,
  logLevel: "info",
  define: { "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production") },
  plugins: [{ name: "index-html", setup(b) { b.onEnd((r) => { if (r.metafile) writeIndex(r.metafile.outputs); }); } }],
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log("[client] watching for changes…");
} else {
  await build(options);
}
