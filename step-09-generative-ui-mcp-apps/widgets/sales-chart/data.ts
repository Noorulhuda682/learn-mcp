// The SalesChart widget receives a standard MCP tool result from
// get_sales_summary. Parsing stays separate from React so every state can be
// unit-tested without a DOM.

export type SalesChartGroup = "month" | "product" | "customer";

export type SalesBucket = {
  key: string;
  total: string;
};

export type SalesChartData = {
  summary: SalesBucket[];
  group: SalesChartGroup;
};

export type SalesChartViewState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: SalesChartData };

type ToolResultLike = {
  isError?: boolean;
  structuredContent?: unknown;
  content?: ReadonlyArray<{ type?: string; text?: string }>;
};

const GROUPS = ["month", "product", "customer"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGroup(value: unknown): value is SalesChartGroup {
  return typeof value === "string" && (GROUPS as readonly string[]).includes(value);
}

export function parseSalesChartData(value: unknown): SalesChartData | null {
  if (!isRecord(value) || !Array.isArray(value.summary) || !isGroup(value.group)) {
    return null;
  }
  const summary: SalesBucket[] = [];
  for (const item of value.summary) {
    if (!isRecord(item) || typeof item.key !== "string" || typeof item.total !== "string") {
      return null;
    }
    summary.push({ key: item.key, total: item.total });
  }
  return { summary, group: value.group };
}

function errorText(result: ToolResultLike): string {
  const text = (result.content ?? [])
    .filter(
      (block): block is { type: "text"; text: string } =>
        block?.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n")
    .trim();
  return text || "The sales summary request failed.";
}

// Reads either an MCP error result or the structuredContent get_sales_summary
// returns. Every string stays plain data and is rendered as React text.
export function classifyToolResult(result: unknown): SalesChartViewState {
  if (!isRecord(result)) {
    return { status: "error", message: "The sales summary result could not be read." };
  }
  const toolResult = result as ToolResultLike;
  if (toolResult.isError === true) {
    return { status: "error", message: errorText(toolResult) };
  }
  const data = parseSalesChartData(toolResult.structuredContent);
  if (!data) {
    return {
      status: "error",
      message: "The sales summary result did not include the expected summary data.",
    };
  }
  return { status: "ready", data };
}

export function groupLabel(group: SalesChartGroup): string {
  if (group === "month") return "By month";
  if (group === "product") return "By product";
  return "By customer";
}

export function formatTotal(total: string): string {
  // Totals are decimal strings from the database. Prefix the currency without
  // converting through a float. Anything else is shown as received text.
  return /^-?\d+(?:\.\d+)?$/.test(total) ? `$${total}` : total;
}

export function numericTotal(total: string): number {
  if (!/^-?\d+(?:\.\d+)?$/.test(total)) return 0;
  const value = Number(total);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function shortLabel(key: string): string {
  return key.length > 12 ? `${key.slice(0, 11)}…` : key;
}
