# OAuth integrations (apps and connections)

An **OAuth app** (client credentials and provider endpoints) plus one or more
**connections** (connected accounts sharing it). Apps are **user lane**
(`user_oauth_apps`, registered by the user) or **platform lane**
(operator-provisioned `platform_oauth_apps`,
[below](#platform-built-in-oauth-apps)). General sign-in requires an enabled,
published app. Operators can also
[test a draft in one workspace](#test-a-draft-in-one-workspace).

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
  (`listDiscoverablePlatformOauthApps` and `isPlatformOauthAppDiscoverable` in
  `platform-apps.ts`) appear on onboarding Step 2, Integrations **Connect with
  Kody**, the `/connect/oauth` chooser and `integrationPlatformAppList`. Only
  these apps accept general sign-in, reconnect and add-account requests.

Drafts keep serving existing connections (fetch, refresh). Ordinary reconnects
require your own app credentials. **Use draft visibility to hide a
registration** and leave it enabled for existing users. Onboarding features an
ordered allowlist (`onboardingFeaturedPlatformIntegrationSlugs`,
`app/platform-integration-catalog.ts`), still subject to published + enabled;
the account catalog shows every discoverable app that has not been connected. If
an unrelated connection has the same name, the catalog and OAuth chooser keep
the platform slug and suggest an unused name for the new account.

For package credential needs, the
[built-in default lookup](../../../packages/worker/src/integrations/platform-apps.ts)
considers enabled, published apps for the named provider. It prefers an app
whose slug matches the provider; otherwise it preselects an app only if there is
exactly one match.

### Shared client secret stays server-side

Encrypted in `platform_oauth_apps.client_secret_encrypted` (purpose
`platform-oauth-client-secret`; `encryptPlatformOauthClientSecret` /
`decryptPlatformOauthClientSecret`, `secrets/crypto.ts`), deliberately outside
`secret_entries` so no credential reference, and no sandbox code, can reach it.

Host-side refresh, device start, browser exchange and configured revocation read
the secret through
[`getPlatformOauthAppClientSecret`](../../../packages/worker/src/integrations/platform-apps.ts).
The same module checks the secret against the sealed device approval in
`getPublishedDeviceRegistration` and re-encrypts it under the new slug during a
rename. The
[browser exchange](../../../packages/worker/src/app/handlers/account-secrets.ts)
uses the registered token URL and client ID and drops any caller-supplied
`client_secret`. The
[public app projection](../../../packages/worker/src/mcp/capabilities/integrations/platform-app-shared.ts)
omits the shared secret, token options and internal registration revision.

The built-in callback sends the authorization code, redirect URI and any PKCE
verifier to `connectOAuth`. The host validates the request, selects the
registration and snapshots the connection **before** exchanging the code. A
connection change during exchange causes a conflict. The host saves the grant in
the same request and returns a connection summary.

Approval authorizes the save. After submission the Worker can finish even if the
user leaves the callback. The
[callback](../../../packages/worker/start/pages/connect-oauth.tsx) refreshes the
original workspace's credential views when the request settles, including after
in-app navigation or a lost response. Only an active callback updates its status
or clears the browser's workspace selection.

For up to one hour, **Check sign-in** can confirm a submitted save after a lost
response or navigation away from the callback. A successful response clears the
pending check only when the active callback displays the success screen. The
original tab keeps the last ten pending attempts per person and workspace in
session storage. Each entry contains a random ID, connection name, app slug and
deadline. The grant transaction inserts a
[receipt](../../../packages/worker/src/integrations/browser-completion.ts) in
`oauth_authorization_code_claims` under a separate `browser-connect:` prefix.
Its key binds the attempt, workspace, person, name and slug by digest. The
authenticated check reads the primary database and returns whether the save
committed and whether to review a previous authorization. The receipt records
this reminder with a fixed label. It contains no account details or audit ID. An
absent receipt can mean the save is still pending or the record expired. A
receipt cannot establish current access, trigger another exchange or restore a
removed connection.

Every registration save or rename assigns a fresh `registration_revision`, even
within a single millisecond. Existing registrations start with a null revision.
For a built-in browser sign-in, the secret lookup and the transaction that
writes the connection and grant both check the selected revision.

Workspace permission is separate from app availability. Creating a connection
requires `integration:create`. Replacing a grant requires `integration:write` on
the selected credential. After provider approval the combined browser callback
and both built-in device poll handlers
[reload workspace access](../../../packages/worker/src/integrations/platform-connection-access.ts)
on the primary database and recheck that permission on the original target. The
credential transaction checks that the workspace is still active, the role and
access epoch match and the permission decision has not expired. It also checks
the same credential ID and grant version or requires the name to remain unused
for a new connection.

Previews, required scope selection, exact grant checks and account routing
require the combined callback. For other published apps, older browser tabs can
exchange and save in separate requests. Both requests check workspace
permission. Reload the page and restart sign-in if prompted.

### Token request options for built-ins

Operators configure built-ins through `adminPlatformOauthAppSave` and inspect
them with `adminPlatformOauthAppList`. Confidential clients support all the
options below. Device clients support only `requireScopeSelection`. Public PKCE
clients do not accept token options. Omitting `tokenOptions` preserves the
existing settings. Pass `null` to remove them. A supplied object replaces all
options. If a concurrent edit changes the registration during a save, reload its
settings before retrying. The following settings are independent.

- `requireScopeSelection: true` requires at least one permission from the menu
  on connect and reconnect, including device authorization. Use this when
  omitting `scope` could grant default access. List individual permission names.
  Use a dedicated registration with no connections to turn this on or off. Kody
  [checks the request](../../../packages/worker/src/integrations/service.ts)
  even if the provider omits the grant report. For provider confirmation, use
  `requireExactScopes`, which already requires a selection.
- `requireExactScopes: true` requires PKCE, a nonempty list of individual
  allowed scope names and a registration with no existing connections when
  turning the check on or off or replacing the client ID or OAuth endpoints on
  an exact registration. Kody rechecks the source registration at the write,
  including during a rename. Use a dedicated client whose token endpoint reports
  a top-level access token and a space-delimited `scope` field for that token.
  At sign-in and renewal, Kody
  [rejects repeated top-level JSON field names](../../../packages/worker/src/integrations/oauth-token-exchange.ts)
  in the token response, including equivalent escaped names. At sign-in, the
  [scope check](../../../packages/worker/src/integrations/platform-scope-check.ts)
  requires a nonempty `scope` string with one space between names. Each
  requested permission must appear exactly once, in any order, with no extras.
  The device flow is unavailable on this client. A reconnect cannot inherit a
  previous refresh token on this path. Before using the access token, Kody
  [reads the saved grant, ciphertext and current registration together](../../../packages/worker/src/integrations/access-grant.ts).
  Changing the requested set or removing a requested permission from the allowed
  list requires fresh consent. A renewal can omit `scope` only when its stored
  token-response grant still matches the requested and allowed permissions. A
  reported change stops renewal before token replacement. Kody does not revoke
  the provider's grant on rejection. This checks the grant at sign-in and
  renewal. Packages still need appropriate host and operation limits.
- `apiRoute: { field: "region", hosts: ["east.example.com", "west.example.com"], path: "/api/v2", refreshOnApiHost: true }`
  lets the provider select one API host per account. Use a dedicated
  confidential client with PKCE, an empty `requiredHosts` list, no fixed API
  base and no device endpoint. The
  [route policy](../../../packages/worker/src/integrations/platform-api-route.ts)
  accepts a bare lowercase DNS name or HTTPS origin from the specified top-level
  token response field. List up to 20 public hostnames in the token endpoint's
  registrable domain, including private suffix rules. For tenant APIs, a pattern
  like `*.api.example.com` matches one label and requires renewal on the
  original token origin. Kody stores one host on the connection and permits
  bearer requests only to its HTTPS origin. The path sets the default API base
  and does not restrict requests to that path. Missing, ambiguous or unapproved
  destinations stop sign-in. Use another connection name to change regions and a
  new registration to change the route policy for connected accounts. Exact
  scope checks remain optional. A reconnect cannot inherit a previous refresh
  token.
- `jsonBody: true` encodes grant fields and client credentials together as JSON
  for exchange and refresh. It requires `tokenExchangeStyle: "form"`, which
  selects body authentication. For HTTP Basic with JSON use `basic-json`.
- `refresh: { path: "/oauth/refresh", omitGrantType: true }` selects a separate
  refresh endpoint. Leave out `omitGrantType` to send the standard grant type.
- `revocation: { path: "/oauth/revoke", clientAuth: "basic", token: "refresh-only" }`
  enables an RFC 7009 request on disconnect. Use `body` for form credentials.
  Use `prefer-refresh` when an access token is also acceptable as a fallback.

The
[endpoint builder](../../../packages/worker/src/integrations/platform-token-options.ts)
accepts paths without a host, query or fragment. Renewal and revocation use the
token URL's HTTPS origin by default. For regional renewal, set
`apiRoute.refreshOnApiHost: true` and list only exact hostnames. Kody then sends
the shared client credentials to the saved account host on the token path or
configured refresh path. A renewal may omit the routing field. A changed or
invalid value stops renewal before either token is replaced. Revocation always
uses the original token origin. The
[browser exchange](../../../packages/worker/src/app/handlers/account-secrets.ts)
reads token options from the app registration. It does not follow redirects, and
neither do [refresh](../../../packages/worker/src/integrations/token-refresh.ts)
nor [revocation](../../../packages/worker/src/integrations/upstream-revoke.ts)
requests. These options are optional.

Disconnect removes the connection and its grants in one batch. For configured
revocation, the batch matches the credential and its OAuth grant version. A
reconnect supersedes a pending disconnect. Kody gives an in-flight refresh up to
32 seconds to save the rotated token, then removes the local connection even if
the refresh or provider fails. Kody checks the client and settings again before
submitting the removed token.

The audit records the HTTP status and outcome. An RFC 7009 response of 200 means
the submitted token is invalid (`token_invalidated`). Other tokens may still be
valid. Kody records `unconfirmed` for a 200 if a refresh lease remains at
deletion. For exact or routed grants, this also applies while a transfer depends
on its source or a renewal may have issued a successor that Kody could not save.

For example, the provider can rotate a refresh token and return different
permissions. Kody discards the response and records the uncertainty when it
releases the lease. Taking over an abandoned lease preserves the warning too.
The flag follows the grant through retries and transfer. Moving a connection
between organizations does not revoke it.

A reconnect starts a separate grant. Before clearing the previous grant's state,
the
[replacement audit](../../../packages/worker/src/integrations/connection-sign-in.ts)
checks for an uncertain rotation, a refresh lease or a pending transfer in the
same transaction. If any applies, the `credential.value_replaced` event records
`previousGrantVersion` and `previousGrantRevocation: "unconfirmed"`. The success
screen and **Check sign-in** both direct the owner to review the previous
account's connected apps. Disconnect can revoke only the saved replacement. A
later successful revocation says nothing about the previous grant.

Keep these options unset until all Workers support them and deployment health
checks pass. Once configured, follow the
[rollback handoff](../rollback.md#3-when-path-a-is-not-safe) before reverting
any Worker that handles connections.

### Test a draft in one workspace

An operator can test a confidential registration before publication. Set
`preview` on `adminPlatformOauthAppSave` with the test workspace's stable
`orgId` and an ISO 8601 UTC `expiresAt` within the next 24 hours. Keep the app
enabled and in draft. Check both values in `adminPlatformOauthAppList`. The
admin audit records the target workspace and deadline.

1. In the test workspace, open
   `/connect/oauth?provider=<available-name>&platform=<slug>&org=<workspace-slug>`.
   Check the workspace and the private preview note. Use an unused name or
   reconnect a test connection to the same app. The server checks the signed-in
   workspace ID when loading, exchanging the code and saving the connection.
   Enrollment gives members no extra permission to create or replace
   credentials.
2. Use a test account and synthetic data. Check cancellation, consent, the
   requested permissions, a saved app or trigger and token renewal. The normal
   scope menu, host rules, package permissions and provider policies still
   apply. Catalogs, onboarding, package discovery and device authorization stay
   unchanged.
3. Disconnect the test connection and verify provider revocation where
   supported. Save the registration with `preview: null` and verify the link no
   longer offers a built-in sign-in. Omitting `preview` on a registration save
   also closes enrollment. A successful rename clears it unless the edit
   explicitly renews it. **Expiration only closes enrollment.** Existing
   connections can still refresh after the deadline until explicitly
   disconnected. Disabling the registration blocks new sign-ins. Check
   revocation separately at the provider.

If the registration or connection changes during exchange or save, check its
settings before restarting sign-in. The provider can issue a grant before the
local transaction fails. Check for that grant at the provider and remove it even
if Kody has no saved connection.

Open previews only after all Workers support the migration. Clear enrollment and
check the link before a rollback. Earlier Workers hide drafts but can retain
preview settings on edit. After recovery, check the workspace and deadline again
before resuming tests.

### Scope menu

`allowed_scopes_json` is the verified superset a connection may request (the
edit menu); `default_scopes_json` is the minimal onboarding request. Saves fold
defaults into allowed.

The token write stores the provider's reported scopes, source and observation
time together. A new sign-in without reported scopes clears the old report. A
refresh that omits `scope` preserves the previous observation, including its
timestamp. An explicit empty list means no scopes, and malformed data clears the
observation. The requested set stays independent, including for device clients
without a browser authorization URL. A refresh lease guards renewal. Pending
transfers copy the report with the access token during sync and finalization.

Browser flows that exchange and save in separate requests snapshot the
connection at save time, after the token response arrives. These include
workspace apps, pinned connections and older tabs using published built-ins. The
[combined built-in callback](#shared-client-secret-stays-server-side) takes its
snapshot before exchange. Device sign-ins take it when authorization starts.
Pinned connections use the same provider scope check as other sign-ins.

One D1 batch saves app changes, connection settings and the encrypted grant. For
built-in and workspace-managed sign-ins, the batch also queues the credential
creation or changed fields in the organization audit outbox. A token replacement
has its own event. The
[sign-in transaction](../../../packages/worker/src/integrations/repo.ts)
compares the guarded snapshot with the fields it writes. A new connection and
its audit share a host-generated UUID.
[An enqueue failure](../../../packages/worker/src/integrations/connection-sign-in.node.test.ts)
rolls back the grant and any completion receipt. If delivery to the audit
database fails, the scheduled drain retries the queued events.

An existing connection must still match the snapshot's identity, grant version,
app references, requested scopes, hosts, account label and description. The
guard also checks member ownership where applicable. A new connection requires
the name to remain available.

A website sign-in authorized to reuse a workspace app keeps the approved app and
connection snapshot through the provider check. It cannot create, edit or remove
an app. The first write checks the app's slug, timestamps, client ID, endpoints,
provider, label, flow, PKCE, exchange style, scope separator, extra
authorization parameters and failure detection rule. An edit within the same
millisecond can therefore still cause a conflict. A new app requires a free
slug. A rewrite that depends on being the sole connection stops if another
connection has attached. Replacing a shared client secret on the website
requires permission to edit the organization's apps.

A conflict in the guarded write aborts the save without emitting a success
event. For a device-only client, omitting scopes on a settings edit keeps the
previous request. An explicit empty list clears it.

### Host-side token refresh

`integrationTokenRefresh` (`refreshIntegrationTokens`,
`integrations/token-refresh.ts`) resolves refresh token and client secret
server-side, POSTs to the token URL or the
[configured refresh endpoint](../../../packages/worker/src/integrations/oauth-token-exchange.ts),
persists rotations and returns only
`{ ok, refreshed, skippedReason, refreshedAt, refreshTokenRotated }`. Platform
connections must use it. Operators control renewal destinations independently of
package access. User-managed connections may use it and must include the token
host in `requiredHosts`. `integrationSave` cannot add hosts or retarget
`tokenUrl` to an unapproved host. Reconnect at `/connect/oauth` to change hosts.

**Host edits:**
[`setCredentialHosts`](../../../packages/worker/src/app/credential-host-mutation.ts)
updates a Key or user-lane connection with the family `:write` permission.
[Input](../../../packages/worker/universal/credential-host-input.ts) is exact
public hostnames, optional `https://`.
[Editor](../../../packages/worker/src/credentials/credential-hosts.ts) caps at
20 (a longer existing list may stay or shrink), keeps the stored API base host,
includes the token host and records `credential.hosts_updated`. Platform
connections use app hosts or their selected account host. Migration `0143` added
`api.dropboxapi.com`, `content.dropboxapi.com` and `notify.dropboxapi.com` to
Dropbox-token connections ([Dropbox](../../guides/providers/dropbox.md)); users
may remove the latter two. Support: `adminOauthConnectionHostsList`.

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

**Platform apps:** `adminPlatformOauthAppSave` `logoBase64` (`null` clears)
accepts SVG, PNG, JPEG or WebP. The community-icon pipeline sanitizes SVG, then
Cloudflare Images fits every source to 256-pixel WebP (`fit: scale-down`,
quality 90). GETs of objects with `iconFitVersion` other than `2` rewrite the
hashed key in place, falling back to original bytes if Images fails. Assets:
`COMMUNITY_ASSETS` R2 under content-hashed `platform-oauth-app-logos/{slug}/`,
pointed to by `logo_key` / `logo_content_type`; served immutable at public
`/integrations/logos/:integrationSlug`; projections expose `logoPath`.

**User-lane apps:** same pipeline on `user_oauth_apps` (`logo_key`,
`logo_content_type`, `logo_source`, `favicon_source_host`);
`integrationSave.logoBase64` is omit / value / `null`. Without an upload,
connect and account loads fetch the registrable-domain favicon of `authorizeUrl`
(then `apiBaseUrl` / `tokenUrl`) over HTTPS with manual redirects, preferring
`apple-touch-icon` then `rel=icon`, accepting `/favicon.ico` only if it embeds
PNG, stored under `user-oauth-app-logos/{userId}/{slug}/`. The logos route
serves user assets only to the signed-in owner after a platform miss.

**Display order** (integrations and `/@<slug>/-/mcp-servers`, matched by name or
`url` host): explicit upload → provider mark → auto-favicon → letter. Login and
onboarding use inline `ProviderIcon`.

**Provider marks** (`platform_provider_marks`: slug, label, aliases, logo) make
brand marks data, not deploys (`/admin/provider-marks`,
`adminPlatformProviderMarkSave` / `_list` / `_delete`). Matching: exact slug →
stored or built-in alias (`google-youtube-brand` → `youtube`, `nodejs` →
`nodedotjs`) → longest family key (`github-kent` → `github`, `x-kodykoala` →
`x`) → authorize-host token. The slug is a host label (`api.github.com` matches
`github`) unless the token is under three characters or a generic TLD (`com`,
`app`); exact or suffix aliases beat slug labels (`mail.google.com` → `gmail`).
Built-ins live in `default-provider-mark-aliases.ts`, are stripped from stored
aliases and shown read-only. Assets under `platform-provider-marks/{slug}/`,
served at `/integrations/provider-marks/:slug`. The admin catalog groups by
first letter so thousands of marks do not render at once.

### Admin provisioning

Role-gated `admin` capabilities, audited via `auditAdminCapabilityInvocation`:

| Capability                        | Role                                                                                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `adminPlatformOauthAppSave`       | Create/update; `clientSecret` stored encrypted, never returned; optional `visibility` (omit keeps); `newSlug` renames atomically with secret, logo and connections |
| `adminPlatformOauthAppList`       | Includes `hasClientSecret` and connection counts                                                                                                                   |
| `adminPlatformOauthAppDelete`     | Fails while connections reference it; disable (`enabled = 0`) instead                                                                                              |
| `adminPlatformProviderMarkSave`   | Create/update a mark (slug, label, aliases, `logoBase64`)                                                                                                          |
| `adminPlatformProviderMarkList`   | Marks with serving paths; no user data                                                                                                                             |
| `adminPlatformProviderMarkDelete` | Deletes the row and its R2 asset                                                                                                                                   |

Confidential apps need a stored secret only while `enabled`, so an agent can
stage a config with `enabled: false` and a placeholder client id; the operator
pastes real credentials in `/admin/platform-integrations` and enables. Enabling
re-validates, so a secretless confidential app is never reachable. That page has
separate **Publish** / **Move to draft** and **Enable** / **Disable** controls.

## Where credentials live

| Field                         | Storage                                       | Notes                                      |
| ----------------------------- | --------------------------------------------- | ------------------------------------------ |
| Client id                     | `user_oauth_apps` / `platform_oauth_apps`     | Non-secret OAuth client identifier         |
| Client secret (user lane)     | `user_oauth_apps.client_secret_encrypted`     | AES-GCM; never listed as a user secret     |
| Client secret (platform lane) | `platform_oauth_apps.client_secret_encrypted` | Encrypted at rest; never placeholder-named |
| Access token                  | `user_integrations.access_token_encrypted`    | AES-GCM; resolved by the fetch gateway     |
| Refresh token                 | `user_integrations.refresh_token_encrypted`   | AES-GCM; host-side refresh only            |

Tokens are per-user in **both** lanes. Account export includes both per-user
tables with inline `client_id` (deliberately: non-secret) and never secret
payloads; `platform_oauth_apps` is in no user's export.

## Two independent host gates

Both must allow a destination for connect → refresh → API call:

1. **Connection `requiredHosts`** (plus the `apiBaseUrl` host), enforced by
   `createAuthenticatedFetch` / `assertIntegrationHostAllowed` before a bearer
   is attached. A materialized token is not a gateway-filled reference, so
   secret host policy cannot apply to it.
2. **Each secret's `allowedHosts`**, enforced when placeholders resolve in the
   fetch gateway (client secret on exchange, token mounts).

See
[OAuth integration host allowlist](./index.md#oauth-integration-host-allowlist).

## `/connect/oauth` and authenticated fetch

`/connect/oauth` starts authorization in the browser. The host exchanges the
code, stores token ciphertext and saves the connection.

- No `provider`: a chooser of saved connections startable by name, then
  undiscovered built-ins.
- `?provider=<name>&platform=<slug>` opens a built-in when the connection name
  is available. A saved name takes precedence and opens a reconnect in the
  selected workspace, even if the app slug differs. The connect page shows the
  registered label and permission notes while preserving the connection name.
  The link can suggest a login and scopes from the approved menu. The host
  selects the registered endpoints and hosts with
  `getConnectablePlatformOauthApp` and rechecks scopes. Disabled apps cannot
  connect. A draft needs an explicit, active
  [workspace preview](#test-a-draft-in-one-workspace).
- Connections on discoverable apps reconnect in-lane. Hidden apps without an
  active preview still appear in saved connections. Reconnect is bring-your-own
  (`?provider=<name>` prefills endpoints and scopes, asks for client
  credentials, and reuses saved `scopeSeparator` / `extraAuthorizeParams` from a
  user-lane app).
- Browser sign-in confirms the saved credential ID and returns the grant summary
  from the approved sign-in. When creating a workspace connection, Kody saves
  any eligible creator access and queues the audits in the same transaction.
  Reconnecting never restores revoked creator access. If the database response
  is lost, the host cannot confirm success even if the save committed. For a
  built-in app, use **Check sign-in** before restarting.
- After a confirmed save, Kody looks up optional notification details. A later
  connection with the same name cannot receive the earlier event. When switching
  apps, Kody also checks whether any connections still use the old workspace app
  before removing it. A failed check or removal is logged and may leave the old
  app in place. Neither cleanup nor the notification lookup can undo the
  confirmed sign-in.
- When a member connects their own account through an organization's app, the
  pinned connection must still match the saved ID. Kody checks live membership
  and the creator grant before notifying packages. A failed lookup or audit
  write can leave a saved connection without a creator grant or success event.
  Check the saved connection and have the same member reconnect through the same
  app. This can repair a missing creator grant without restoring a revoked one.
- **Device authorization** (RFC 8628) uses the same implementation in
  `integrations/device-connect.ts` and `connect-oauth-persist.ts` for the
  website (`startDeviceConnect` / `pollDeviceConnect`) and MCP
  (`integrationDeviceConnectStart` / `integrationDeviceConnectPoll`). Callers
  receive an opaque session ID, `user_code` and verification URI. The server
  keeps the device code, client secret and starting connection snapshot in a
  sealed session. Both entry points check permission at start and again against
  the original credential before saving. A transient save failure allows a
  retry.
- For a published device app, the host verifies the client secret on the same
  registration row it uses to check the approved settings. The
  [transaction](../../../packages/worker/src/integrations/repo.ts) compares all
  grant settings including the encrypted secret. The label, description, logo,
  revision, update timestamp and response failure rule do not affect this check.
  The rule applies to API responses after sign-in. Saving an identical secret
  under the same slug keeps its ciphertext. Reordering keys in an equivalent
  settings map preserves the stored JSON. Array order still matters. Display
  edits and these equivalent saves leave the approval usable. If Kody cannot
  read or decrypt the registration, poll the same session again before the code
  expires.
- If a poll or the grant transaction sees the app disabled or unpublished, Kody
  checks for a committed receipt. If none exists, it tries to delete the sealed
  session from KV and returns `invalid_session`. If deletion fails, Kody logs
  the error and returns the same status. Restoring the app before expiry can
  then let a later poll save the cached approval if the grant settings, access
  and original target still match. A change between checks can go unobserved. If
  those approvals should lapse, let outstanding polls finish and device codes
  expire before restoring the app. Check for an unused approval at the provider
  and remove it before starting again.
  [Device sign-in tests](../../../packages/worker/src/integrations/connection-sign-in.node.test.ts)
  cover both creation and replacement.
- New sessions use the `integration-device-session-v2:` KV prefix so a
  rolled-back Worker cannot apply a cached approval twice. Current Workers can
  read completed receipts under the previous prefix. Unfinished sessions under
  that prefix must restart. For v2 sessions without a registration digest, the
  host checks the client, endpoints, exchange settings and allowed hosts sealed
  at start.
- The encrypted grant and a one-hour completion record commit in one D1 batch. A
  hash of the owner and session selects a distinct key in
  `oauth_authorization_code_claims`. The result records whether Kody saved a
  refresh token. A known commit returns `approved` even during a notification
  outage. A receipt replaces sensitive fields in KV for at least five minutes
  after the save, including when the provider code has expired. If the receipt
  write or response is lost, a matching sealed session can recover the result
  from D1 without rewriting the credential or clearing a later failure.
- While delivery is pending, the record also holds opaque event and credential
  IDs, a digest of the grant identity and a 30-second delivery lease. The
  request starts delivery in the background. A later poll or the
  `oauth_purge_expired` maintenance lane retries incomplete discovery and
  transient invocation failures with the original event time and per-package
  idempotency keys. The request hash uses the event, owner and credential IDs so
  changes to display details or the account URL cannot block a retry. Handlers
  receive current metadata. Every five minutes, maintenance can attempt up to
  ten due records without KV. A terminal handler response ends that delivery
  attempt. Kody skips deleted, renamed, failed or superseded grants.
  Acknowledgement leaves only the refresh-token result. Cleanup can remove
  expired events before the first
  [rollback check](../rollback.md#oauth-delivery-and-scope-reports).
- The page leads with provider mark, credentials or connect button, terms and
  **Change scopes**; endpoints, hosts and config sit behind an advanced
  disclosure. An unresolvable `?provider=` offers an agent copy-prompt.

`createAuthenticatedFetch(providerName)` loads the joined connection, refreshes
when needed, and returns a fetch that (1) asserts the host against the
connection allowlist, then (2) attaches the bearer. Capability and search detail
keep a **flat connection-shaped** config (`clientId`, endpoints,
`authorization`, `requiredHosts`); search lists no token or secret values.

## Account UI

`/@<slug>/-/integrations` lists integrations; a row opens its app view,
`/@<slug>/-/integrations/apps/:appSlug` for user apps or
`/@<slug>/-/integrations/built-in/:appSlug` for built-ins, where every
connection is read-only. **Manage connection** links to
`/@<slug>/-/integrations/:name`, the only route that shows that one connection's
usage, reconnect, and disconnect controls; **Close** returns to the app view. A
connection named `apps` or `built-in` resolves at `/@<slug>/-/integrations/apps`
or `/@<slug>/-/integrations/built-in`.

- **Requested scopes** (next reconnect's request; built-in scopes no longer on
  the menu are dropped) vs **Granted scopes** (provider grant, with missing and
  extra), plus built-in menu coverage. Mismatches ask for reconnect, which does
  not guarantee the grant, so recheck; a copy-prompt asks an agent to change
  reconnect scopes.
- Built-ins show "Provided by Kody"; reconnect and add-account use the built-in
  lane while discoverable, else bring-your-own. **Connect with Kody** lists
  undiscovered built-ins (empty while all are draft).
- **Usage grant:** **any context** or **specific packages**.
  `resourceLock({ kind: 'integration', name, package_id })` turns `any` into
  packages mode with that id; on a locked connection it adds nothing and returns
  an owner `approval_url` (unlock, remove or add are website-only). Approval at
  `/@<slug>/-/integrations/approve?name=&package_id=`; approving while `any`
  leaves it `any`.
- **Rotate** (`rotateOauthAppCredentials`) stores a new secret, then
  `rotateOauthAppClientCredentials` so siblings pick up the new client id.
- **Disconnect** (double-checked) and **Delete integration** (user apps) are
  delayed-commit undoable: `disconnectIntegration` / `deleteOauthApp` run after
  the undo window or on leave. Built-ins cannot be deleted.

### Hosted tool listings

Integrations and credential creation use the same published directory and
workspace-bound setup links. Direct apps come first. A declared MCP need looks
up a published listing by exact provider name. An unspecified kind still
requires a fetch-capable credential.

The website and API pass `hosted: { name, revision }` to `mcpServerAdd`. The
capability resolves the current published row before opening a connection. A
stale revision, different URL, bearer token or scope override fails. The saved
credential records the provider name from the listing even when its local alias
differs. It follows existing MCP usage and package permissions. A provider is a
matching hint. It proves neither tool availability nor consent.

## Capability surface

Domain `integrations` (`mcp/capabilities/integrations/domain.ts`):

| Capability                                       | Role                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `integrationSave` / `_get` / `_list` / `_delete` | Connection CRUD with flat `clientId` output                                                         |
| `resourceLock`                                   | Integration package lock (`kind: integration`); narrow-only (security invariant 16); website unlock |
| `integrationOauthAppList`                        | Apps with connection counts and sibling connection names                                            |
| `integrationOauthAppDelete`                      | Delete a user-lane app and every connection on it                                                   |
| `integrationOauthAppRotateCredentials`           | Rotate shared app `clientId` / client-secret name                                                   |
| `integrationPlatformAppList`                     | Published direct apps and hosted MCP listings with workspace setup paths                            |
| `integrationTokenRefresh`                        | Host-side OAuth refresh; returns metadata only, never token values                                  |
| `integrationDeviceConnectStart` / `_Poll`        | RFC 8628 device grant; credentials persist server-side; no token/`device_code` out                  |

## Account deletion order

`account-data-targets.ts` lists `user_integrations` before `user_oauth_apps` so
`ON DELETE RESTRICT` cannot block cleanup without cascades. Global
`platform_oauth_apps` is not a target; deleting a user's connections releases
their references to it.

## Related docs

- [Data storage](./data-storage.md): D1 inventory and JSON shadow schemas
- [OAuth guide](../../guides/oauth.md): agent-facing `/connect/oauth` workflow
- [Primitives map](./primitives.yaml): `integrations` primitive and
  `integration-host-allowlist` invariant
