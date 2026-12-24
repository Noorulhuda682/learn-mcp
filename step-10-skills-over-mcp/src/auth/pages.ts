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

// JSON.stringify is not safe on its own inside a <script> block: a value that
// contains "</script>" ends the block early, and U+2028/U+2029 are line breaks to a
// JavaScript parser. Escaping these turns the value back into plain data. (The query
// string arrives percent-encoded, so this is a guard rather than a live hole.)
function jsonForScript(value: string): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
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

function page(title: string, body: string, status = 200): Response {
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
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

// The signed-in invitation acceptance page. The server sends no email, so the
// admin shares the invitation link out of band. The POST handler checks the
// session's verified email against the invitation before adding the member.
export function acceptInvitationPage(
  invitationId: string | null,
  message = "",
  status = 200,
): Response {
  const ok = status >= 200 && status < 400;
  const idField = invitationId
    ? `<input type="hidden" name="id" value="${escapeHtml(invitationId)}">`
    : "";
  const messageBlock = message
    ? `<p class="${ok ? "muted" : "error"}" role="status">${escapeHtml(message)}</p>`
    : "";
  const accepted = Boolean(message) && ok;
  const form = accepted
    ? `<p><a href="/login">Sign in again</a> to choose your new company.</p>`
    : `<p class="muted">Sign in with the email address the invitation was sent to, then accept it here.</p>
<form method="post" action="/accept-invitation">
  ${idField}
  <button type="submit">Accept invitation</button>
</form>`;
  return page(
    "Accept invitation",
    `<h1>Accept invitation</h1>
${messageBlock}
${form}
<p class="muted"><a href="/login">Sign in</a> if you are not signed in yet.</p>`,
    status,
  );
}

// Email and password sign-in, plus a sign-up option for new learners, and company
// sign-in (SSO) for staff whose employer has registered an identity provider. After
// signing in, the page asks Better Auth to continue the authorization request.
//
// SSO and the connector's OAuth sign-in do different jobs. SSO proves who the person
// is, once, in this browser. The pending OAuth request then asks whether the AI app
// may act for that person, for the company they pick. The browser comes back from the
// IdP signed in, so this page resumes the OAuth request automatically (below) instead
// of showing the password form again.
export function loginPage(oauthQuery: string): Response {
  return page(
    "Sign in to Stockroom notes",
    `<h1>Sign in</h1>
<p class="muted">Sign in to connect your AI app to the Stockroom notes server.</p>
<form id="sso-form">
  <label>Work email<input name="email" type="email" required autocomplete="email"></label>
  <button type="submit">Sign in with your company</button>
</form>
<p class="muted">or use an email and password</p>
<form id="auth">
  <label>Name (sign-up only)<input name="name" autocomplete="name"></label>
  <label>Email<input name="email" type="email" required autocomplete="email"></label>
  <label>Password<input name="password" type="password" required minlength="8" autocomplete="current-password"></label>
  <button type="submit" id="go">Sign in</button>
  <button type="button" id="toggle">Create an account instead</button>
</form>
<p class="muted" id="sso-status"></p>
<p class="error" id="error"></p>
<p class="muted"><a href="/sso-setup">Set up SSO for your company</a></p>
<script>
  const oauthQuery = ${jsonForScript(oauthQuery)};
  const params = new URLSearchParams(oauthQuery);
  // A client_id means this page was reached from an authorization request, so it can
  // be resumed. An error with no client_id comes from a failed SSO callback.
  const isAuthRequest = params.has("client_id");
  const ssoError = params.get("error");
  const callbackURL = isAuthRequest ? "/login?" + oauthQuery : "/login";

  const form = document.getElementById("auth");
  const error = document.getElementById("error");
  const status = document.getElementById("sso-status");

  // Asks the server to carry on with the authorization request. Only the server's
  // answer is followed; nothing from the query string is used as a destination.
  async function resume() {
    const next = await fetch("/api/auth/oauth2/continue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }) });
    const result = await next.json().catch(() => ({}));
    const target = result.url || result.redirect || result.redirectTo;
    if (target) { window.location.href = target; return true; }
    error.textContent = "Sign-in finished but no next step was returned. Start again from your AI app.";
    return false;
  }

  let signUp = false;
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
    await resume();
  };

  // Company sign-in. The server finds the provider by the email's domain, sends the
  // browser to the company's IdP, and brings it back to this page. The provider must
  // have a verified domain, or the server refuses before the redirect.
  document.getElementById("sso-form").onsubmit = async (event) => {
    event.preventDefault();
    error.textContent = "";
    const email = new FormData(event.target).get("email");
    const response = await fetch("/api/auth/sign-in/sso", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, callbackURL, errorCallbackURL: "/login", loginHint: email }),
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok && result.url) { window.location.href = result.url; return; }
    error.textContent = result.message || "No company sign-in was found for that email. Ask your company admin to set up SSO, or sign in with a password.";
  };

  if (ssoError && !isAuthRequest) {
    status.textContent = "Company sign-in did not finish: " + (params.get("error_description") || ssoError) + ". Try again, or use an email and password.";
  } else if (isAuthRequest) {
    // Back from the company IdP (or already signed in): continue without asking again.
    (async () => {
      const session = await fetch("/api/auth/get-session", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!session || !session.user) return;
      status.textContent = "Signed in as " + session.user.email + ". Continuing…";
      await resume();
    })();
  }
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
  const oauthQuery = ${jsonForScript(oauthQuery)};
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
  const oauthQuery = ${jsonForScript(oauthQuery)};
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

// A small admin page for registering a company's identity provider. The registration
// endpoint is the authority: it requires a session and an owner or admin role in the
// company named in the request, so listing a company here grants nothing. The page
// only saves typing. Registration returns a DNS TXT record; the provider cannot sign
// anyone in until that record is published and verified, which proves the company
// controls the email domain it wants to use.
export function ssoSetupPage(): Response {
  return page(
    "Set up company sign-in",
    `<h1>Set up company sign-in</h1>
<p class="muted">Register your company's OIDC or SAML 2.0 identity provider. You must be an owner or admin of the company.</p>
<p class="muted">OIDC discovery works only for an IdP origin the platform operator has listed in <code>SSO_TRUSTED_IDP_ORIGINS</code>. SAML needs no server-side fetch.</p>
<p class="muted">Not signed in? <a href="/login">Sign in</a> first.</p>
<form id="sso">
  <label>Company<select name="organizationId" id="organizations" required><option value="">Loading…</option></select></label>
  <label>Company email domain<input name="domain" placeholder="acme.com" required pattern="[A-Za-z0-9.-]+"></label>
  <label>Provider ID<input name="providerId" placeholder="acme" pattern="[a-z0-9][a-z0-9-]{2,63}"></label>
  <label>Protocol<select name="protocol">
    <option value="oidc">OIDC (OpenID Connect)</option>
    <option value="saml">SAML 2.0</option>
  </select></label>
  <fieldset id="oidc-fields">
    <label>Issuer URL<input name="issuerUrl" placeholder="https://login.example.com/tenant/v2.0"></label>
    <label>Client ID<input name="clientId"></label>
    <label>Client secret<input name="clientSecret" type="password"></label>
  </fieldset>
  <fieldset id="saml-fields" hidden>
    <label>IdP sign-in URL<input name="entryPoint" placeholder="https://idp.example.com/sso"></label>
    <label>IdP metadata XML<textarea name="metadata" rows="6"></textarea></label>
    <label><input name="signedAssertions" type="checkbox" checked> Require the IdP to sign each assertion</label>
  </fieldset>
  <button type="submit">Register provider</button>
</form>
<p class="error" id="error"></p>
<pre class="muted" id="result" style="white-space: pre-wrap"></pre>
<script>
  const error = document.getElementById("error");
  const result = document.getElementById("result");
  const form = document.getElementById("sso");
  const organizations = document.getElementById("organizations");
  const value = (name) => form.elements.namedItem(name).value.trim();
  const postJson = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  form.elements.namedItem("protocol").onchange = (event) => {
    const saml = event.target.value === "saml";
    document.getElementById("saml-fields").hidden = !saml;
    document.getElementById("oidc-fields").hidden = saml;
  };

  (async () => {
    const session = await fetch("/api/auth/get-session", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!session || !session.user) { error.textContent = "Sign in first, then come back to this page."; return; }
    const response = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
    const companies = response.ok ? await response.json() : [];
    organizations.replaceChildren();
    for (const company of companies) {
      const option = document.createElement("option");
      option.value = company.id;
      option.textContent = company.name;
      organizations.appendChild(option);
    }
    if (!companies.length) error.textContent = "You do not belong to a company yet.";
  })();

  form.onsubmit = async (event) => {
    event.preventDefault();
    error.textContent = "";
    result.textContent = "";
    const protocol = value("protocol");
    const domain = value("domain").toLowerCase();
    const providerId = value("providerId") || domain.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const body = { providerId, domain, organizationId: value("organizationId") };
    if (protocol === "oidc") {
      body.issuer = value("issuerUrl");
      body.oidcConfig = { clientId: value("clientId"), clientSecret: value("clientSecret") };
    } else {
      // The SP entity ID identifies this server to the IdP. Its origin is a valid
      // entity ID and matches the ACS URL the IdP will post to.
      const spEntityId = location.origin;
      body.issuer = spEntityId;
      body.samlConfig = {
        entryPoint: value("entryPoint"),
        idpMetadata: { metadata: value("metadata") },
        wantAssertionsSigned: form.elements.namedItem("signedAssertions").checked,
      };
    }
    const response = await postJson("/api/auth/sso/register", body);
    const registered = await response.json().catch(() => ({}));
    if (!response.ok) {
      error.textContent = registered.message || "Could not register the provider. Check the details and try again.";
      return;
    }
    const lines = ["Provider ID: " + registered.providerId];
    if (protocol === "oidc") {
      lines.push("Redirect URI to give the IdP: " + registered.redirectURI);
    } else {
      const base = location.origin + "/api/auth";
      lines.push("ACS URL to give the IdP: " + base + "/sso/saml2/sp/acs/" + encodeURIComponent(registered.providerId));
      lines.push("SP metadata URL for the IdP: " + base + "/sso/saml2/sp/metadata?providerId=" + encodeURIComponent(registered.providerId));
    }
    if (registered.domainVerificationToken) {
      lines.push("", "Add this DNS TXT record at your domain, then verify it:", "_better-auth-token." + domain + " = " + registered.domainVerificationToken);
    }
    result.textContent = lines.join("\\n");
    if (!registered.domainVerificationToken) return;
    const verify = document.createElement("button");
    verify.textContent = "Verify domain";
    verify.onclick = async () => {
      const checked = await postJson("/api/auth/sso/verify-domain", { providerId: registered.providerId });
      if (checked.ok) { verify.replaceWith("Domain verified. Staff can now sign in with your company email."); return; }
      const failure = await checked.json().catch(() => ({}));
      error.textContent = failure.message || "The DNS record was not found yet. Wait for DNS to update, then try again.";
    };
    result.after(verify);
  };
</script>`,
  );
}
