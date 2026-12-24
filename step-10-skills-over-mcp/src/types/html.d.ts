// Wrangler (and @cloudflare/vitest-plugin) import *.html as Text modules by
// default, so each built widget arrives in the Worker as a string. This declares
// those imports for TypeScript.
declare module "*.html" {
  const html: string;
  export default html;
}
