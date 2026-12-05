import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// The input and output schemas are the tool's contract. Zod gives us the TypeScript
// type, the runtime check on each call and the JSON Schema the model reads in tools/list.
const GreetInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "name must not be empty")
    .max(100, "name must be 100 characters or fewer")
    .describe("The person to greet, for example 'Ayesha'. Use their first name or the name they gave you."),
});

const GreetOutput = z.object({
  greeting: z.string().describe("The greeting text, which also appears in the text content."),
});

// Registers the greet tool on the server that createServer() builds for this request.
export function registerGreet(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet a person",
      description:
        "Return a friendly greeting for a person by name. Use this when the user asks to say hello or greet someone. It does not look anything up.",
      inputSchema: GreetInput,
      outputSchema: GreetOutput,
      // Greeting does not change any data and does not reach outside services.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! It's good to meet you.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );
}
