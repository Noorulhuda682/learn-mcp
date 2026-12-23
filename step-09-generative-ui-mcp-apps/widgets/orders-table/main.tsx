import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared/base.css";
import "./orders-table.css";
import { useSafeAreaInsets } from "../shared/theme";
import { classifyToolResult, type OrdersViewState } from "./data";
import { OrdersTableView } from "./OrdersTableView";

// OrdersTable displays the result of the list_orders tool. It uses only the
// standard MCP Apps hooks and events, so it works in any MCP Apps host.
function OrdersTableApp() {
  const [state, setState] = useState<OrdersViewState>({ status: "loading" });
  const { app, isConnected, error } = useApp({
    appInfo: { name: "Stockroom Orders Table", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      // Register before connect() so the initial tool result is never missed.
      createdApp.addEventListener("toolresult", (result) => {
        setState(classifyToolResult(result));
      });
      createdApp.addEventListener("toolcancelled", (params) => {
        setState({
          status: "error",
          message: params.reason ?? "The orders request was cancelled.",
        });
      });
    },
  });

  // Apply the host's theme, CSS variables and fonts, plus its safe-area insets.
  useHostStyles(app, app?.getHostContext());
  useSafeAreaInsets(app);

  if (error) {
    return (
      <OrdersTableView
        state={{
          status: "error",
          message: `Could not connect to the host: ${error.message}`,
        }}
      />
    );
  }

  if (!isConnected) {
    return <OrdersTableView state={{ status: "loading" }} />;
  }

  return <OrdersTableView state={state} />;
}

const root = document.getElementById("root");
if (!root) throw new Error("OrdersTable widget HTML is missing #root.");

createRoot(root).render(
  <StrictMode>
    <OrdersTableApp />
  </StrictMode>,
);
