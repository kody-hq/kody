---
id: oauth
title: Connect an account with OAuth
summary:
  Connect through a built-in app or a team app, choose permissions, and
  reconnect an account. Also covers registering your own app, redirect URLs,
  query parameters, and the difference between provider and MCP OAuth.
category: platform
---

# Connect an account with OAuth

Open [Connect an account](/connect/oauth) and sign in to Kody. Choose your
workspace if prompted. A built-in app lets you connect without creating a
developer account or pasting a client ID or secret.

1. Choose the service. If you see **Reconnect**, check which account it names.
   Reconnecting replaces the tokens Kody saved for that connection.
2. Review the access requested. Choose only the permissions you need. Some
   providers bundle read and write access even for a task that only reads data.
   If Kody asks you to choose a permission, open **Change scopes**. Clearing
   every box can let a provider apply its default permissions. To stop before
   requesting access, leave the page.
3. Continue to the provider and check the signed-in account. Decline access
   there to cancel. If you approve, Kody starts saving the built-in connection
   automatically when you return. Wait for confirmation before closing the tab.

Leaving during the save can still connect the account. If you missed the
confirmation, open **Credentials** in the original workspace in the same tab.
Choose **Check sign-in** if it appears. This option lasts up to an hour and
checks whether Kody saved that attempt. If there’s no confirmation yet, wait a
moment and check again. Review the current connection before starting over. If
you granted access but Kody couldn't save the connection, remove any unused
approval in the provider's connected apps settings.

Some built-ins require the provider to confirm exactly the permissions you
selected. If Kody cannot verify that grant, it stops before saving the new
tokens. Check the account and the access shown in the provider's connected apps
settings before you try again. The provider may still have approved access.
Removing that approval can affect other connections.

To remove a connection, open [Integrations](/account/integrations) in the same
workspace, select the account and choose **Disconnect**, then **Confirm
disconnect**. Some built-in apps also
[request token revocation after removing the local connection](../../packages/worker/src/integrations/credentials.ts).
To end access at the provider too, remove the app's approval in the provider's
connected apps settings. Some providers group approvals together, so you may
need to sign in again on other connections.

If a renewal failed, the provider may have issued a newer token that Kody
couldn't save. Remove the old approval before reconnecting. A successful sign-in
or disconnect can leave that earlier approval active. If Kody reminds you to
review access after signing in, check the previous account.

