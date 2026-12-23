// The OrderForm widget receives a standard tool result from create_order and
// calls create_order back through the host's app.callServerTool() API.
// Parsing, validation and the submit call stay separate from React so every
// state can be unit-tested without a DOM.

export const MAX_ORDER_ITEMS = 10;

export type CreatedOrderItem = {
  productId: string;
  quantity: number;
  unitPrice: string;
};

export type CreatedOrder = {
  orderId: string;
  customerId: string;
  total: string;
  items: CreatedOrderItem[];
};

export type OrderFormItemDraft = {
  productId: string;
  quantity: string;
};

export type OrderFormDraft = {
  customerId: string;
  orderDate: string;
  items: OrderFormItemDraft[];
};

export type OrderFormPhase = "loading" | "idle" | "submitting" | "success" | "error";

export type OrderFormState = {
  phase: OrderFormPhase;
  draft: OrderFormDraft;
  message?: string;
  order?: CreatedOrder;
};

export type OrderFormActions = {
  onCustomerIdChange?: (value: string) => void;
  onOrderDateChange?: (value: string) => void;
  onItemProductChange?: (index: number, value: string) => void;
  onItemQuantityChange?: (index: number, value: string) => void;
  onAddItem?: () => void;
  onRemoveItem?: (index: number) => void;
  onSubmit?: (event: { preventDefault(): void }) => void;
  onReset?: () => void;
};

type ToolResultLike = {
  isError?: boolean;
  structuredContent?: unknown;
  content?: ReadonlyArray<{ type?: string; text?: string }>;
};

export type CreateOrderToolResult = {
  isError?: boolean;
  content?: ReadonlyArray<{ type?: string; text?: string }>;
  structuredContent?: unknown;
};

// The widget only needs the standard ext-apps callServerTool method. Keeping
// this interface narrow avoids importing browser/DOM types into unit tests.
export type OrderToolCaller = {
  callServerTool(params: {
    name: string;
    arguments: Record<string, unknown>;
  }): Promise<CreateOrderToolResult>;
};

export type OrderArguments = {
  customerId: string;
  productIds: string[];
  quantities: number[];
  orderDate?: string;
};

export type OrderSubmitOutcome =
  | { status: "success"; order: CreatedOrder; message: string }
  | { status: "error"; message: string };

export type ValidatedOrderDraft =
  | { ok: true; args: OrderArguments }
  | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function createEmptyOrderDraft(): OrderFormDraft {
  return { customerId: "", orderDate: "", items: [{ productId: "", quantity: "1" }] };
}

export function formatMoney(value: string): string {
  return /^-?\d+(?:\.\d+)?$/.test(value) ? `$${value}` : value;
}

function parseCreatedOrderItem(value: unknown): CreatedOrderItem | null {
  if (!isRecord(value)) return null;
  const { productId, quantity, unitPrice } = value;
  if (
    typeof productId !== "string" ||
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    typeof unitPrice !== "string"
  ) {
    return null;
  }
  return { productId, quantity, unitPrice };
}

export function parseCreatedOrder(value: unknown): CreatedOrder | null {
  if (!isRecord(value)) return null;
  const { orderId, customerId, total, items } = value;
  if (
    typeof orderId !== "string" ||
    typeof customerId !== "string" ||
    typeof total !== "string" ||
    !Array.isArray(items)
  ) {
    return null;
  }
  const parsedItems: CreatedOrderItem[] = [];
  for (const item of items) {
    const parsed = parseCreatedOrderItem(item);
    if (!parsed) return null;
    parsedItems.push(parsed);
  }
  return { orderId, customerId, total, items: parsedItems };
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
  return text || "The create_order request failed.";
}

// Reads the result the host sends for the create_order call that opened this
// widget. Text stays plain data and is rendered only as React text.
export function classifyToolResult(
  result: unknown,
): { status: "success"; order: CreatedOrder } | { status: "error"; message: string } {
  if (!isRecord(result)) {
    return { status: "error", message: "The create_order result could not be read." };
  }
  const toolResult = result as ToolResultLike;
  if (toolResult.isError === true) {
    return { status: "error", message: errorText(toolResult) };
  }
  const order = parseCreatedOrder(toolResult.structuredContent);
  if (!order) {
    return {
      status: "error",
      message: "The create_order result did not include the expected order data.",
    };
  }
  return { status: "success", order };
}

