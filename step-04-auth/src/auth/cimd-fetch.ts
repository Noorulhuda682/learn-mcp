import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Fetches a client's Client ID Metadata Document (the URL the client uses as its
// client_id). The server fetches a URL that a stranger chose, so this fetch must
// refuse anything that could reach inside the network. Better Auth's own Node
// fetcher pins DNS answers, but it uses node:dns and node:https, which Workers
// don't have. This version enforces what it can on Workers:
//   - https only, no credentials in the URL
//   - no IP literals and no local or internal host names
//   - redirects are refused, not followed
//   - a 5-second timeout and a 16 KB body cap
// Known gap: Workers do not let us pin the resolved IP address, so DNS rebinding
// is not fully blocked here. See the step README's Security note.

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 16 * 1024;

function refuse(reason: string): never {
  throw new Error(`CIMD fetch refused: ${reason}`);
}

function isAllowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  // IPv4 or IPv6 literal (contains digits-and-dots only, or a colon).
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return false;
  // Local and internal names.
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")) return false;
  // A bare name with no dot (e.g. "intranet") is not a public host.
  return host.includes(".");
}

export const fetchCimdMetadata: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));

  if (url.protocol !== "https:") refuse("only https URLs are allowed");
  if (url.username || url.password) refuse("credentials in the URL are not allowed");
  if (!isAllowedHost(url.hostname)) refuse(`host ${url.hostname} is not a public name`);

  const response = await fetch(url, {
    ...init,
    // Never follow a redirect: the target would be a new, unchecked URL.
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (response.status >= 300 && response.status < 400) {
    refuse(`redirect (${response.status}) not followed`);
  }

  // Read at most MAX_BYTES, so a huge document can't exhaust the Worker's memory.
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel();
        refuse("metadata document is larger than 16 KB");
      }
      chunks.push(value);
    }
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new Response(body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
};
