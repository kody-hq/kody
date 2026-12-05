---
id: muse_chat
title: Connect Muse chat to Kody
summary:
  Connect Meta Muse chat to Kody over MCP with a custom connector and a
  pre-registered OAuth client. Covers the exact redirect URIs, the search-only
  proof step, and the failures to check before diagnosing scope or grants.
category: platform
---

# Connect Muse chat to Kody

For [Muse chat](https://muse.ai), register a static OAuth client on Kody, save
it in Muse's Secure credentials store, then test the connector with read-only
search. This is not Muse Code's MCP flow.

## What approving access means

Approving an agent gives it full access to that Kody account, not a limited
permission set. You can revoke it on Kody's Agents page at `/@<slug>/-/agents`,
where `<slug>` is your Kody username. One MCP connection binds one org.

Kody's MCP server offers `search`, `execute`, and `api`. For this setup,
allowlist `search` first and prove it before considering anything else. Do not
allowlist `api`: it calls Kody API operations directly, including writes and
token operations such as `tokenCreate`, and it is out of scope for a first
connection.

## Prerequisites

- A Kody account, signed in, with a verified email address. Authorize cannot
  finish until the account email is verified.
- A Muse account.
- No API key is involved. Kody's MCP server is OAuth-only; Kody API tokens do
  not work on `/mcp`.

## 1. Pre-register a static OAuth client on Kody

Under `/account/mcp-oauth-clients` → **Create a client**, add a label and these
exact callbacks, one per line:

```text
https://muse.ai/api/hatch/oauth/callback
https://agent.meta.ai/api/hatch/oauth/callback
```

Register both; Muse may use either host. Copy the one-time ID and secret to
Muse's Secure credentials store, not chat. A registered client is not a grant;
**Agents** lists approved connections and can also show Muse Code.

## 2. Ask Muse to create the custom connector

Ask Muse to create a custom connector for Kody with these details. They are the
values for [kody.codes](https://kody.codes), whose MCP URL is
`https://kody.codes/mcp`:

```json
{
	"provider": "kody",
	"auth_scheme": "oauth2_code",
	"issuer_domain": "kody.codes",
	"authorization_url": "https://kody.codes/oauth/authorize",
	"token_url": "https://kody.codes/oauth/token",
	"token_endpoint_auth_method": "client_secret_basic",
	"scopes": "openid profile email",
	"resource": "https://kody.codes/mcp",
	"api_hosts": ["kody.codes"]
}
```

On another deployment (a preview or a self-hosted Kody), replace every
`kody.codes` value above (`issuer_domain`, `authorization_url`, `token_url`,
`resource`, and `api_hosts`) with that deployment's host, and register the
client in step 1 on that same deployment. Every deployment publishes its OAuth
endpoints at `/.well-known/oauth-authorization-server` if you want to confirm
them.

Muse will open its Secure credentials store. Enter the Client ID and Client
secret from step 1 there, and nowhere else. Muse then redirects to Kody's
authorize page. Sign in if needed, approve access, and the connection is stored.

## 3. Prove it with a harmless read

Do not start with `execute`, and do not allowlist a tool before its schema has
been returned. Ask Muse to list tools first, then run the harmless search that
Kody's own onboarding guide uses:

```text
list-tools
search({ entity: "guide:onboarding" })
```

Success looks like: `list-tools` returns `search`, `execute`, and `api` with
their input schemas, and the search returns the onboarding guide, which
describes Kody as your agents' cloud (not a gateway) and starts by moving what
is already in the agent into Kody, with six first-win ideas as the fallback.
Only `search` needs to be allowlisted to reach this point.

## What failed on the first attempt

Check [the registered redirect](#invalid-redirect-uri-at-authorize) before
changing the connector, and read [a 403 body](#http-403-on-list-tools) before
changing OAuth settings.

## Troubleshooting

### Invalid redirect URI at authorize

This is a pre-consent check: Kody compares the `redirect_uri` Muse sends against
the Redirect URIs saved for that exact Client ID. If none matches exactly,
authorize fails before any consent screen with
`Invalid redirect URI. The redirect URI provided does not match any registered URI for this client.`

Fix: create a client with both `hatch` callbacks from step 1, and enter that
client's ID and secret in Muse's Secure credentials store. Kody's MCP OAuth
clients cannot be edited, so if the saved redirect is wrong, select **Revoke**,
then **Revoke now**, on the old client under **Your clients** and create a new
one rather than trying to change it in place.

### HTTP 403 on list-tools

Read the error body. Cloudflare `error code: 1010` or `browser_signature_banned`
blocks the request before Kody. Ask the deployment owner to review the rule if
Muse cannot set a descriptive client User-Agent. This app-origin check does not
apply to `*.kody.run` package apps.

From Kody, 401 with `WWW-Authenticate` means a missing, invalid, or expired
token; 403 means the token does not satisfy scope or resource audience.

### The connection is marked connected, but tools still fail

Check, in order: the error body (Cloudflare vs Kody, above), whether the client
is the one whose redirect matches the `hatch` callbacks, and whether the Agents
page entry you are reading is for Muse chat or for Muse Code. A Muse Code entry
does not prove a Muse chat grant.

## Security notes

- Never put a Client Secret, token, password, or cookie in a doc, a helper, a
  command argument, an environment variable, or a log, and never paste one into
  chat. The Secure credentials store is the only place for it.
- A redirect URI from a browser address bar is not a secret and is safe to share
  when diagnosing a redirect mismatch.
- Keep `execute` and `api` out of the allowlist until search is proven and you
  have separately decided you want writes. Approving an agent already gives full
  account access; the allowlist is the second, narrower gate you control.
