// Builds every widgets/<name>.html entry into its own self-contained HTML file
// in dist/widgets/. Each widget is built on its own so vite-plugin-singlefile
// inlines all JS and CSS with no shared chunks, and the Worker imports the
// result as a text module (Wrangler's default rule for *.html).
//
//   npm run build:widgets
//
// `npm run deploy` runs this before `wrangler deploy`.

import { readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { createWidgetConfig } from "../vite.config.ts";

const STEP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDGETS_DIR = path.join(STEP_DIR, "widgets");
const OUT_DIR = path.join(STEP_DIR, "dist", "widgets");

const entries = readdirSync(WIDGETS_DIR)
  .filter((name) => name.endsWith(".html"))
  .sort();

if (entries.length === 0) {
  throw new Error("No widget entries found. Add widgets/<name>.html before deploying.");
}

// Start clean so a widget removed from widgets/ cannot linger in dist/widgets/.
rmSync(OUT_DIR, { recursive: true, force: true });

for (const file of entries) {
  await build({
    ...createWidgetConfig(path.join(WIDGETS_DIR, file)),
    configFile: false,
    logLevel: "warn",
  });
}

// Each widget must be one HTML file. Fail fast if Vite emitted loose JS or CSS
// that would be left out of the Worker bundle.
const emitted = readdirSync(OUT_DIR).sort();
const unexpected = emitted.filter((file) => !entries.includes(file));
if (unexpected.length > 0) {
  throw new Error(`Widget build emitted non-HTML files: ${unexpected.join(", ")}`);
}

for (const file of entries) {
  const output = path.join(OUT_DIR, file);
  if (!statSync(output).isFile() || statSync(output).size === 0) {
    throw new Error(`Widget build produced no HTML for ${file}.`);
  }
  console.log(`Built dist/widgets/${file}`);
}
