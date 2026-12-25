import { exports } from "cloudflare:workers";
import { currentUser as defaultUser, signInNewUser, type TestUser } from "./sign-in";

// The MCP endpoint of the Worker under test, called through its own fetch handler.
export const MCP_URL = "https://example.com/mcp";

// Every 2026-07-28 request carries its protocol version and client capabilities in _meta.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "0.0.1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

// The signed-in user for each test file, so calls without a named user carry a real
// access token issued by the server. Tests that need several users use the *As functions.
export function currentUser(): Promise<TestUser> {
  return defaultUser();
}

// Sends one MCP request through the Worker's fetch handler, with the token of `user`
// (or of the default signed-in user when none is given).
async function send(
  user: TestUser | undefined,
  id: number,
  method: string,
  params: Record<string, unknown>,
  mcpName?: string,
): Promise<Response> {
  const who = user ?? (await currentUser());
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
    Authorization: `Bearer ${who.accessToken}`,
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
  return send(undefined, id, "tools/call", { name, arguments: args }, name);
}

// The same call, made as a named user (for tests with more than one user).
export function callToolAs(user: TestUser, id: number, name: string, args: Record<string, unknown>): Promise<Response> {
  return send(user, id, "tools/call", { name, arguments: args }, name);
}

export function listTools(id: number): Promise<Response> {
  return send(undefined, id, "tools/list", {});
}

// server/discover is how a 2026-07-28 client reads the server's capabilities.
export function discover(id: number, user?: TestUser): Promise<Response> {
  return send(user, id, "server/discover", {});
}

// skills/list enumerates the skills served to the caller's company.
export function listSkills(id: number): Promise<Response> {
  return send(undefined, id, "skills/list", {});
}

export function listSkillsAs(user: TestUser, id: number): Promise<Response> {
  return send(user, id, "skills/list", {});
}

// skills/get returns one skill's entry by its SKILL.md URI.
export function getSkill(id: number, uri: string): Promise<Response> {
  return send(undefined, id, "skills/get", { uri });
}

export function getSkillAs(user: TestUser, id: number, uri: string): Promise<Response> {
  return send(user, id, "skills/get", { uri });
}

// resources/list has no arguments. The reply lists every note the template can produce.
export function listResources(id: number): Promise<Response> {
  return send(undefined, id, "resources/list", {});
}

export function listResourcesAs(user: TestUser, id: number): Promise<Response> {
  return send(user, id, "resources/list", {});
}

// resources/read takes a URI. The Streamable HTTP binding also repeats it in Mcp-Name.
export function readResource(id: number, uri: string): Promise<Response> {
  return send(undefined, id, "resources/read", { uri }, uri);
}

// The same read, made as a named user.
export function readResourceAs(user: TestUser, id: number, uri: string): Promise<Response> {
  return send(user, id, "resources/read", { uri }, uri);
}

// prompts/list has no arguments. It lists each prompt and the arguments it accepts.
export function listPrompts(id: number): Promise<Response> {
  return send(undefined, id, "prompts/list", {});
}

// prompts/get takes the prompt's name and its string arguments. Mcp-Name repeats the name.
export function getPrompt(id: number, name: string, args: Record<string, string> = {}): Promise<Response> {
  return send(undefined, id, "prompts/get", { name, arguments: args }, name);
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
  const body = (await response.json()) as Partial<ToolReply> & { error?: { code?: number; message?: string } };
  if (body.error) throw new Error(`JSON-RPC error ${body.error.code ?? ""}: ${body.error.message ?? "unknown"}`);
  if (!body.result || !Array.isArray(body.result.content)) {
    throw new Error(`JSON-RPC reply has no tool result: ${JSON.stringify(body)}`);
  }
  return body as ToolReply;
}

export { signInNewUser, type TestUser };
