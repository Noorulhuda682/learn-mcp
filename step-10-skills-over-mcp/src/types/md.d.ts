// Skills are authored as Markdown files, bundled as Text modules (see the
// `rules` entry in wrangler.jsonc), so each skill arrives in the Worker as a
// string. This declares those imports for TypeScript.
declare module "*.md" {
  const markdown: string;
  export default markdown;
}
