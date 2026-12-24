import { useEffect } from "react";
import type { App, McpUiHostContext } from "@modelcontextprotocol/ext-apps";

// The host reports mobile safe-area insets (notches, rounded corners and the
// composer overlay) in pixels as part of host context. Copy them onto CSS custom
// properties so widgets only need normal CSS to stay out of the host's way.
const SAFE_AREA_PROPERTIES = [
  ["top", "--mcp-safe-area-top"],
  ["right", "--mcp-safe-area-right"],
  ["bottom", "--mcp-safe-area-bottom"],
  ["left", "--mcp-safe-area-left"],
] as const;

export type SafeAreaInsets = NonNullable<McpUiHostContext["safeAreaInsets"]>;

// Applies one full set of insets. Never negative or omitted edges become 0.
export function applySafeAreaInsets(insets: SafeAreaInsets): void {
  const root = document.documentElement;
  for (const [edge, property] of SAFE_AREA_PROPERTIES) {
    root.style.setProperty(property, `${Math.max(0, insets[edge])}px`);
  }
}

// Applies the host's current safe-area insets and keeps them in sync when the
// host sends a host-context change. Host changes are partial updates, so only
// touch the CSS variables when the notification actually carries insets.
export function useSafeAreaInsets(app: App | null): void {
  useEffect(() => {
    if (!app) return;
    const apply = (context: McpUiHostContext) => {
      if (context.safeAreaInsets) applySafeAreaInsets(context.safeAreaInsets);
    };
    apply(app.getHostContext() ?? {});
    app.addEventListener("hostcontextchanged", apply);
    return () => app.removeEventListener("hostcontextchanged", apply);
  }, [app]);
}