// Prefills the form from the standard tool-input notification when the model
// called create_order with arguments. Malformed input is ignored safely.
export function draftFromToolInput(value: unknown): OrderFormDraft | null {
  if (!isRecord(value)) return null;
  const { customerId, orderDate, productIds, quantities } = value;

  if (customerId !== undefined && typeof customerId !== "string") return null;
  if (orderDate !== undefined && typeof orderDate !== "string") return null;
  if (productIds !== undefined && !isStringArray(productIds)) return null;
  if (
    quantities !== undefined &&
    !(
      Array.isArray(quantities) &&
      quantities.every((quantity) => typeof quantity === "number")
    )
  ) {
    return null;
  }

  const ids = productIds && productIds.length > 0 ? productIds : [""];
  if (ids.length > MAX_ORDER_ITEMS) return null;
  const counts = (quantities as number[] | undefined) ?? [];
  const items = ids.map((productId, index) => {
    const quantity = counts[index];
    return {
      productId,
      quantity:
        typeof quantity === "number" && Number.isInteger(quantity) && quantity >= 1
          ? String(quantity)
          : "",
    };
  });

  return {
    customerId: typeof customerId === "string" ? customerId : "",
    orderDate: typeof orderDate === "string" ? orderDate : "",
    items,
  };
}

// Validates the form before calling create_order and turns it into the exact
// tool arguments shape (no company or user fields: those come from the token).
export function validateOrderDraft(draft: OrderFormDraft): ValidatedOrderDraft {
  const customerId = draft.customerId.trim();
  if (!customerId) {
    return { ok: false, message: "Enter a customer ID before creating the order." };
  }
  if (customerId.length > 50) {
    return { ok: false, message: "Customer ID must be 50 characters or fewer." };
  }

  if (draft.items.length === 0) {
    return { ok: false, message: "Add at least one item to the order." };
  }
  if (draft.items.length > MAX_ORDER_ITEMS) {
    return {
      ok: false,
      message: `An order can include at most ${MAX_ORDER_ITEMS} different items.`,
    };
  }

  const productIds: string[] = [];
  const quantities: number[] = [];
  const seen = new Set<string>();

  for (const [index, item] of draft.items.entries()) {
    const productId = item.productId.trim();
    if (!productId) {
      return { ok: false, message: `Enter a product ID for item ${index + 1}.` };
    }
    if (productId.length > 50) {
      return {
        ok: false,
        message: `Product ID for item ${index + 1} must be 50 characters or fewer.`,
      };
    }
    if (seen.has(productId)) {
      return {
        ok: false,
        message: `Product ID "${productId}" appears more than once. Use one line per product.`,
      };
    }
    seen.add(productId);

    const rawQuantity = item.quantity.trim();
    const quantity = /^\d+$/.test(rawQuantity) ? Number(rawQuantity) : NaN;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2_147_483_647) {
      return {
        ok: false,
        message: `Enter a whole-number quantity of 1 or more for item ${index + 1}.`,
      };
    }

    productIds.push(productId);
    quantities.push(quantity);
  }

  const orderDate = draft.orderDate.trim();
  if (orderDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) {
      return { ok: false, message: "Order date must be in YYYY-MM-DD format, or left empty." };
    }
    const parsedDate = new Date(`${orderDate}T00:00:00Z`);
    if (
      Number.isNaN(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== orderDate
    ) {
      return { ok: false, message: "Order date is not a real calendar date." };
    }
  }

  return {
    ok: true,
    args: {
      customerId,
      productIds,
      quantities,
      ...(orderDate ? { orderDate } : {}),
    },
  };
}

// Calls create_order back through the host using the standard MCP Apps API.
// Transport failures and tool-level errors both become a recoverable form
// error, and malformed structured data is rejected without throwing.
export async function submitOrder(
  caller: OrderToolCaller,
  draft: OrderFormDraft,
): Promise<OrderSubmitOutcome> {
  const validated = validateOrderDraft(draft);
  if (!validated.ok) {
    return { status: "error", message: validated.message };
  }

  let result: unknown;
  try {
    result = await caller.callServerTool({
      name: "create_order",
      arguments: validated.args as Record<string, unknown>,
    });
  } catch (err) {
    console.error(
      "create_order widget call failed:",
      err instanceof Error ? err.message : String(err),
    );
    return {
      status: "error",
      message: "Could not reach the host to create the order. Check your connection and try again.",
    };
  }

  if (!isRecord(result)) {
    return { status: "error", message: "The create_order result could not be read." };
  }
  const toolResult = result as ToolResultLike;
  if (toolResult.isError === true) {
    return { status: "error", message: errorText(toolResult) };
  }
  const order = parseCreatedOrder(toolResult.structuredContent);
  if (!order) {
    return {
      status: "error",
      message: "The create_order result did not include the expected order data.",
    };
  }
  return {
    status: "success",
    order,
    message: `Order ${order.orderId} created for customer ${order.customerId}. Total: ${formatMoney(order.total)}.`,
  };
}
