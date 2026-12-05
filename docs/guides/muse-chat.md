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

Each MCP connection grants full account access in one org. Revoke at
`/@<slug>/-/agents`. Allowlist only `search` until you explicitly need writes;
`api` can mint tokens.

## Prerequisites

Muse account and Kody account with verified email. `/mcp` accepts OAuth, not API
keys.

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

For another deployment replace `kody.codes` throughout, register the client
there, and verify endpoints at `/.well-known/oauth-authorization-server`. Enter
client credentials in Muse's Secure credentials store, then approve in Kody.

## 3. Prove it with a harmless read

Run `list-tools` to see the `search`, `execute` and `api` schemas. Then
allowlist `search` and run `search({ entity: "guide:onboarding" })`. Do not
start with writes.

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

Use Muse's Secure credentials store, never chat, commands, environment
variables, or logs. For redirect debugging share the registered callback URI,
not an authorization code or state.
