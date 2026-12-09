import { exports } from "cloudflare:workers";
import { signInNewUser } from "./sign-in";

// The MCP endpoint of the Worker under test, called through its own fetch handler.
export const MCP_URL = "https://example.com/mcp";

// Every 2026-07-28 request carries its protocol version and client capabilities in _meta.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "0.0.1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

// One signed-in user for each test file, so every call carries a real access token
// issued by the server. The first call signs the user in; later calls reuse the token.
let session: ReturnType<typeof signInNewUser> | undefined;
export function currentUser() {
  session ??= signInNewUser();
  return session;
}

// Sends one MCP request through the Worker's fetch handler, with the signed-in user's token.
async function send(id: number, method: string, params: Record<string, unknown>, mcpName?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
    Authorization: `Bearer ${(await currentUser()).accessToken}`,
  };
  if (mcpName) headers["Mcp-Name"] = mcpName;
  return exports.default.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
    }),
  );
}

export function callTool(id: number, name: string, args: Record<string, unknown>): Promise<Response> {
  return send(id, "tools/call", { name, arguments: args }, name);
}

export function listTools(id: number): Promise<Response> {
  return send(id, "tools/list", {});
}

// resources/list has no arguments. The reply lists every note the template can produce.
export function listResources(id: number): Promise<Response> {
  return send(id, "resources/list", {});
}

// resources/read takes a URI. The Streamable HTTP binding also repeats it in Mcp-Name.
export function readResource(id: number, uri: string): Promise<Response> {
  return send(id, "resources/read", { uri }, uri);
}

// prompts/list has no arguments. It lists each prompt and the arguments it accepts.
export function listPrompts(id: number): Promise<Response> {
  return send(id, "prompts/list", {});
}

// prompts/get takes the prompt's name and its string arguments. Mcp-Name repeats the name.
export function getPrompt(id: number, name: string, args: Record<string, string> = {}): Promise<Response> {
  return send(id, "prompts/get", { name, arguments: args }, name);
}

export type ToolReply = {
  id: number;
  result: {
    isError?: boolean;
    structuredContent?: Record<string, any>;
    content: { type: string; text: string }[];
  };
};

export async function readReply(response: Response): Promise<ToolReply> {
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as ToolReply;
}
