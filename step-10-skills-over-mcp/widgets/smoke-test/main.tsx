import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  useApp,
  useHostStyles,
} from "@modelcontextprotocol/ext-apps/react";
import "../shared/base.css";
import { useSafeAreaInsets } from "../shared/theme";

// Minimal React widget that proves the build pipeline and host connection. It
// uses only the standard MCP Apps React hooks, so it works in any host that
// implements the MCP Apps extension.
function SmokeTestWidget() {
  const { app, isConnected, error } = useApp({
    appInfo: { name: "Stockroom Smoke Test", version: "1.0.0" },
    capabilities: {},
  });

  // Apply the host's theme, CSS variables and fonts, plus its safe-area insets.
  useHostStyles(app, app?.getHostContext());
  useSafeAreaInsets(app);

  if (error) {
    return (
      <main className="widget-shell">
        <p className="widget-error">Widget error: {error.message}</p>
      </main>
    );
  }

  if (!isConnected) {
    return (
      <main className="widget-shell">
        <p>Connecting to host…</p>
      </main>
    );
  }

  return (
    <main className="widget-shell">
      <h1>Stockroom widget pipeline</h1>
      <p>The widget bundle loaded and connected to the host.</p>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget HTML is missing #root.");

createRoot(root).render(
  <StrictMode>
    <SmokeTestWidget />
  </StrictMode>,
);
