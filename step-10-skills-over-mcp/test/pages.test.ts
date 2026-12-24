import { describe, expect, it } from "vitest";
import { consentPage, loginPage, redirectHostFromOAuthQuery } from "../src/auth/pages";

describe("the redirect host shown on the consent screen", () => {
  it("shows only the hostname the code will be sent to", () => {
    const query = new URLSearchParams({
      client_id: "https://app.example.com/client.json",
      redirect_uri: "https://app.example.com:8443/callback?next=/home",
      state: "abc",
    }).toString();
    expect(redirectHostFromOAuthQuery(query)).toBe("app.example.com");
  });

  it("returns nothing when the request has no usable redirect_uri", () => {
    expect(redirectHostFromOAuthQuery("state=abc")).toBeNull();
    expect(redirectHostFromOAuthQuery("redirect_uri=not%20a%20url")).toBeNull();
  });

  it("does not show a hostname the URL parser rejects", async () => {
    const query = "redirect_uri=https%3A%2F%2F%3Cb%3Eevil%3C%2Fb%3E.example%2Fcb";
    const html = await consentPage(query).text();
    expect(html).not.toContain("<b>evil</b>");
    expect(html).toContain("an address it did not state");
  });
});

describe("the pages keep the query string as data", () => {
  // A value containing a closing script tag must not end the block early. The query
  // string reaches the page percent-encoded, so this is a guard against a future
  // change that decodes it: the test calls the page directly with the raw value.
  const hostile = "state=</script><script>alert(1)</script>&redirect_uri=https%3A%2F%2Fapp.example.com%2Fcb";

  it("does not let loginPage's query break out of its script", async () => {
    const html = await loginPage(hostile).text();
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script\\u003e");
  });

  it("does not let consentPage's query break out of its script", async () => {
    const html = await consentPage(hostile).text();
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script\\u003e");
  });
});
