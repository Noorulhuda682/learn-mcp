import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared/base.css";
import "./order-form.css";
import { useSafeAreaInsets } from "../shared/theme";
import {
  classifyToolResult,
  createEmptyOrderDraft,
  draftFromToolInput,
  MAX_ORDER_ITEMS,
  submitOrder,
  type CreatedOrder,
  type OrderFormDraft,
  type OrderFormPhase,
} from "./data";
import { OrderFormView } from "./OrderFormView";

// OrderForm is linked to create_order and submits new orders back to the
// server with app.callServerTool(). It uses only standard MCP Apps APIs.
function OrderFormApp() {
  const [draft, setDraft] = useState<OrderFormDraft>(createEmptyOrderDraft);
  const [phase, setPhase] = useState<OrderFormPhase>("loading");
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [order, setOrder] = useState<CreatedOrder | undefined>(undefined);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "Stockroom Order Form", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      // Register before connect() so the initial input and result are not missed.
      createdApp.addEventListener("toolinput", (params) => {
        const prefilled = draftFromToolInput(params.arguments);
        if (prefilled) setDraft(prefilled);
      });
      createdApp.addEventListener("toolresult", (result) => {
        const classified = classifyToolResult(result);
        if (classified.status === "success") {
          setOrder(classified.order);
          setMessage(undefined);
          setPhase("success");
        } else {
          setOrder(undefined);
          setMessage(classified.message);
          setPhase("error");
        }
      });
      createdApp.addEventListener("toolcancelled", (params) => {
        setOrder(undefined);
        setMessage(params.reason ?? "The order request was cancelled.");
        setPhase("error");
      });
    },
  });

  // Apply the host's theme, CSS variables and fonts, plus its safe-area insets.
  useHostStyles(app, app?.getHostContext());
  useSafeAreaInsets(app);

  useEffect(() => {
    if (isConnected) {
      setPhase((current) => (current === "loading" ? "idle" : current));
    }
  }, [isConnected]);

  async function handleSubmit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (phase === "submitting") return;
    if (!app) {
      setOrder(undefined);
      setMessage("Could not reach the host to create the order. Try again in a moment.");
      setPhase("error");
      return;
    }
    setMessage(undefined);
    setPhase("submitting");
    const outcome = await submitOrder(app, draft);
    if (outcome.status === "success") {
      setOrder(outcome.order);
      setMessage(outcome.message);
      setPhase("success");
    } else {
      setOrder(undefined);
      setMessage(outcome.message);
      setPhase("error");
    }
  }

  const actions = {
    onCustomerIdChange: (value: string) =>
      setDraft((current) => ({ ...current, customerId: value })),
    onOrderDateChange: (value: string) =>
      setDraft((current) => ({ ...current, orderDate: value })),
    onItemProductChange: (index: number, value: string) =>
      setDraft((current) => ({
        ...current,
        items: current.items.map((item, itemIndex) =>
          itemIndex === index ? { ...item, productId: value } : item,
        ),
      })),
    onItemQuantityChange: (index: number, value: string) =>
      setDraft((current) => ({
        ...current,
        items: current.items.map((item, itemIndex) =>
          itemIndex === index ? { ...item, quantity: value } : item,
        ),
      })),
    onAddItem: () =>
      setDraft((current) =>
        current.items.length >= MAX_ORDER_ITEMS
          ? current
          : { ...current, items: [...current.items, { productId: "", quantity: "1" }] },
      ),
    onRemoveItem: (index: number) =>
      setDraft((current) =>
        current.items.length <= 1
          ? current
          : { ...current, items: current.items.filter((_, itemIndex) => itemIndex !== index) },
      ),
    onSubmit: handleSubmit,
    onReset: () => {
      setDraft(createEmptyOrderDraft());
      setOrder(undefined);
      setMessage(undefined);
      setPhase("idle");
    },
  };

  if (error) {
    return (
      <OrderFormView
        state={{
          phase: "error",
          draft,
          message: `Could not connect to the host: ${error.message}`,
        }}
      />
    );
  }

  if (!isConnected) {
    return <OrderFormView state={{ phase: "loading", draft }} />;
  }

  return (
    <OrderFormView
      state={{
        phase,
        draft,
        ...(message !== undefined ? { message } : {}),
        ...(order !== undefined ? { order } : {}),
      }}
      actions={actions}
    />
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("OrderForm widget HTML is missing #root.");

createRoot(root).render(
  <StrictMode>
    <OrderFormApp />
  </StrictMode>,
);
