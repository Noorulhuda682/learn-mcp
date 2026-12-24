// Offline regression checks for the Step 10 MCP App widgets.
//
//   npm run check:widgets
//
// Runs after `npm run build:widgets` and automatically as part of `npm test`.
// It needs no network access and no secrets. It enforces three rules:
//   1. Widget and UI-resource source contains no client-specific host globals
//      (such as window.openai) and no unsafe HTML sinks (such as
//      dangerouslySetInnerHTML).
//   2. Every widgets/<name>.html entry builds to dist/widgets/<name>.html with
//      no loose JS or CSS sidecars.
//   3. Each built bundle is one self-contained HTML file with inline module
//      script and styles, no external script/stylesheet URLs, and a bounded
//      file size.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const STEP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIDGET_SOURCE_DIR = path.join(STEP_DIR, "widgets");
const UI_SOURCE_DIR = path.join(STEP_DIR, "src", "ui");
const DIST_DIR = path.join(STEP_DIR, "dist", "widgets");

// Every bundle inlines React and the widget code; keep each under 512 KiB so
// widgets stay light to fetch and embed in chat hosts. A bundle under 100 KiB
// means the React runtime or widget code is probably missing.
const MIN_BUNDLE_BYTES = 100 * 1024;
const MAX_BUNDLE_BYTES = 512 * 1024;
const MAX_TOTAL_BUNDLE_BYTES = 2.5 * 1024 * 1024;

const SCAN_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".html", ".css"]);

// Source is small and readable; keep these checks literal so a reviewer can
// see exactly what is banned. Comments in this repo do not name these tokens,
// so a plain text scan is enough.
const FORBIDDEN_SOURCE_PATTERNS: { label: string; pattern: RegExp }[] = [
  {
    label: "client-specific host global (window.openai or equivalent)",
    pattern:
      /\b(?:window|globalThis|self)\s*(?:\.\s*openai\b|\[\s*["']openai["']\s*\])/,
  },
  { label: "dangerouslySetInnerHTML", pattern: /\bdangerouslySetInnerHTML\b/ },
  { label: "unsafe innerHTML/outerHTML assignment", pattern: /\.(?:inner|outer)HTML\s*=/ },
  { label: "insertAdjacentHTML", pattern: /\binsertAdjacentHTML\b/ },
  { label: "document.write", pattern: /\bdocument\s*\.\s*write(?:ln)?\s*\(/ },
  { label: "eval or new Function", pattern: /\beval\s*\(|\bnew\s+Function\s*\(/ },
];

// Each built widget must load only its own inline script and styles. Any
// remote script, stylesheet, CSS import/url or JS import would break the
// deny-all CSP and the portability guarantee.
const EXTERNAL_ASSET_PATTERNS: { label: string; pattern: RegExp }[] = [
  { label: "external script src", pattern: /<script\b[^>]*\bsrc\s*=/i },
  { label: "external stylesheet link", pattern: /<link\b[^>]*\bhref\s*=/i },
  { label: "external CSS @import", pattern: /@import\s+(?:url\(\s*)?["']?(?:https?:)?\/\//i },
  { label: "external CSS url()", pattern: /\burl\(\s*["']?(?:https?:)?\/\//i },
  {
    label: "external JS import",
    pattern: /\b(?:from\s*|import\s*|import\s*\(\s*)["'](?:https?:)?\/\//i,
  },
  { label: "client-specific window.openai global", pattern: /\bwindow\s*\.\s*openai\b/ },
];

function collectFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath));
    } else if (entry.isFile() && SCAN_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

function checkSources(): void {
  const files = [
    ...collectFiles(WIDGET_SOURCE_DIR),
    ...collectFiles(UI_SOURCE_DIR),
  ];
  if (files.length === 0) {
    throw new Error("No widget or UI source files found to check.");
  }

  const problems: string[] = [];
  for (const file of files) {
    const relative = path.relative(STEP_DIR, file);
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const { label, pattern } of FORBIDDEN_SOURCE_PATTERNS) {
        if (pattern.test(line)) {
          problems.push(`${relative}:${index + 1}: ${label}`);
        }
      }
    });
  }

  if (problems.length > 0) {
    throw new Error(
      `Widget/UI source uses forbidden APIs:\n  - ${problems.join("\n  - ")}`,
    );
  }
  console.log(
    `Checked ${files.length} widget/UI source files: no client-specific globals or unsafe HTML sinks.`,
  );
}

function checkBundles(): void {
  const entryFiles = readdirSync(WIDGET_SOURCE_DIR)
    .filter((name) => name.endsWith(".html"))
    .sort();
  if (entryFiles.length === 0) {
    throw new Error("No widgets/<name>.html entries found.");
  }

  const builtFiles = readdirSync(DIST_DIR).sort();
  const unexpected = builtFiles.filter((file) => !entryFiles.includes(file));
  if (unexpected.length > 0) {
    throw new Error(`dist/widgets contains unexpected files: ${unexpected.join(", ")}`);
  }

  let totalBytes = 0;
  for (const file of entryFiles) {
    const builtPath = path.join(DIST_DIR, file);
    let info;
    try {
      info = statSync(builtPath);
    } catch {
      throw new Error(
        `Missing built widget dist/widgets/${file}. Run \`npm run build:widgets\` first.`,
      );
    }
    if (!info.isFile() || info.size === 0) {
      throw new Error(`dist/widgets/${file} is empty or not a file.`);
    }

    const html = readFileSync(builtPath, "utf8");
    const bytes = Buffer.byteLength(html, "utf8");
    if (bytes < MIN_BUNDLE_BYTES) {
      throw new Error(
        `dist/widgets/${file} is ${bytes} bytes, below the ${MIN_BUNDLE_BYTES}-byte minimum; check that React and the widget code were bundled.`,
      );
    }
    if (bytes > MAX_BUNDLE_BYTES) {
      throw new Error(
        `dist/widgets/${file} is ${bytes} bytes, above the ${MAX_BUNDLE_BYTES}-byte bundle budget.`,
      );
    }
    totalBytes += bytes;

    const problems: string[] = [];
    if (!/<script\b[^>]*\btype\s*=\s*["']module["']/i.test(html)) {
      problems.push("missing inline module script");
    }
    if (!/<style\b[^>]*>/i.test(html)) {
      problems.push("missing inline style");
    }
    for (const { label, pattern } of EXTERNAL_ASSET_PATTERNS) {
      if (pattern.test(html)) problems.push(label);
    }
    if (problems.length > 0) {
      throw new Error(`dist/widgets/${file}: ${problems.join("; ")}`);
    }

    console.log(
      `Checked dist/widgets/${file}: ${bytes} bytes, self-contained, inline script and styles.`,
    );
  }

  if (totalBytes > MAX_TOTAL_BUNDLE_BYTES) {
    throw new Error(
      `Built widgets total ${totalBytes} bytes, above the ${MAX_TOTAL_BUNDLE_BYTES}-byte budget.`,
    );
  }
  console.log(`Total built widget payload: ${totalBytes} bytes across ${entryFiles.length} widgets.`);
}

try {
  checkSources();
  checkBundles();
  console.log("Widget portability checks passed.");
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
