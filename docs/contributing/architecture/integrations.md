# OAuth integrations (apps and connections)

An **OAuth app** (client credentials and provider endpoints) plus one or more
**connections** (connected accounts sharing it). Apps are **user lane**
(`user_oauth_apps`, registered by the user) or **platform lane**
(operator-provisioned `platform_oauth_apps`,
[below](#platform-built-in-oauth-apps)); new built-in connects require enabled +
published apps, everything else is bring-your-own.

Tokens are ciphertext on the connection (`access_token_encrypted`,
`refresh_token_encrypted`); user-lane client secrets on the app
(`client_secret_encrypted`). None live in `secret_entries`, so they never appear
on `/@<slug>/-/secrets`, `secretList` or search. `credential(key).fetch` on an
OAuth need (and legacy authenticated fetch) attaches a connection reference that
the fetch gateway resolves from ciphertext. Code: `src/integrations/`,
capabilities `src/mcp/capabilities/integrations/`, connect UI `/connect/oauth`.

## App / connection split

**App** (`user_oauth_apps`): `client_id`; `client_secret_encrypted` (purpose
`user-oauth-client-secret`, absent for public PKCE); `token_url`, optional
`authorize_url` / `api_base_url`; `flow` (`pkce` | `confidential`), optional
`use_pkce`, `token_exchange_style`, `scope_separator`,
`extra_authorize_params_json`.

**Connection** (`user_integrations`), one account in either lane:

- `name`: canonical key agents pass to `createAuthenticatedFetch`.
- Exactly one of `app_slug` (composite FK to the user-lane app) or
  `platform_app_slug` (FK `platform_oauth_apps(slug)`), enforced by `CHECK`.
- `scopes_json`, `required_hosts_json`; token ciphertexts (purposes
  `user-oauth-access-token`, `user-oauth-refresh-token`).
- `usage_mode` + `allowed_packages_json`: `any` = execute plus every package;
  `packages` = listed saved package ids only, execute denied.
- Optional `account_label` / `description`, connect and refresh timestamps.
- `connected_at`: set on platform upsert and every token persist (`COALESCE`
  keeps the first; migration `0140-backfill-integration-connected-at.sql`
  backfilled). `connected_at IS NOT NULL` means connected for list status and
  candidate resolution (`integrations/connected.ts`); auth failure is a separate
  overlay.
- `provider` from `providerFromSlug` (`integrations/provider-from-slug.ts`):
  collapse to a family only when it is a known mark (`google-calendar` →
  `google`); otherwise keep the longest known mark prefix (`kody-exchange-work`
  → `kody-exchange`) so package needs match
  (`0141-fix-compound-provider-marks.sql` repaired truncated rows).

`JoinedIntegration` (`integrations/types.ts`) is a union with
`lane: 'user' | 'platform'`. The split makes client-credential rotation one
write: multiple Google accounts share one app; connections with the same client
id and endpoints (`x`, `x-kodykoala`) reuse one app.

Isolation is structural: keys `(user_id, slug)` / `(user_id, name)` and FK
`(user_id, app_slug) → user_oauth_apps(user_id, slug)`. Both FKs are
`ON DELETE RESTRICT`: remove connections before a user app; a platform app
cannot be deleted while referenced. Platform connections and their tokens stay
`user_id`-scoped. Disconnect deletes the connection and its tokens, never a
shared app secret; deleting the app removes its secret.

## Platform (built-in) OAuth apps

`platform_oauth_apps` (`migrations/0004-platform-oauth-apps.sql`) is global
operator config like feature flags, not a per-user-isolation exception. Keyed by
`slug`: `provider`, `label`, `client_id`, `client_secret_encrypted`, endpoints,
flow options, scope menu, `required_hosts_json`, `enabled`, `visibility`.

### Enabled and visibility

- `enabled` is the hard kill: no new connects, and existing-connection paths
  needing an enabled app stop resolving.
- `visibility` (`draft` | `published`, `0075-platform-oauth-app-visibility.sql`,
  default `draft`): only **enabled + published** apps
  (`listDiscoverablePlatformOauthApps`, `getDiscoverablePlatformOauthApp`,
  `isPlatformOauthAppDiscoverable` in `platform-apps.ts`) appear on onboarding
  Step 2, Integrations **Connect with Kody**, the `/connect/oauth` chooser and
  `integrationPlatformAppList`, and accept new, in-lane reconnect and
  add-account connects.

Drafts keep serving existing connections (fetch, refresh) but are hidden and
reconnect is bring-your-own. **Never disable to hide**; move to draft.
Onboarding features an ordered allowlist
(`onboardingFeaturedPlatformIntegrationSlugs`,
`app/platform-integration-catalog.ts`), still subject to published + enabled;
the account catalog shows every discoverable app. Both drop apps already
connected or whose slug is already a connection name.

### Shared client secret stays server-side

Encrypted in `platform_oauth_apps.client_secret_encrypted` (purpose
`platform-oauth-client-secret`; `encryptPlatformOauthClientSecret` /
`decryptPlatformOauthClientSecret`, `mcp/secrets/crypto.ts`), deliberately
outside `secret_entries` so no credential reference, and no sandbox code, can
reach it.

**Invariant:** `getPlatformOauthAppClientSecret` (`platform-apps.ts`) is the
only decrypt accessor, called only by host-side refresh
(`integrationTokenRefresh`) and the `/connect/oauth` `oauth_exchange` action for
a discoverable app. That exchange takes every input from the app row, pins
`client_id` and drops any caller `client_secret`, so the secret cannot be aimed
at another token URL. The value never appears in outputs, loader payloads or
logs; projections (`platform-app-shared.ts`) expose at most `hasClientSecret`.

### Scope menu

`allowed_scopes_json` is the verified superset a connection may request (the
edit menu); `default_scopes_json` is the minimal onboarding request. Saves fold
defaults into allowed.

### Host-side token refresh

`integrationTokenRefresh` (`refreshIntegrationTokens`,
`integrations/token-refresh.ts`) resolves refresh token and client secret
server-side, POSTs the token URL, persists rotations and returns only
`{ ok, refreshed, skippedReason, refreshedAt, refreshTokenRotated }`. Platform
connections must use it; user-lane may. It enforces `requiredHosts` against the
token host. `integrationSave` cannot add hosts or retarget `tokenUrl` to an
unapproved host (reconnect at `/connect/oauth` instead); platform destinations
are operator-pinned.

**Host edits:**
[`setCredentialHosts`](../../../packages/worker/src/app/credential-host-mutation.ts)
updates a Key or user-lane connection with the family `:write` permission.
[Input](../../../packages/worker/universal/credential-host-input.ts) is exact
public hostnames, optional `https://`.
[Editor](../../../packages/worker/src/credentials/credential-hosts.ts) caps at
20 (a longer existing list may stay or shrink), keeps the stored API base host,
includes the token host and records `credential.hosts_updated`; platform
connections use app hosts. Migration `0143` added `api.dropboxapi.com`,
`content.dropboxapi.com` and `notify.dropboxapi.com` to Dropbox-token
connections ([Dropbox](../../guides/providers/dropbox.md)); users may remove the
latter two. Support: `adminOauthConnectionHostsList`.

**Refresh policy** (`refresh-policy.ts`,
[decision 0052](../decisions/0052-oauth-refresh-policy-from-token-response.md)):
each persist writes `refresh_policy` `required` when the response has a refresh
token or expiry (`expires_in` / `expires_at`), else `not_applicable`; reconnect
overwrites, successful refresh stamps `required`, `NULL` acts as `required`.
`not_applicable` (non-expiring grant such as a GitHub OAuth App without expiry):
refresh returns `refreshed: false` without calling the provider,
`createAuthenticatedFetch` returns the original 401 without retry, and stale
`missing_refresh_token` snapshots are hidden. No app or provider defaults.

**Failures and events:**

- Reconnectable `IntegrationTokenRefreshCallerError` (missing refresh token on
  `required`, provider 4xx / `invalid_grant`, missing user-lane secrets, host
  gaps, bad config) writes an `auth_failed_*` snapshot and best-effort
  dispatches `integration.auth.failed` to subscribing packages. Successful
  refresh or connect clears it and dispatches `integration.auth.succeeded`.
  Sequential attempts each emit (no coalescing).
- Concurrent refreshes share one POST, persist and event so a 401 stampede
  cannot rotate the token away: one promise per isolate, and across isolates a
  lease on `user_integrations` (CAS on `token_refreshed_at`); losers return the
  stored token.
- Provider 5xx or timeout persists `provider_unavailable` (Integrations,
  `integrationGet`) with no failed event or Waiting card; missing connections
  write and emit nothing.
- Payloads are metadata-first, never tokens: name, lane, account label,
  description, scopes, timestamps; failed adds reason, optional provider error
  fields, trusted `reconnect_url` (with `loginHint` when the label is an email)
  and `account_url`; succeeded adds `source` and `account_url`
  ([package subscriptions](../../guides/package-subscriptions.md)). A Google
  refresh without `account_label` persists `userinfo.email`.

On 401, `createAuthenticatedFetch` refreshes and retries with a gateway-filled
`Authorization`, so raw tokens never enter the sandbox. Refresh needs no
secret-write grant; the usage grant (`any`, or `packages` including it, even an
unadopted fork) decides. There is no raw-token helper. Token-exchange building
(`integrations/oauth-token-exchange.ts`) is a shared primitive used by
`/connect/oauth` and the refresh capability.

### Provider logos

Operators may attach a logo per platform app (`adminPlatformOauthAppSave`
`logoBase64`; `null` clears). Uploads accept SVG, PNG, JPEG, or WebP. The shared
community-icon pipeline sanitizes SVG, then Cloudflare Images fits every
accepted source to a 256-pixel WebP (`fit: scale-down`, quality 90), so a newly
ingested asset is stored and served as WebP. GET paths whose stored object
predates ingest fitting (`iconFitVersion` other than `2`) rewrite the hashed key
in place; if Images fails they fall back to the original bytes so the mark still
renders. Assets live in the `COMMUNITY_ASSETS` R2 bucket under content-hashed
`platform-oauth-app-logos/{slug}/` keys (operator-owned, like the app row);
`platform_oauth_apps.logo_key` / `logo_content_type` point at the current asset.
Serving is the public `/integrations/logos/:integrationSlug` route with
immutable caching; projections expose the relative `logoPath`. The connect page
and account integration views render it, falling back to the operator-curated
provider mark, then the auto-favicon, then the letter.

User-lane OAuth apps have the same asset pipeline on `user_oauth_apps`
(`logo_key`, `logo_content_type`, `logo_source`, `favicon_source_host`).
`integrationSave.logoBase64` is omit / value / `null` like the platform field.
When no explicit upload is stored, connect and account-page loads fetch the
registrable-domain favicon of `authorizeUrl` (then `apiBaseUrl` / `tokenUrl`)
over HTTPS with manual redirects, prefer `apple-touch-icon` then `rel=icon`,
accept `/favicon.ico` only when it embeds a PNG, and store a raster under
`user-oauth-app-logos/{userId}/{slug}/`. Display order is explicit upload,
operator-curated provider mark, auto-favicon, then the letter fallback.
User-added MCP servers on `/@<slug>/-/mcp-servers` use the same order (matched
by server name or `url` host). The same `/integrations/logos/:slug` route serves
user assets only to the signed-in owner after a platform miss.

Operator-curated provider marks live in `platform_provider_marks` (slug, label,
aliases, logo). Operators add them on `/admin/provider-marks` or through
`adminPlatformProviderMarkSave` / `_list` / `_delete` so a Google (or any other)
brand mark is data, not a deploy. Matching prefers an exact slug, then a stored
or built-in alias (`google-youtube-brand` → `youtube`, `nodejs` → `nodedotjs`),
then the longest family key (`github-kent` → `github`, `x-kodykoala` → `x`),
then an authorize-host token. The slug itself is a host label (`api.github.com`
matches `github`) unless the token is shorter than three characters or a generic
TLD (`com`, `app`). Host fallback prefers an exact or suffix alias over a slug
label so `mail.google.com` uses `gmail` rather than `google`. Built-in keys and
hosts live in `default-provider-mark-aliases.ts` so a catalog row that omitted
`github.com` still resolves. Saves strip those built-ins from stored aliases;
the admin editor lists them as read-only. Assets use the same SVG/PNG/JPEG/WebP
ingest pipeline under `platform-provider-marks/{slug}/` and serve at the public
`/integrations/provider-marks/:slug` route. Login and onboarding use the inline
`ProviderIcon` set. The admin catalog page groups marks by first letter and
opens the editor inside the selected group so a multi-thousand-mark catalog does
not render every tile at once.

### Admin provisioning

Operators manage platform apps through role-gated capabilities in the `admin`
domain, all audited via `auditAdminCapabilityInvocation`:

| Capability                        | Role                                                                                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `adminPlatformOauthAppSave`       | Create/update; plaintext `clientSecret` stored encrypted, never returned; optional `visibility` (omit keeps it); optional `newSlug` renames in place (secret, logo, and user connections carry over atomically) |
| `adminPlatformOauthAppList`       | Includes `hasClientSecret` and per-app user connection counts                                                                                                                                                   |
| `adminPlatformOauthAppDelete`     | Fails while user connections reference the app — disable (`enabled = 0`) instead                                                                                                                                |
| `adminPlatformProviderMarkSave`   | Create/update a brand mark (slug, label, aliases, `logoBase64`) used after an explicit upload and before auto-favicon on integrations and MCP servers                                                           |
| `adminPlatformProviderMarkList`   | Lists marks with serving paths; no user data                                                                                                                                                                    |
| `adminPlatformProviderMarkDelete` | Deletes the mark row and its R2 asset                                                                                                                                                                           |

Confidential apps require a stored client secret only while `enabled`. An agent
can therefore stage a complete provider config through `save` with
`enabled: false` and a placeholder client id; the operator pastes the real
client id and secret in `/admin/platform-integrations` and enables it. The
enable transition re-validates, so a secretless confidential app can never
become reachable. `/admin/platform-integrations` shows each app's visibility and
has separate **Publish** / **Move to draft** and **Enable** / **Disable**
controls.

## Where credentials live

| Field                         | Storage                                       | Notes                                      |
| ----------------------------- | --------------------------------------------- | ------------------------------------------ |
| Client id                     | `user_oauth_apps` / `platform_oauth_apps`     | Non-secret OAuth client identifier         |
| Client secret (user lane)     | `user_oauth_apps.client_secret_encrypted`     | AES-GCM; never listed as a user secret     |
| Client secret (platform lane) | `platform_oauth_apps.client_secret_encrypted` | Encrypted at rest; never placeholder-named |
| Access token                  | `user_integrations.access_token_encrypted`    | AES-GCM; resolved by the fetch gateway     |
| Refresh token                 | `user_integrations.refresh_token_encrypted`   | AES-GCM; host-side refresh only            |

Access and refresh tokens are per-user ciphertext on the connection in **both**
lanes. Account export includes both per-user tables; rows contain the inline
`client_id` and never encrypted secret payloads. Exporting `client_id` is
deliberate: it is a non-secret OAuth client identifier, not a credential value.
`platform_oauth_apps` is global operator config and is not part of any user's
export.

## Two independent host gates

Outbound OAuth calls enforce two allowlists that are not collapsed:

1. **Connection `requiredHosts`** (plus the host of `apiBaseUrl`) — enforced by
   `createAuthenticatedFetch` / `assertIntegrationHostAllowed` before an OAuth
   bearer token is attached. A materialized token is not a credential reference
   the gateway fills, so the fetch gateway cannot apply secret host policy to
   it.
2. **Each secret's `allowedHosts`** — enforced when secret placeholders resolve
   through the fetch gateway (client secret on token exchange, token mounts, and
   similar paths).

Both must allow a destination for the full connect → refresh → API call path to
succeed. See the
[OAuth integration host allowlist](./index.md#oauth-integration-host-allowlist)
note on the architecture index.

## `/connect/oauth` and authenticated fetch

`/connect/oauth` runs authorize → callback → token exchange in the browser
session, writes access/refresh tokens as ciphertext on the connection, and
upserts the app + connection via the integrations service. A signed-in visit
with no `provider` renders a chooser of saved connections that can start from a
name alone, followed by discoverable built-ins the user has not connected yet.
`/connect/oauth?provider=<slug>&platform=<slug>` starts a built-in connect: the
lookup resolves the discoverable app, the page clamps requested scopes to the
app's allowed menu, and `oauth_exchange` / `connect_oauth` take endpoints,
hosts, and credentials from the app row (`connect_oauth` re-validates scopes
before persisting tokens). A `platformAppSlug` for a draft or disabled app is
a 400. Existing connections on a discoverable app reconnect in-lane; connections
on a draft or disabled app stay listed so their tokens keep refreshing, but
reconnect is bring-your-own: `?provider=<name>` prefills endpoints and scopes
and asks for the user's own client credentials. Reconnect with
`?provider=<integration-name>` reuses saved authorize metadata (scopes,
`scopeSeparator`, `extraAuthorizeParams`) from a user-lane app.

RFC 8628 **device authorization** is one server backend with two entry points:
`startDeviceConnect` / `pollDeviceConnect` (browser
`/connect/oauth?flow=device`) and MCP `integrationDeviceConnectStart` /
`integrationDeviceConnectPoll`. Shared resolve + persist lives in
`packages/worker/src/integrations/device-connect.ts` and
`connect-oauth-persist.ts`. The provider `device_code` and client secret never
leave the server; callers see an opaque session id, `user_code`, and
verification URI. App config stores optional `device_authorization_url`
additively — existing rows need no backfill.

The hosted page leads with the provider mark, credentials or a connect button, a
terms note, and a **Change scopes** disclosure. Endpoints, host allowlists, and
stored config stay behind an advanced disclosure. A `?provider=` visit that
cannot resolve authorize and token URLs offers a copy-prompt for an agent.

`createAuthenticatedFetch(providerName)` (execute runtime helper) loads the
named connection joined to its app, refreshes the access token when needed, and
returns a fetch wrapper that:

1. asserts the request host against the connection allowlist
2. attaches the bearer token only after that check passes

Capability and search detail surfaces keep a **flat connection-shaped** config
(`clientId`, endpoints, `authorization`, `requiredHosts`) so callers do not need
to join app and connection themselves. Search does not list token or
client-secret values.

## Account UI

`/@<slug>/-/integrations` is a list of integrations (the services you connect:
Google, GitHub). Selecting a row shows that integration and the connections
(signed-in accounts) on it. Each connection shows **Requested scopes** (the
saved request for the next reconnect; on a built-in app, scopes no longer on the
app's current menu are dropped from the authorize request) and **Granted
scopes** (what the provider actually granted, with missing and extra versus the
request), plus how many requested scopes sit on the built-in menu when one
exists. A mismatch asks the user to reconnect. Reconnecting requests the scopes
again but does not guarantee what the provider grants, so check **Granted
scopes** afterward. A copy-prompt asks an agent to change that connection's
reconnect scopes, then reconnect. Existing built-in connections show a small
“Provided by Kody” indicator. Reconnect and add-account links resolve to the
built-in lane while the app is discoverable and to bring-your-own
`/connect/oauth` setup otherwise. A **Connect with Kody** section lists
discoverable built-ins the user has not connected; it renders nothing while
every app is draft. Deep links to a connection (`/@<slug>/-/integrations/:name`)
open the parent integration and highlight that connection. User-registered
integrations also have `/@<slug>/-/integrations/apps/:appSlug` (a connection
named `apps` resolves at `/@<slug>/-/integrations/apps`). Endpoints, host
allowlists, flow / PKCE / exchange style, and credential rotation stay behind an
advanced disclosure. Each connection also shows a usage grant: **any context**
(execute and every package) or **specific packages** only. Agents tighten that
grant with `resourceLock({ kind: 'integration', name, package_id })`: on an
any-context connection it switches to packages mode with that saved package id;
on a locked connection it adds nothing and returns an owner `approval_url`
(unlocking, removing, or adding a grant is website-only). One-click approval
lives at `/@<slug>/-/integrations/approve?name=&package_id=`; approving a
package while the connection is still `any` leaves it `any` so execute stays
usable. Rotate (`rotateOauthAppCredentials`) stores a new client-secret value on
the app, then calls `rotateOauthAppClientCredentials` so every sibling
connection picks up the new client id on the next join. Each connection has a
double-checked Disconnect control; user-registered integrations also have Delete
integration. Both are delayed-commit undoable actions: the UI updates
immediately, and `disconnectIntegration` / `deleteOauthApp` run only after the
undo window (or when the user leaves). Built-in apps cannot be deleted;
disconnect their connections instead.

## Capability surface

Domain: `integrations`
(`packages/worker/src/mcp/capabilities/integrations/domain.ts`).

| Capability                                       | Role                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `integrationSave` / `_get` / `_list` / `_delete` | Connection CRUD with flat `clientId` output                                                         |
| `resourceLock`                                   | Integration package lock (`kind: integration`); narrow-only (security invariant 16); website unlock |
| `integrationOauthAppList`                        | Apps with connection counts and sibling connection names                                            |
| `integrationOauthAppDelete`                      | Delete a user-lane app and every connection on it                                                   |
| `integrationOauthAppRotateCredentials`           | Rotate shared app `clientId` / client-secret name                                                   |
| `integrationPlatformAppList`                     | Discoverable (enabled + published) built-ins; operators use the admin list                          |
| `integrationTokenRefresh`                        | Host-side OAuth refresh; returns metadata only, never token values                                  |
| `integrationDeviceConnectStart` / `_Poll`        | RFC 8628 device grant; credentials persist server-side; no token/`device_code` out                  |

## Account deletion order

Deletion targets in `account-data-targets.ts` list `user_integrations` before
`user_oauth_apps` so the `ON DELETE RESTRICT` FK cannot block cleanup when
cascades are disabled. `platform_oauth_apps` is global operator config and is
not a deletion target; removing a user's connections is what releases their
`ON DELETE RESTRICT` references to it.

## Related docs

- [Data storage](./data-storage.md) — D1 inventory and JSON shadow schemas
- [OAuth guide](../../guides/oauth.md) — agent-facing `/connect/oauth` workflow
- [Primitives map](./primitives.yaml) — `integrations` primitive and
  `integration-host-allowlist` invariant
