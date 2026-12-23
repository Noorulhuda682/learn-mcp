import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import "../shared/base.css";
import "./sales-chart.css";
import { useSafeAreaInsets } from "../shared/theme";
import { classifyToolResult, type SalesChartViewState } from "./data";
import { SalesChartView } from "./SalesChartView";

// SalesChart displays the result of the get_sales_summary tool. It uses only
// the standard MCP Apps hooks and events, so it works in any MCP Apps host.
function SalesChartApp() {
  const [state, setState] = useState<SalesChartViewState>({ status: "loading" });
  const { app, isConnected, error } = useApp({
    appInfo: { name: "Stockroom Sales Chart", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      // Register before connect() so the initial tool result is never missed.
      createdApp.addEventListener("toolresult", (result) => {
        setState(classifyToolResult(result));
      });
      createdApp.addEventListener("toolcancelled", (params) => {
        setState({
          status: "error",
          message: params.reason ?? "The sales summary request was cancelled.",
        });
      });
    },
  });

  // Apply the host's theme, CSS variables and fonts, plus its safe-area insets.
  useHostStyles(app, app?.getHostContext());
  useSafeAreaInsets(app);

  if (error) {
    return (
      <SalesChartView
        state={{
          status: "error",
          message: `Could not connect to the host: ${error.message}`,
        }}
      />
    );
  }

  if (!isConnected) {
    return <SalesChartView state={{ status: "loading" }} />;
  }

  return <SalesChartView state={state} />;
}

const root = document.getElementById("root");
if (!root) throw new Error("SalesChart widget HTML is missing #root.");

createRoot(root).render(
  <StrictMode>
    <SalesChartApp />
  </StrictMode>,
);
