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

// Statuses whose responses never carry a body. A Response built with a body for one
// of these throws, so they need their own return path (304 matters below).
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

// Names and suffixes that are local, private or reserved (RFC 6761, RFC 6890).
// ".arpa" covers "home.arpa"; the rest are the special-use names a public client
// could use to make the server talk to its own network.
const NON_PUBLIC_SUFFIXES = [
  "localhost",
  "local",
  "localdomain",
  "internal",
  "lan",
  "arpa",
  "test",
  "example",
  "invalid",
  "onion",
];

function refuse(reason: string): never {
  throw new Error(`CIMD fetch refused: ${reason}`);
}

function isAllowedHost(hostname: string): boolean {
  // A trailing dot is the same DNS name: "localhost." reaches the loopback address.
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  // IPv4 literal ("127.0.0.1", "2130706433"), bracketed IPv6 ("[::1]"), or any
  // colon-bearing value. The URL parser normalises hex and octal IPv4 for us.
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return false;
  // A bare name with no dot (e.g. "intranet") is not a public host.
  if (!host.includes(".")) return false;
  return !NON_PUBLIC_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export const fetchCimdMetadata: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));

  if (url.protocol !== "https:") refuse("only https URLs are allowed");
  if (url.username || url.password) refuse("credentials in the URL are not allowed");
  if (!isAllowedHost(url.hostname)) refuse(`host ${url.hostname} is not a public name`);

  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (method !== "GET" && method !== "HEAD") refuse(`method ${method} is not allowed`);

  // Keep Better Auth's abort signal (it aborts on its own timeout) and add ours.
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

  const response = await fetch(url, {
    ...init,
    // Never follow a redirect: the target would be a new, unchecked URL.
    redirect: "manual",
    signal,
  });

  // 301, 302, 303, 307 and 308 name a new URL that we have not checked, so they are
  // refused. 304 Not Modified is not a redirect: it answers the conditional request
  // Better Auth sends with If-None-Match when it revalidates a cached document, and
  // it names no new URL, so it goes back to the caller unchanged. A runtime that
  // answers a manual redirect with an opaque response (status 0), as the Fetch
  // standard describes, is refused too; Workers' Response type does not list
  // "opaqueredirect", hence the cast.
  if ((response.type as string) === "opaqueredirect") refuse("redirect not followed");
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    // Release the connection; a redirect body is never useful to us.
    await response.body?.cancel();
    refuse(`redirect (${response.status}) not followed`);
  }

  // Everything except the framing headers is passed on. Better Auth stores ETag,
  // Last-Modified and Cache-Control from the 200 to decide when to revalidate, and
  // reads the same headers from the 304 to refresh its cached entry.
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");

  // A 304 has no body to size or read. Return it as-is with its validators.
  if (NULL_BODY_STATUSES.has(response.status)) {
    return new Response(null, { status: response.status, headers });
  }

  const declared = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    await response.body?.cancel();
    refuse("metadata document is larger than 16 KB");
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

  return new Response(body, { status: response.status, headers });
};
