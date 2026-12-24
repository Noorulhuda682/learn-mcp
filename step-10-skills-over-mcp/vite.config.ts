import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type UserConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const WIDGETS_DIR = fileURLToPath(new URL("./widgets", import.meta.url));
const OUT_DIR = fileURLToPath(new URL("./dist/widgets", import.meta.url));

// Builds one widget entry (widgets/<name>.html) into one self-contained HTML file
// in dist/widgets/. scripts/build-widgets.ts calls this once per widget because
// vite-plugin-singlefile inlines a single-entry build; building every entry in
// one pass would leave shared JS chunks outside the HTML files.
export function createWidgetConfig(entryFile: string): UserConfig {
  return {
    root: WIDGETS_DIR,
    base: "./",
    plugins: [react(), viteSingleFile()],
    build: {
      outDir: OUT_DIR,
      // The build script clears dist/widgets once before building every widget.
      emptyOutDir: false,
      rollupOptions: {
        input: entryFile,
      },
    },
  };
}

// `WIDGET_ENTRY=smoke-test npx vite build` builds one widget by hand. The normal
// way to build all widgets is `npm run build:widgets`.
export default defineConfig(() => {
  const name = process.env.WIDGET_ENTRY;
  if (!name) {
    throw new Error("WIDGET_ENTRY is not set. Run `npm run build:widgets`.");
  }
  const file = name.endsWith(".html") ? name : `${name}.html`;
  return createWidgetConfig(fileURLToPath(new URL(`./widgets/${file}`, import.meta.url)));
});
