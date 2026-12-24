import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCimdMetadata } from "../src/auth/cimd-fetch";

// These tests replace the global fetch, so the fetcher runs exactly as it would
// against a real server: we only control the status, headers and body it answers
// with. Each test checks the request the fetcher made as well as its result.

const CLIENT_ID = "https://client.example.org/oauth/client-metadata.json";

type Call = { input: RequestInfo | URL; init?: RequestInit };

// Answers every fetch with one status, and records what was asked for.
function stubFetch(status: number, headers: Record<string, string> = {}, body: string | null = null): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init });
    return new Response(body, { status, headers });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("refuses redirects", () => {
  // Every redirect status a client's host could answer with. Following any of them
  // would send the request to a URL that the checked client_id did not name.
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect without following it`, async () => {
      const calls = stubFetch(status, { location: "https://elsewhere.example/steal.json" });

      await expect(fetchCimdMetadata(CLIENT_ID, { headers: { accept: "application/json" } })).rejects.toThrow(
        `redirect (${status}) not followed`,
      );

      // One request only: no second fetch to the Location, and redirect handling
      // is left to us ("manual") rather than to the runtime.
      expect(calls).toHaveLength(1);
      expect(calls[0].init?.redirect).toBe("manual");
      expect(String(calls[0].input)).toBe(CLIENT_ID);
    });
  }

  it("refuses an opaque manual redirect", async () => {
    // Some runtimes hide a manual redirect behind an opaque response (status 0).
    vi.stubGlobal("fetch", async () => ({ type: "opaqueredirect", status: 0, headers: new Headers() }));

    await expect(fetchCimdMetadata(CLIENT_ID)).rejects.toThrow("redirect not followed");
  });
});

describe("lets 304 Not Modified through", () => {
  it("returns the 304 with its validators so the cached document can be reused", async () => {
    const calls = stubFetch(304, {
      etag: '"v2-abc"',
      "last-modified": "Wed, 09 Dec 2026 10:00:00 GMT",
      "cache-control": "max-age=3600",
    });

    const response = await fetchCimdMetadata(CLIENT_ID, { headers: { "If-None-Match": '"v1-xyz"' } });

    expect(response.status).toBe(304);
    expect(response.body).toBeNull();
    expect(response.headers.get("etag")).toBe('"v2-abc"');
    expect(response.headers.get("last-modified")).toBe("Wed, 09 Dec 2026 10:00:00 GMT");
    expect(response.headers.get("cache-control")).toBe("max-age=3600");

    // The conditional request the plugin builds must reach the client's server.
    const sent = new Headers(calls[0].init?.headers);
    expect(sent.get("if-none-match")).toBe('"v1-xyz"');
  });
});

describe("passes a normal document through", () => {
  it("keeps the body, the content type and the cache validators Better Auth stores", async () => {
    const body = JSON.stringify({ client_id: CLIENT_ID, client_name: "Test client", redirect_uris: [] });
    stubFetch(200, {
      "content-type": "application/json",
      etag: '"v1-xyz"',
      "cache-control": "public, max-age=60",
    }, body);

    const response = await fetchCimdMetadata(CLIENT_ID);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("etag")).toBe('"v1-xyz"');
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(await response.text()).toBe(body);
  });

  it("refuses a document over 16 KB without reading it whole", async () => {
    stubFetch(200, { "content-type": "application/json" }, "x".repeat(16 * 1024 + 1));
    await expect(fetchCimdMetadata(CLIENT_ID)).rejects.toThrow("larger than 16 KB");
  });
});

describe("refuses unsafe URLs before fetching", () => {
  const cases: [string, string][] = [
    ["http://client.example.org/meta.json", "only https URLs are allowed"],
    ["https://user:pass@client.example.org/meta.json", "credentials in the URL are not allowed"],
    ["https://127.0.0.1/meta.json", "is not a public name"],
    ["https://[::1]/meta.json", "is not a public name"],
    ["https://localhost/meta.json", "is not a public name"],
    ["https://localhost./meta.json", "is not a public name"],
    ["https://intranet/meta.json", "is not a public name"],
    ["https://printer.local/meta.json", "is not a public name"],
    ["https://metadata.internal/meta.json", "is not a public name"],
  ];

  for (const [url, reason] of cases) {
    it(`refuses ${url}`, async () => {
      const calls = stubFetch(200, { "content-type": "application/json" }, "{}");
      await expect(fetchCimdMetadata(url)).rejects.toThrow(reason);
      expect(calls).toHaveLength(0);
    });
  }
});