If the service is missing, check for a
[team app](#connect-your-own-account-through-an-orgs-app) or an
[official hosted server](./packages-integrations-mcp.md#connect-a-hosted-mcp-server).
See [provider guides](/docs/connect) for service-specific steps. Register your
own OAuth app when you need separate credentials or different permissions. For
API keys and personal access tokens, use [Key setup](./account-secret-setup.md).

## Default path: `/connect/oauth`

Build each link on the origin of the Kody deployment where you want to save the
connection. Call `integrationPlatformAppList` and set `platform` to the matching
app's **slug**. Set `provider` to an unused connection name in the destination
workspace. Use the app slug when available. A saved name opens that connection
even if the link specifies a different app.

For example, a package can declare `provider: "linear"` and use the built-in app
`linear-platform`. If that name is taken, choose another available name, such as
[`linear-work`](/connect/oauth?provider=linear-work&platform=linear-platform).
For a team, append `&org=<destination>` with the workspace slug.

For a user-registered app, use
`/connect/oauth?provider=...&authorizeUrl=...&tokenUrl=...`. The hosted browser
handles authorize, callback, exchange, and storage; no package app is needed.

## Choosing the organization (`org`)

Include `org=<slug>` for a team org. Non-members or an empty `org=` are
rejected. Without it, a single-org user saves to their personal org; a multi-org
user chooses first, with personal as the default. App and provider prefill
lookups are confined to the selected org. Saving or rotating a team app requires
`integration:write`. Deleting one requires `integration:delete`.

To add a shared connection, you need `integration:create` in the destination
workspace. To reconnect an existing account, you need `integration:write` on
that connection. These permissions apply even when Kody supplies the OAuth app.

<a id="connect-your-own-account-through-an-orgs-app"></a>

## Connect your own account through an org's app

As an Owner, Admin, or Member, open the team organization's app in
**Integrations → Connect your own account**. Members can also use
`/connect/oauth?org=<org>&provider=<provider>` to connect their own account
through the team's app. Owners and Admins with shared integration write access
use that plain link for shared setup.

Links with `mode=personal` explicitly select the own-account flow, including for
Owners and Admins. These links can specify `app=<app-slug>` to select an exact
app, `provider=<provider>` to find matching apps, or neither to choose from the
team's apps.

To request more scopes for your connection, use
`/connect/oauth?org=<team-slug>&app=<app-slug>&mode=personal&scopes=<additional-scopes>`.
URL-encode the space-separated additional scopes. The page starts with your
connection's saved scopes and any defaults from a shared connection for that
app. If several shared connections match, Kody uses the requested connection
name or the app slug rather than guessing. Review the total before reconnecting.

If there is no matching browser sign-in app, ask an Owner to set one up or send
you the app's **Connect your own account** link. If you already connected
through the app, use your existing credential, reconnect to sign in again, or
disconnect from the team org. None of these actions changes the shared
connection, the app settings, or its client secret. Your connection
[does not appear as a personal credential or accept a grant to another org](../../packages/worker/src/integrations/pinned-connections.node.test.ts#L689).

You can use the connection in the team org. Other members and Owners
[need an explicit Use grant from you](../../packages/worker/src/integrations/pinned-connections.node.test.ts#L560).
Org admins can
[list and revoke member connections without seeing tokens in the list](../../packages/worker/src/integrations/pinned-connections.node.test.ts#L728).
Revoking, leaving the org, or deleting the app wipes the local connection and
[attempts upstream revocation](../../packages/worker/src/integrations/upstream-revoke.ts#L184)
for GitHub (when a client secret is present) and supported RFC 7009 providers.
Upstream revocation is best-effort and may be unsupported or fail; remove the
grant from the provider's authorized-app list manually if needed.

## Token refresh

Use a [scoped OAuth client](./credentials.md#oauth). Legacy
`createAuthenticatedFetch` always refreshes host-side on HTTP 401. For providers
that report expired or revoked tokens with HTTP 200 responses, configure an
optional `authFailureDetection` rule on the OAuth app (via `integrationSave` for
user apps or `adminPlatformOauthAppSave` for built-in platform apps):

- `json.equals`: key/value pairs that must all match the parsed JSON object body
  (only inspected when `content-type` includes `application/json`).
- `json.field` and `json.values`: a string field on the JSON object whose value
  must match one of the listed strings.
- `htmlResponseHosts`: exact hostnames (case-insensitive) whose `text/html`
  responses indicate an auth failure (for example, a login redirect).

When no rule is set, only HTTP 401 triggers refresh. Example preset for Slack:

```json
{
	"authFailureDetection": {
		"json": {
			"equals": { "ok": false },
			"field": "error",
			"values": ["invalid_auth", "not_authed", "token_expired", "token_revoked"]
		},
		"htmlResponseHosts": ["files.slack.com"]
	}
}
```

Refresh returns metadata, not raw tokens. Reconnectable failures emit
`integration.auth.failed`; successful refresh and connect emit
`integration.auth.succeeded`. See [subscriptions](./package-subscriptions.md).

## Redirect URI

The redirect URI is:

`https://kody.codes/connect/oauth`

Register it in the provider console exactly as written. Users connect to Kody at
`https://kody.codes`, so connect URLs use `https://kody.codes/...`. The
`/connect/oauth` page shows the redirect URI for the current origin with a copy
button. A self-hosted deployment uses its own origin plus `/connect/oauth`.

## Provider setup checklist

Register the [callback](#redirect-uri), enable the provider's APIs and scopes,
then paste the client ID and (for confidential flows) secret into
`/connect/oauth`. See [provider setup](/docs/connect).

When editing an app with a saved client secret, re-enter the secret if you
change its client ID, authorization URL, device authorization URL, token URL, or
token exchange style. The
[app save](../../packages/worker/src/integrations/repo.ts) rejects those changes
without a replacement secret.

## Query parameters

| Param          | Purpose                                                                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`     | Connection name. Choose an unused name for a new connection. A saved name takes precedence over `platform` and opens a reconnect.                                |
| `platform`     | Slug of the published built-in app from `integrationPlatformAppList`. Keep this slug when changing the connection name.                                          |
| `authorizeUrl` | Provider authorization endpoint URL for a new custom OAuth app. Omit for built-ins and reconnects.                                                               |
| `tokenUrl`     | Provider token endpoint URL for a new custom OAuth app. Omit for built-ins and reconnects.                                                                       |
| `mode`         | `personal` with `org` and `app`: [connect your own account](https://kody.codes/docs/oauth#connect-your-own-account-through-an-org-s-app) through that org's app. |

For reconnects, `/connect/oauth?provider=<name>` alone is enough - the page
derives the endpoint URLs from the saved integration.

When those URLs are unknown, look them up in the provider's official docs before
building `/connect/oauth`. Verify that every `authorizeUrl` and `tokenUrl`
belongs to the provider's own domain.

The token endpoint host is included for host approval. For custom OAuth setup,
add more API hosts with `allowedHosts`. For an existing OAuth connection, send
the **Edit hosts** link from the error or use
`/@<org-slug>/-/credentials/<credential-id>#edit-hosts` for that exact
connection. The `/connect/secrets` host-approval link is only for Keys.

## Common optional parameters

For built-in apps, use `org` to select the workspace and `loginHint` and
`scopes` to suggest the login and requested access. The
[built-in configuration](../../packages/worker/start/connect-oauth-provider-guides.node.test.ts)
uses the registered setup and filters requested scopes to the app's menu. The
other setup parameters below apply to custom apps.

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

If saving fails temporarily, keep the same page open so Kody can retry the
approval. If Kody says the connection changed, stop retrying that sign-in and
check **Credentials**. Kody tries to clear that pending sign-in when it finds a
built-in app disabled or unpublished. If cleanup fails and the app becomes
available again before the code expires, another check can still save the
approval. Remove any unused approval in the provider's connected apps settings
before starting a new sign-in.

A saved client secret stays with its OAuth app. Re-enter it to change the app's
browser authorization, device authorization, or token URL, or to change the
token exchange style. Saving a different app does not copy an existing secret.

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

Check **Granted scopes** on the connection or read `grantedScopes` from
`integrationGet`. Compare `missing` and `extra` with the permissions the task
needs. A provider can return a different set when it renews access. If it omits
scopes on renewal, Kody keeps the last report and its original `checkedAt` time.
A new sign-in replaces that report. If the grant is unknown, verify access with
the provider before relying on it.

## Integration naming convention

Names normalize to lowercase provider keys (letters, numbers, `.`, `_`, `-`);
`GitHub` and `Git Hub` resolve to `github`. Use `<provider>-<purpose>` and
`integrationList` to distinguish accounts. Apps share credentials only when all
app-level settings match; rotation affects every connection on that app.

At `/@<slug>/-/integrations`, expand a service and choose **Manage connection**
on one account to disconnect it, or delete the app (confirm, then optional
Undo). Open apps at `/@<slug>/-/integrations/apps/<app-slug>`; rotate under
**Advanced details**. API: `integrationOauthAppList`,
`integrationOauthAppDelete`, `integrationOauthAppRotateCredentials`.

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
