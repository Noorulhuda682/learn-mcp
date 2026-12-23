import { describe, expect, it } from "vitest";
import { DENY_ALL_CSP, WIDGETS } from "../src/ui/resources";
import { listResources, readResource } from "./helpers";

type RpcReply = {
  id: number;
  result?: any;
  error?: { code: number; message: string; data?: Record<string, unknown> };
};

async function rpc(response: Response): Promise<RpcReply> {
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as RpcReply;
}

const WIDGET = WIDGETS.smokeTest;
const MIME_TYPE = "text/html;profile=mcp-app";

describe("MCP App UI resources", () => {
  it("builds the smoke-test widget as one self-contained HTML bundle", () => {
    const html = WIDGET.html;
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("Stockroom widget pipeline");

    // Every script and stylesheet is inline: no tags point at separate files.
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref\s*=/i);

    // The inline code does not import or load external assets.
    expect(html).not.toMatch(/url\(\s*["']?https?:/i);
    expect(html).not.toMatch(/\bfrom\s*["']https?:/i);
    expect(html).not.toMatch(/\bimport\s*\(\s*["']https?:/i);

    // The React bundle and shared CSS are both present inline.
    expect(html).toMatch(/<script type="module"[^>]*>[\s\S]+<\/script>/);
    expect(html).toMatch(/<style[^>]*>[\s\S]+<\/style>/);
  });

  it("builds the OrdersTable widget as one self-contained HTML bundle", () => {
    const html = WIDGETS.ordersTable.html;
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<title>Stockroom orders</title>");

    // Every script and stylesheet is inline: no tags point at separate files.
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref\s*=/i);

    // The inline code does not import or load external assets.
    expect(html).not.toMatch(/url\(\s*["']?https?:/i);
    expect(html).not.toMatch(/\bfrom\s*["']https?:/i);
    expect(html).not.toMatch(/\bimport\s*\(\s*["']https?:/i);

    // React and the OrdersTable styles are bundled inline.
    expect(html).toMatch(/<script type="module"[^>]*>[\s\S]+<\/script>/);
    expect(html).toMatch(/<style[^>]*>[\s\S]+<\/style>/);
    expect(html).toContain("orders-table");
    expect(html).not.toContain("window.openai");
  });

  it("builds the SalesChart widget as one self-contained HTML bundle", () => {
    const html = WIDGETS.salesChart.html;
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<title>Stockroom sales chart</title>");

    // Every script and stylesheet is inline: no tags point at separate files.
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref\s*=/i);

    // The inline code does not import or load external assets.
    expect(html).not.toMatch(/url\(\s*["']?https?:/i);
    expect(html).not.toMatch(/\bfrom\s*["']https?:/i);
    expect(html).not.toMatch(/\bimport\s*\(\s*["']https?:/i);

    // React and the SalesChart styles are bundled inline.
    expect(html).toMatch(/<script type="module"[^>]*>[\s\S]+<\/script>/);
    expect(html).toMatch(/<style[^>]*>[\s\S]+<\/style>/);
    expect(html).toContain("sales-widget");
    expect(html).not.toContain("window.openai");
  });

  it("builds the OrderForm widget as one self-contained HTML bundle that calls create_order", () => {
    const html = WIDGETS.orderForm.html;
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<title>Stockroom order form</title>");

    // Every script and stylesheet is inline: no tags point at separate files.
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref\s*=/i);

    // The inline code does not import or load external assets.
    expect(html).not.toMatch(/url\(\s*["']?https?:/i);
    expect(html).not.toMatch(/\bfrom\s*["']https?:/i);
    expect(html).not.toMatch(/\bimport\s*\(\s*["']https?:/i);

    // React, the form styles and the create_order tool call are bundled inline.
    expect(html).toMatch(/<script type="module"[^>]*>[\s\S]+<\/script>/);
    expect(html).toMatch(/<style[^>]*>[\s\S]+<\/style>/);
    expect(html).toContain("order-widget");
    expect(html).toContain("create_order");
    expect(html).toContain("callServerTool");
    expect(html).not.toContain("window.openai");
  });

  it("lists the widget as a ui:// resource with the MCP Apps MIME type and CSP", async () => {
    const reply = await rpc(await listResources(900));
    expect(reply.error).toBeUndefined();
    const entry = reply.result.resources.find((r: { uri: string }) => r.uri === WIDGET.uri);
    expect(entry).toBeDefined();
    expect(entry.name).toBe(WIDGET.name);
    expect(entry.mimeType).toBe(MIME_TYPE);
    expect(entry._meta?.ui?.csp).toEqual(DENY_ALL_CSP);
  });

  it("reads the widget's HTML with the MCP Apps MIME type and deny-all CSP", async () => {
    const reply = await rpc(await readResource(901, WIDGET.uri));
    expect(reply.error).toBeUndefined();
    const content = reply.result.contents[0];
    expect(content.uri).toBe(WIDGET.uri);
    expect(content.mimeType).toBe(MIME_TYPE);
    expect(content.text).toBe(WIDGET.html);
    expect(content.text.length).toBeGreaterThan(0);
    expect(content._meta?.ui?.csp).toEqual({
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    });
  });
});
