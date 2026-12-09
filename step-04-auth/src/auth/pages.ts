// Minimal sign-in and consent pages, served by this Worker. Better Auth's mcp()
// plugin sends the user here during the OAuth flow and passes the original
// authorization request in `oauth_query`. Plain HTML and a little script keep the
// flow readable for learners. The design comes later, in the widget steps.

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Shows where the client will send the user back to. The MCP spec says the consent
// screen must show this host, so the user can see where the code is going.
export function redirectHostFromOAuthQuery(oauthQuery: string): string | null {
  try {
    const inner = new URLSearchParams(oauthQuery).get("redirect_uri");
    return inner ? new URL(inner).hostname : null;
  } catch {
    return null;
  }
}

function page(title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
  label { display: block; margin-top: 0.75rem; }
  input { width: 100%; padding: 0.5rem; box-sizing: border-box; margin-top: 0.25rem; }
  button { margin-top: 1rem; padding: 0.5rem 1rem; }
  .error { color: #b00020; min-height: 1.5rem; }
  .muted { color: #555; font-size: 0.9rem; }
</style>
</head>
<body>
${body}
</body>
</html>`;
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

// Email and password sign-in, plus a sign-up option for new learners. After signing
// in, the page asks Better Auth to continue the authorization request.
export function loginPage(oauthQuery: string): Response {
  const q = escapeHtml(oauthQuery);
  return page(
    "Sign in to Stockroom notes",
    `<h1>Sign in</h1>
<p class="muted">Sign in to connect your AI app to the Stockroom notes server.</p>
<form id="auth">
  <label>Name (sign-up only)<input name="name" autocomplete="name"></label>
  <label>Email<input name="email" type="email" required autocomplete="email"></label>
  <label>Password<input name="password" type="password" required minlength="8" autocomplete="current-password"></label>
  <button type="submit" id="go">Sign in</button>
  <button type="button" id="toggle">Create an account instead</button>
  <p class="error" id="error"></p>
</form>
<script>
  const oauthQuery = ${JSON.stringify(oauthQuery)};
  let signUp = false;
  const form = document.getElementById("auth");
  const error = document.getElementById("error");
  document.getElementById("toggle").onclick = () => {
    signUp = !signUp;
    form.name.parentElement.style.display = signUp ? "block" : "none";
    document.getElementById("go").textContent = signUp ? "Create account" : "Sign in";
    document.getElementById("toggle").textContent = signUp ? "Sign in instead" : "Create an account instead";
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    error.textContent = "";
    const data = Object.fromEntries(new FormData(form));
    const path = signUp ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
    const body = signUp ? { name: data.name || data.email, email: data.email, password: data.password } : { email: data.email, password: data.password };
    const signedIn = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!signedIn.ok) { error.textContent = "Could not sign in. Check your email and password."; return; }
    // Resume the authorization request. The server answers with where to go next.
    const next = await fetch("/api/auth/oauth2/continue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }) });
    const result = await next.json().catch(() => ({}));
    const target = result.url || result.redirect || result.redirectTo;
    if (target) window.location.href = target; else error.textContent = "Sign-in finished but no next step was returned.";
  };
</script>`,
  );
}

// The consent screen: the user approves or refuses the client.
export function consentPage(oauthQuery: string): Response {
  const host = redirectHostFromOAuthQuery(oauthQuery);
  return page(
    "Allow access",
    `<h1>Allow access?</h1>
<p>An AI app wants to use the Stockroom notes server on your behalf.</p>
<p class="muted">After you allow, the app will receive a code and send it to <strong>${escapeHtml(host ?? "an address it did not state")}</strong>.</p>
<form id="consent">
  <button type="submit" name="accept" value="true">Allow</button>
  <button type="submit" name="accept" value="false">Refuse</button>
  <p class="error" id="error"></p>
</form>
<script>
  const oauthQuery = ${JSON.stringify(oauthQuery)};
  document.getElementById("consent").onsubmit = async (event) => {
    event.preventDefault();
    const accept = event.submitter.value === "true";
    const response = await fetch("/api/auth/oauth2/consent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accept, oauth_query: oauthQuery }) });
    const result = await response.json().catch(() => ({}));
    const target = result.url || result.redirect || result.redirectTo;
    if (target) window.location.href = target; else document.getElementById("error").textContent = "Could not record your choice. Try again.";
  };
</script>`,
  );
}

// The company picker. It runs after sign-in, before consent. The user chooses one of
// their companies; the page makes it the session's active company, then resumes the
// authorization request. The server checks membership again on every request, so a
// company the user does not belong to can never be used here.
export function choosePage(oauthQuery: string): Response {
  return page(
    "Choose a company",
    `<h1>Choose a company</h1>
<p class="muted">The AI app will act for the company you pick. You can connect again later to pick another.</p>
<div id="companies"></div>
<p class="error" id="error"></p>
<script>
  const oauthQuery = ${JSON.stringify(oauthQuery)};
  const list = document.getElementById("companies");
  const error = document.getElementById("error");
  const postJson = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  async function choose(organizationId) {
    error.textContent = "";
    const picked = await postJson("/api/auth/organization/set-active", { organizationId });
    if (!picked.ok) { error.textContent = "Could not choose that company. Try again."; return; }
    const next = await postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: oauthQuery });
    const result = await next.json().catch(() => ({}));
    const target = result.url || result.redirect || result.redirectTo;
    if (target) window.location.href = target; else error.textContent = "No next step was returned. Try again.";
  }
  (async () => {
    const response = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
    const companies = response.ok ? await response.json() : [];
    if (!companies.length) { error.textContent = "You do not belong to a company yet."; return; }
    for (const company of companies) {
      const button = document.createElement("button");
      button.textContent = company.name;
      button.onclick = () => choose(company.id);
      list.appendChild(button);
    }
  })();
</script>`,
  );
}
