// The OrdersTable widget receives a standard MCP tool result. This module keeps
// parsing separate from React so the states can be unit-tested without a DOM.

export type OrderRow = {
  orderId: string;
  orderDate: string;
  customerId: string;
  customerName: string;
  customerCity: string;
  total: string;
  productIds: string[];
  productNames: string[];
};

export type OrdersData = {
  orders: OrderRow[];
  count: number;
  nextCursor?: string;
  hasMore: boolean;
};

export type OrdersViewState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: OrdersData };

type ToolResultLike = {
  isError?: boolean;
  structuredContent?: unknown;
  content?: ReadonlyArray<{ type?: string; text?: string }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseOrder(value: unknown): OrderRow | null {
  if (!isRecord(value)) return null;
  const {
    orderId,
    orderDate,
    customerId,
    customerName,
    customerCity,
    total,
    productIds,
    productNames,
  } = value;
  if (
    typeof orderId !== "string" ||
    typeof orderDate !== "string" ||
    typeof customerId !== "string" ||
    typeof customerName !== "string" ||
    typeof customerCity !== "string" ||
    typeof total !== "string" ||
    !isStringArray(productIds) ||
    !isStringArray(productNames)
  ) {
    return null;
  }
  return {
    orderId,
    orderDate,
    customerId,
    customerName,
    customerCity,
    total,
    productIds,
    productNames,
  };
}

export function parseOrdersData(value: unknown): OrdersData | null {
  if (!isRecord(value) || !Array.isArray(value.orders)) return null;
  const orders: OrderRow[] = [];
  for (const item of value.orders) {
    const order = parseOrder(item);
    if (!order) return null;
    orders.push(order);
  }
  const hasMore = typeof value.hasMore === "boolean" ? value.hasMore : false;
  const nextCursor =
    typeof value.nextCursor === "string" && value.nextCursor.length > 0
      ? value.nextCursor
      : undefined;
  return {
    orders,
    count: orders.length,
    ...(nextCursor ? { nextCursor } : {}),
    hasMore,
  };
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
  return text || "The orders request failed.";
}

// Reads either an MCP error result or the structuredContent list_orders returns.
// Every string stays plain data; rendering happens as React text, never HTML.
export function classifyToolResult(result: unknown): OrdersViewState {
  if (!isRecord(result)) {
    return { status: "error", message: "The orders result could not be read." };
  }
  const toolResult = result as ToolResultLike;
  if (toolResult.isError === true) {
    return { status: "error", message: errorText(toolResult) };
  }
  const data = parseOrdersData(toolResult.structuredContent);
  if (!data) {
    return {
      status: "error",
      message: "The orders result did not include the expected order data.",
    };
  }
  return { status: "ready", data };
}
