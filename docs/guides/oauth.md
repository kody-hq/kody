---
id: oauth
title: OAuth: bring your own app
summary:
  START HERE for third-party OAuth: hosted /connect/oauth, the exact
  redirect URI (https://kody.codes/connect/oauth), required query params,
  PKCE vs confidential, the post-connect copyable agent prompt, and how
  it differs from MCP OAuth.
category: platform
---

# OAuth: bring your own app

Use `/connect/oauth` to connect a third-party account. Check
`integrationPlatformAppList` for a built-in app; otherwise register one with the
provider. For provider-specific settings, see
[Connect a provider](https://kody.codes/docs/connect). For API keys or PATs use
[Key setup](./account-secret-setup.md).

## Default path: `/connect/oauth`

A signed-in visit with no `provider` lists reconnectable connections; anonymous
visitors sign in and return. Built-in apps use
`/connect/oauth?provider=<slug>&platform=<slug>` and limit scopes to the app's
menu. Otherwise use
`https://kody.codes/connect/oauth?provider=...&authorizeUrl=...&tokenUrl=...`.
The hosted browser handles authorize, callback, exchange, and storage; no
package app is needed.

## Choosing the organization (`org`)

Include `org=<slug>` for a team org. Non-members or an empty `org=` are
rejected. Without it, a single-org user saves to their personal org; a multi-org
user chooses first, with personal as the default. App and provider prefill
lookups are confined to the selected org. Saving or rotating a team app requires
`integration:write`; deleting one requires `integration:delete`. Members can
connect through existing apps.

## Connect your own account through an org's app

As an Owner or Member (not Billing or outside collaborator), open the app in
**Integrations → Connect your own account**:

`https://kody.codes/connect/oauth?org=<org>&app=<app-slug>&mode=personal`

The org's client secret stays with the app. Your connection lives in your
personal org but is granted only for your own runs in the selected team org.
Owners see member, label, and date, not scopes or tokens. Revoking, leaving the
org, or deleting the app wipes the connection. GitHub and RFC 7009 providers
also revoke it upstream; otherwise remove it from the provider's authorized-app
list manually.

## Token refresh

Use a [scoped OAuth client](./credentials.md#oauth). Legacy
`createAuthenticatedFetch` refreshes host-side on 401; for Slack it also detects
`token_expired`, `token_revoked`, `invalid_auth`, and `not_authed` in 200 JSON
and HTML login redirects from `files.slack.com`. Refresh returns metadata, not
raw tokens. Reconnectable failures emit `integration.auth.failed`; successful
refresh and connect emit `integration.auth.succeeded`. See
[subscriptions](./package-subscriptions.md).

## Redirect URI

The redirect URI is:

`https://kody.codes/connect/oauth`

Register it in the provider console exactly as written. Users connect to Kody at
`https://kody.codes`, so connect URLs use `https://kody.codes/...`. The
`/connect/oauth` page shows the redirect URI for the current origin with a copy
button. A self-hosted deployment uses its own origin plus `/connect/oauth`.

## Provider setup checklist

The provider-side setup is the same for every provider:

1. Create an OAuth app in the provider's developer console.
2. Register the exact redirect URI above.
3. Enable any APIs and scopes the integration needs.
4. Paste the client ID (and client secret for confidential flows) into the
   `/connect/oauth` setup form in Kody.

## Query parameters

| Param          | Purpose                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `provider`     | Required. Short integration label used to derive stored names.                                                                      |
| `authorizeUrl` | Provider authorization endpoint URL. Required for a new provider setup; omitted on reconnect.                                       |
| `tokenUrl`     | Provider token endpoint URL. Required for a new provider setup; omitted on reconnect.                                               |
| `mode`         | `personal` with `org` and `app`: [connect your own account](#connect-your-own-account-through-an-org-s-app) through that org's app. |

For reconnects, `/connect/oauth?provider=<name>` alone is enough - the page
derives the endpoint URLs from the saved integration.

When those URLs are unknown, look them up in the provider's official docs before
building `/connect/oauth`. Verify that every `authorizeUrl` and `tokenUrl`
belongs to the provider's own domain.

The token endpoint host is always included for host approval. Add more API hosts
with `allowedHosts` when needed.

## Common optional parameters

| Param                       | Purpose                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `org`                       | Organization slug that receives the app and connection. Omit only for the personal org; see above.                               |
| `flow`                      | `pkce` (default), `confidential`, or `device` (RFC 8628).                                                                        |
| `deviceAuthorizationUrl`    | Required when `flow=device`: the provider's device authorization endpoint.                                                       |
| `pkce`                      | `true` or `false`; overrides the PKCE default for `pkce` / `confidential` only. Device flow ignores PKCE entirely (no override). |
| `tokenExchangeStyle`        | `form` (default), `basic-json`, or `basic-form`; overrides the host default.                                                     |
| `scopes`                    | Space- or separator-separated scopes.                                                                                            |
| `scopeSeparator`            | Defaults to a single space.                                                                                                      |
| `allowedHosts`              | Extra API hosts beyond the token (and device) host.                                                                              |
| `apiBaseUrl`                | Optional API base URL hint.                                                                                                      |
| `dashboardUrl`              | Provider settings link.                                                                                                          |
| `extraAuthorizeParams`      | Provider-specific authorize params.                                                                                              |
| `loginHint`                 | Merges into authorize `login_hint` without replacing stored extra params.                                                        |
| `providerSetupInstructions` | Free-form setup hints shown in the wizard.                                                                                       |

## Device authorization grant (RFC 8628)

When the provider has no browser redirect (CLI, TV, headless agent), use
`flow=device` and `deviceAuthorizationUrl`. `authorizeUrl` is optional;
`tokenUrl` is still required. Example:

`/connect/oauth?provider=example&flow=device&deviceAuthorizationUrl=https://…/device&tokenUrl=https://…/token&scopes=…`

The connect page starts device authorization server-side (`device_start`), shows
the `user_code` and verification link, and polls (`device_poll`) until approved,
denied, or expired. The provider `device_code` and any client secret stay on the
server. Public device clients need only a client ID; confidential device clients
may also store a client secret.

Agents can drive the same backend with MCP `integrationDeviceConnectStart` /
`integrationDeviceConnectPoll` (outputs never include token values or
`device_code`). Prefer `/connect/oauth` for interactive browser users.

## PKCE and client secrets are orthogonal

- `flow=pkce`: public client, S256 on by default.
- `flow=confidential`: client secret collected; add `pkce=true` when the
  provider also needs S256.
- `flow=device`: public or confidential; ignores PKCE.

`tokenExchangeStyle=form` sends the secret in a form body (GitHub, Slack,
Google). `basic-json` sends Basic auth with JSON (Notion default); `basic-form`
sends Basic auth with a form body (Canva default). Canva defaults to
confidential plus S256; use authorize
`https://www.canva.com/api/oauth/authorize` and token
`https://api.canva.com/rest/v1/oauth/token`.

Reconnect with `/connect/oauth?provider=<integration-name>`. `integrationGet`
and `integrationList` expose saved authorize URL, scopes, separator, and extra
authorization params for reconnects. Include them again if the existing record
lacks them.

## Integration naming convention

Integration identity is the canonical provider key: names are normalized to
lowercase kebab (letters, numbers, `.`, `_`, `-`) on every save and lookup, so
`GitHub`, `github`, and `Git Hub` all resolve to the same `github` connection.
Each connection is a D1 row in `user_integrations` keyed by `(user_id, name)`. A
connection points at a user-registered OAuth app (`app_slug` →
`user_oauth_apps`). Connections share one `user_oauth_apps` row only when their
entire app-level configuration matches: client credentials, provider endpoints,
flow and PKCE, token exchange style, scope separator, and extra authorize
params. Anything that differs gets its own app. Rotating an app's client
credentials updates every connection sharing it.

Prefer integration names like `<provider>-<purpose>` when multiple accounts may
exist: `google` for a default account, `google-business` for a business account,
or `google-youtube-brand` for a brand identity. Agents should call
`integrationList` up front when a provider may have multiple accounts connected.

Manage integrations from `/@<slug>/-/integrations`. The list is one row per
service; opening a row unfolds its connections in the table. User-registered
integrations also resolve at `/@<slug>/-/integrations/apps/<app-slug>`.
Disconnect a connected account or delete a user-registered integration from that
expanded row - both ask for a second click, then offer Undo for a few seconds.
App metadata and the client-secret rotation form live under Advanced details,
with an explicit confirmation step. Agents can call `integrationOauthAppList`,
`integrationOauthAppDelete`, and `integrationOauthAppRotateCredentials` when
working outside the account UI.

## Not the same as MCP OAuth

`/connect/oauth` is for outbound provider OAuth.

Kody's MCP OAuth endpoints (`/oauth/authorize`, `/oauth/callback`, and related
routes) are for clients authenticating to Kody itself.

## When to use another guide

| Need                              | Use              |
| --------------------------------- | ---------------- |
| API keys or PATs instead of OAuth | `connect_secret` |

## After a successful connect

Copy **What's next?** from the success page or follow
[Integration bootstrap](./integration-bootstrap.md#bootstrap-sequence): make an
authenticated read before building, reuse a helper if available, and verify the
saved package. OAuth grants credentials; packages provide the agent-facing API.
