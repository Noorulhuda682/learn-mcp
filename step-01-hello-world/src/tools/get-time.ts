import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const GetTimeInput = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "timezone must not be empty")
    .max(64, "timezone must be 64 characters or fewer")
    .optional()
    .describe(
      "An IANA time zone name such as 'Asia/Karachi', 'America/New_York' or 'Europe/London'. Leave it out for UTC. Do not use abbreviations such as 'PKT' or 'EST'.",
    ),
});

const GetTimeOutput = z.object({
  timezone: z.string().describe("The IANA time zone the local time is in."),
  localTime: z.string().describe("The current time in that time zone, in words."),
  utcTime: z.string().describe("The current time in UTC, as an ISO 8601 string."),
});

// Returns true when the runtime knows the time zone. Intl throws a RangeError for unknown names.
function isKnownTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time, optionally in a given IANA time zone. Use this when the user asks what time or date it is somewhere. Leave timezone out to get UTC.",
      inputSchema: GetTimeInput,
      outputSchema: GetTimeOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";

      // A bad time zone is a recoverable error, not a crash. Returning isError lets the
      // model read the message and try again with a valid IANA name.
      if (!isKnownTimeZone(zone)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${zone}". Use an IANA name such as "Asia/Karachi" or "America/New_York", or leave timezone out for UTC.`,
            },
          ],
        };
      }

      const now = new Date();
      const localTime = now.toLocaleString("en-US", {
        timeZone: zone,
        dateStyle: "full",
        timeStyle: "long",
      });
      // localTime already names the zone (e.g. "GMT+5" or "UTC"), so the text reply is just that.
      return {
        content: [{ type: "text", text: localTime }],
        structuredContent: { timezone: zone, localTime, utcTime: now.toISOString() },
      };
    },
  );
}
