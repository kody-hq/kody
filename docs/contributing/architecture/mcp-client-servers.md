# MCP client servers (user-added MCP servers)

Kody as an **MCP client** of remote servers a user adds: discovered tools become
synthesized capability domains callable as
`kody.mcp["<server-name>"].$tools.<tool>(input)`. The inverse of `/mcp` (Kody as
server); unlike dial-in MCP servers (WebSockets), these are **remote-only** and
Kody dials out over HTTP with the Agents SDK `MCPClientManager`. User docs:
[connect remote MCP servers](../../use/mcp-client-servers.md).

## Components

- **`McpClientHub` DO** (`packages/worker/src/mcp-client/hub.ts`): class on
  `kody-platform`; origin and runtime bind `MCP_CLIENT_HUB` via `script_name`.
  One per user (stable MCP `userId`). Its `MCPClientManager` persists servers,
  OAuth client registrations and tokens in DO SQLite. RPCs: `addServer`,
  `reconnectServer`, `refreshServer`, `removeServer`,
  `setPreRegisteredOAuthClient`, `readPendingAuthorization`,
  `handleOAuthCallback`, `getSnapshot`, `callTool`, `operate`, `readInputUrl`,
  `receiveEventWebhook`, `reconcilePackageWatches`, `purgeForAccountDeletion`.
  Add, reconnect, refresh, remove, OAuth client changes, callbacks and
  transferred-server connects serialize per server (each can replace the SDK
  connection). Refreshing an unknown server returns `disconnected` with
  remove-and-add guidance.
- **D1 `mcp_server_settings`** (`0001-squashed-init.sql`, usage in `0031`,
  `last_error` in `0054`): id, name, url, enabled, `usage_mode` /
  `allowed_packages_json`, favicon columns and sanitized `last_error` JSON. D1
  answers "which servers are enabled" without waking the DO; the DO owns live
  state and tokens. Hub `connectionError` is ephemeral, so incomplete settles
  write `last_error`, shown under Status. `usage_mode` is `any` (execute plus
  every package) or `packages` (listed saved package ids; execute denied).
- **Logos:** account loads fetch the registrable-domain favicon of `url` with
  the user-lane OAuth app pipeline into `user-mcp-server-logos/{userId}/{id}/`,
  served to the owner at `/account/mcp-servers/logos/:serverId`. Order: operator
  provider mark (server name or `url` host), favicon, letter.
- **Hub client** (`mcp-client/hub-client.ts`): snapshots cached per user 30s,
  invalidated on every mutation.
- **Settings service** (`mcp-client/settings-service.ts`): names
  `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`; https URLs (http only for loopback);
  keeps D1 and the hub in sync. Optional `bearerToken` becomes an
  `Authorization` header stored only in the hub's SDK `server_options` (never D1
  or API responses); `registerServer` copies static `transport.headers` into
  `transport.requestInit.headers` (`mcp-client/transport-headers.ts`; explicit
  `requestInit.headers` win).
- **Protocol negotiation:** prefer MCP `2026-07-28` (`server/discover`); fall
  back to the 2025 `initialize` handshake when the server is 2025-era, the auto
  probe gets no answer in 10s, or modern negotiation reaches `connected` /
  `discovering` without a `ready` catalog (same-server retry with
  `versionNegotiation: { mode: 'legacy' }`, no host allowlist).
  [Restore](../../../packages/worker/src/mcp-client/restore.ts) and
  [reconnect](../../../packages/worker/src/mcp-client/reconnect.ts) discard
  stale 2025 session state and default to auto; a successful timeout fallback is
  remembered per server until user reconnect or `addServer` replacement.
  Header-mismatch, unauthenticated and `-32022` probe results are not 2025
  verdicts; after OAuth the hub retries `server/discover` with the token, then
  the legacy retry.

## Provider-hosted tools in Integrations

The public connection details in `platform_hosted_mcp_choices` are independent
of workspace settings, direct OAuth applications and onboarding recommendations.
The first directory migration seeded ten listings. Subsequent updates are data
changes. Both operator capabilities require a site admin. The shared admin audit
helper attempts to log each operation. A failed audit write does not undo a
directory change. Confirm publication by reading back the current revision.

An address must have a fully qualified DNS name. Use the canonical ASCII form
for international names. Reserved hostnames and IP addresses are ineligible. The
public directory skips malformed listings. The admin list separates them into
`invalidEntries`, showing only the validated name and revision. To repair one,
save a valid draft with that name and `expectedRevision`, then review it again.
A null name or revision requires a database repair.

1. Call `adminPlatformHostedMcpList` to check existing names and endpoints. Use
   `adminPlatformHostedMcpSave` with a stable `name`, unique `label`, canonical
   public HTTPS `url`, a plain language `description` and `visibility: "draft"`.
   Omit `expectedRevision` only for a new entry. Include the permission and cost
   risks in the description. Keep credentials, signed URLs and
   workspace-specific data out of this table. For providers that report granted
   scopes, set the optional `oauthScopes` list and explain the requested actions
   in the description. Set `allowedTools` to limit what Kody can call through
   this connection. One address can have multiple listings with different
   permission or tool sets. Give each product or access level its own name and
   label. Reordering names cannot create a new choice.
2. Confirm distribution rights. In an isolated workspace, add the exact address
   as a custom server with the same `oauthScopes` and `allowedTools` in
   `mcpServerAdd`. Restrict **Usage** to the reviewed package. Check
   cancellation, consent, an actual task with synthetic data, removal and
   provider revocation. A tool list alone cannot verify access.
3. Read back the draft. Send the same fields, including the exact permission
   list in the same order, with `visibility: "published"` and `expectedRevision`
   set to the draft revision. A stale revision or a change to the reviewed text
   or address fails. To withdraw or edit a listing, save a draft with the
   current revision. This leaves saved servers and grants intact.

Integrations reads published entries when the service list opens. Setup shows
the requested permissions and allowed tools. The host rechecks the name, address
and revision on add, takes the restrictions from D1 and rejects a bearer token.
Publishing never contacts a provider or grants access.

Reuse requires the same stored listing, address, permission set and tool set. A
custom server or an older account without a stored listing stays separate, even
at the same URL. Changing the label cannot change the stored listing. Setup
offers an unused local name when needed. The server checks that name against
workspace accounts before contacting a provider. If status is unavailable, setup
cannot reuse a previous connection.

The directory preserves the reviewed scope order and stores a sorted copy for
uniqueness. An inconsistent row stays hidden until an administrator saves a
corrected draft and publishes it again.

Withdrawal blocks the next listing lookup. It does not cancel an add that passed
its final check. Links from before the directory have no revision marker and can
still open custom setup. A rollback to the compiled list can restore withdrawn
choices. Check the target version before rolling back a withdrawal.

### Tool limits on a connection

Use the smallest set of exact tool names that covers the workflow. The list
accepts 1–80 distinct, case-sensitive MCP names, up to 128 characters each and
4,000 characters with separators. It is stored in sorted order in the directory.
Copy the original names from the server’s `tools` in `mcpServerList`. The
JavaScript accessor returned by search may have a different spelling. An omitted
list allows every current and future tool. Test a blocked operation against a
local fixture before publishing the listing.

A new connection is required to change a limit. Tool names cannot constrain
arguments, guarantee behavior or narrow a provider grant. Avoid general dispatch
tools when they could run unrelated operations. Check provider consent
separately and restrict **Usage** to reviewed code. Before publishing, confirm
that every serving Worker can load and apply the tool list.

The migration copies every directory row into `platform_hosted_mcp_choices`.
Previous deployments can still read the original table. Triggers reject writes
from the older application. Saving a replacement hides the original listing from
those readers in the same transaction. Only the new directory can offer new or
changed choices. During rollback, pause edits and keep the enforcing platform
version. Hiding a listing leaves saved connections active. Follow
[the rollback procedure](../rollback.md#saved-mcp-permissions) for interrupted
sign-ins and transfers. Keep both tables until all serving and rollback versions
use the new one. [Issue #7035](https://github.com/kody-hq/kody/issues/7035)
tracks the checks required to retire the original table and its triggers.

### Optional permissions on hosted servers

The directory reads `oauth_scopes` from the listing. An older directory hides
entries that use this column. Custom setup can accept a list immediately, so
deploy and verify the [enforcing hub](#saved-permission-limits) before enabling
either path. Before publishing a limited listing, verify that all serving
Workers can show the listing and carry its exact request through setup. Keep the
enforcing platform version or a compatible successor even if setup rolls back.
Withdrawing entries leaves existing grants active. Follow the
[rollback procedure](../rollback.md#saved-mcp-permissions) for pending
authorizations and transfers.

The consent page checks the pending URL and shows the requested permissions. A
provider can present additional choices. Review its consent screen and check the
actual operation with the intended account. Permission names alone cannot
restrict tool discovery or prove what a tool does. Limit package access and
verify revocation separately.

## OAuth flow

After restoring connections, the hub runs a slice of the
[OAuth state sweep](../../../packages/worker/src/mcp-client/oauth-state-sweep.ts).
Each slice scans up to eight pages of 128 rows across registered servers. It
deletes matching SDK state records older than 24 hours. A full page resumes
after its last key. Passes start at least an hour apart per hub instance.

1. `addServer` registers callback
   `<canonical-app-origin>/account/mcp-servers/oauth/callback` (from
   `APP_BASE_URL`, not the request host) plus any `bearerToken` header
   (including the `requestInit` copy).
2. OAuth servers get Client ID Metadata Documents when the authorization server
   advertises `client_id_metadata_document_supported` and the callback is HTTPS
   (`client_id` = `{canonical-app-origin}/oauth/client-metadata.json`), else
   Dynamic Client Registration. With neither (GitHub's remote MCP), use a
   [pre-registered OAuth client](#pre-registered-oauth-clients); without one
   connect fails and Status says so. The connection parks in `authenticating`
   with the provider URL in the hub's SQL.
3. Callers get `authorizationPending`. Every `authUrl` (account UI,
   `mcpServerAdd` / `mcpServerList` / `mcpServerReconnect`) points to the
   [consent page](../../../packages/worker/src/app/handlers/org-mcp-server-authorize.ts)
   at `/@<slug>/-/mcp-servers/:serverId/authorize`, which requires a signed-in
   org member with `integration:write`. It reads `readPendingAuthorization` and
   shows server name, authorization-server host and client mode
   (`pre-registered` when `client_id` is the configured client, else `cimd` or
   `dcr`). Continue posts a form token (HMAC over person, org, server and
   pending URL, `mcp-client/authorize-consent.ts`; reconnect retires older
   forms). Cross-origin protection, CSP no-framing and `form-action 'self'`
   apply, so the page fetches, receives the provider URL as JSON and navigates
   via a `rel="noreferrer"` link (providers checking Referer never see Kody's).
4. **Callback:** authenticate the session cookie and pick the hub from `state`
   (`<nonce>.<serverId>`): the owning org's hub when the person can bind to it
   with `integration:write`, else the session org's (the URL has no slug). The
   hub's SDK exchanges the code, matching `state`. People outside the org find
   no state; same-org `integration:write` holders share a hub.
5. **Settle:** success only at `ready`. After the code exchange the hub runs
   `discoverIfConnected` like add/reconnect. Otherwise the callback fails with a
   sanitized reason: phase (`token exchange`, `resource metadata`,
   `mcp initialize`, `server/discover`, `tools/list`), HTTP status and short
   body snippet, MCP / resource / authorization-server URLs without query
   secrets, and an attempt id for log grep (`mcp discover timeout incomplete`,
   `mcp discover retrying legacy handshake`,
   `mcp oauth callback settle incomplete`; not stored on episodes). It is also
   saved to `last_error`. The UI shows "Discovering tools" only while in flight
   and "Tool discovery didn't finish" when `last_error` exists. Any
   `discoverIfConnected` timeout (add, reconnect, refresh, settle) retries the
   2025 handshake, then writes `last_error` (`tools/list` after a catalog
   attempt, else `server/discover`).
6. **Replays and recovery:**
   - Used or missing `state` recovers without an internal error; stored tokens
     (prefetch, Back) settle without reminting. HEAD on the callback returns 200
     without consuming `state`. Replays while `connected` / `discovering` /
     `connecting` keep tokens and retry discovery but report `auth=success` and
     clear `last_error` only at `ready`. A successful exchange clears stale
     token-recovery errors.
   - Origin and redirect-URI rejections are enriched with `oauthClientOrigin`
     and `oauthCallbackUrl`.
   - A ready connection that parks on `authenticating` gets a durable
     `last_error` (phase `token exchange`, which covers code and refresh
     failures); `mcpServerList` exposes `hasRefreshToken`, never tokens. A grant
     reaching `ready` without a refresh token after the server advertised
     `refresh_token` or `offline_access` keeps a Status warning; a later grant
     with one clears it.
   - `saveTokens` keeps an existing refresh token when omitted (RFC 6749),
     mirrors it to a server-scoped sidecar (SDK `tokens()` is keyed by client
     id, which restore can lose), serializes saves and keeps OAuth discovery for
     scopes. `tokens()` rebuilds from the sidecar and `/token` keys.
     `invalidateCredentials('tokens'|'client'|'all')` infers `clientId`, deletes
     `/token` keys and the sidecar (no replay of a rejected grant) and skips a
     `tokens` wipe if a save finished after the request; remove and callback
     remint also delete the sidecar. Refresh advertising is read from top-level,
     `authorizationServerMetadata` and `resourceMetadata`.
   - Reconnect first tries `connectToServer` with stored tokens; it remints only
     when that cannot reach `ready` with no authorization URL, or the callback
     URL changed (the only case token blobs are dropped). Rotating refresh-token
     reuse needs human re-auth via Reconnect.
7. Redirect to `/@<slug>/-/mcp-servers/:serverId?auth=success|error` when a
   server resolves (including failures), else
   `/@<slug>/-/mcp-servers?auth=error`. **Tokens live only in the DO.**

Providers that allowlist origins or redirect URIs must allow the canonical app
origin and callback path; the CIMD document's `client_id` equals its URL and
lists the same redirect URI.

If a server's live identity lacks the owner org or authorizing person, the
[OAuth provider](../../../packages/worker/src/mcp-client/client-id-metadata.ts)
asks the user to reconnect instead of returning a new authorization URL. A
[provider test](../../../packages/worker/src/mcp-client/client-id-metadata.node.test.ts)
checks that this path leaves the stored grant intact.

### Saved permission limits

The workspace hub enforces two optional limits for the lifetime of a
registration. The first deployment adds the hub methods alone. Confirm that
deployment before connecting a caller to either method. See the
[rollback procedure](../rollback.md#saved-mcp-permissions).

- `addScopedServer` records the requested OAuth scopes. Where the provider
  advertises them, the hub limits dynamic registration and the authorization URL
  to that selection. A new grant must explicitly report a subset. A refresh can
  narrow the grant or omit the scope field to retain the previous grant. An
  invalid or broader response fails before the hub saves the token. Check the
  grant at the provider if an exchange fails.
- Only an authorization code exchange with a verified attempt and matching actor
  can replace a grant. A reconnect can renew a token but cannot use an earlier
  callback to broaden access. If the provider asks for an additional permission,
  the existing grant and the new offer must cover the selection. The sealed
  refresh record keeps the client, issuer when supplied and the latest approved
  scopes together. A missing SDK token row can recover that grant without
  guessing scopes or borrowing another client’s token.
- `addToolLimitedServer` records exact, case-sensitive tool names. It can also
  request an OAuth limit. The hub filters discovery and checks each call,
  including calls from packages. A corrupt tool list permits no tools. New
  provider tools stay hidden until explicitly selected on a new connection. Tool
  names cannot restrict the arguments or side effects of an allowed tool.
- A reconnect can replace the SDK connection for the same registration. Pending
  calls recheck the registration and tool list before dispatch. Removing the
  server and adding another under the same ID invalidates them. Registration
  cannot overwrite a staged transfer. A failed registration drops its new limits
  only when the SDK did not save a server row.
- A hub status field set to `null` confirms no corresponding limit. An absent
  field means the limit is unknown. An operational restart restores the saved
  request without reading tokens for the website. Cold status cannot confirm a
  current grant. Approving a sign-in or looking at a tool list alone cannot
  establish the permissions the authorization server actually returned.

Transfers include an explicit declaration of both limits alongside the stored
values. The receiving hub verifies them before staging, on a repeated stage and
before activation. An older export with no declaration requires a retry with a
compatible sender. A transfer already staged before the first release can finish
only if neither limit is present.

### Pre-registered OAuth clients

An owner can set one server's OAuth client ID and secret, only from its settings
page (`setMcpServerOAuthClient` / `removeMcpServerOAuthClient`,
`integration:write`). Nothing returns the secret after save.

- **Storage:** sealed with `SECRET_STORE_KEY` (purpose
  `mcp-server-oauth-client-secret`, AAD = server id) before the hub call; the
  hub alone stores `{ clientId, sealedClientSecret }`
  (`mcp-client/preregistered-oauth-client.ts`). Snapshots carry only the public
  id (Replace and Remove in UI).
- **Use:** the hub's `clientInformation()` returns it before the SDK considers
  CIMD or DCR, so it always wins; token requests use `client_secret_basic` or
  `client_secret_post` as supported. The SDK's re-save is skipped so the opened
  secret never lands in plain DO storage.
- **Changes** drop tokens and CIMD/DCR registrations, start a fresh connection
  episode (so the parked approval is not a failed refresh) and a fresh
  authorization. Committed once stored; a failed restart becomes `last_error`,
  not a rollback. Serialized per server.
- **Audit:** `mcp_server.oauth_client_set` / `_replaced` / `_removed` with
  server name and client id, never the secret.

## Capability synthesis and invocation

- **Registry:** `getCapabilityRegistryForContext` loads the bound org's enabled
  servers from D1, including package-locked servers, plus hub snapshots.
  `synthesizeMcpServerToolDomain` (`mcp/capabilities/mcp-server/index.ts`)
  builds domain `mcp:<server-name>` with `mcp:<server-name>:<tool>`
  capabilities, `source: 'mcp-server'`. A ready server with prompts, resources,
  or templates can have a domain even without tools. Unscoped
  `search({ query })` ranks servers as `mcp-server` entities. Open
  `search({ entity: "mcp-server:<name>" })` for the catalog, or list
  `search({ domain: "mcp:<name>" })` for tool capabilities.
- **Discovery and runtime:** Search and `metaListCapabilities`
  [filter tool capabilities and catalog-only domains by visible server ID](../../../packages/worker/src/mcp/capabilities/access-control.ts#L522-L560).
  Execute retains the capabilities so an imported package can dispatch under its
  own grant. The
  [credential resolver checks the grant at call time](../../../packages/worker/src/credentials/mcp-resolver.ts#L35-L47).
- **Execute:** Use `kody.mcp["<server-name>"].$tools.<tool>(input)`; search
  detail returns the accessor. On a connected server, a call to a tool missing
  from the saved list can trigger a refresh. If the tool is still missing, the
  error lists the available tools. The direct call
  `kody.mcp["<server-name>"].<tool>(input)` is still accepted. Remove when:
  codemod `0023-mcp-tools-namespace` scans report no saved package calling a
  tool directly.
- **Package-local CLI hops** send `{ packageBinding }` so the call acts as that
  claimed package ([Open API](./open-api.md#capabilityproxy)).
- **Call path:** worker → credential door `callTool` → hub `callTool` →
  `McpHubFeatures` → the connection's SDK client on 2026-07-28, or
  `MCPClientManager.callTool` on 2025 → remote. The door writes one `mcp.call`
  org audit row (method, tool, server, outcome, error class, duration);
  `credential.resolve` stays the connection decision. Results needing protocol
  content upstream (non-text blocks) use `__mcpContent` / companion markers;
  structured content and `isError` are kept
  ([raw MCP content blocks](../../use/raw-content-blocks.md)). Malformed blocks
  are rejected with a source-specific error; URL-only image/audio is not
  fetched.

## Beyond tool calls (2026-07-28)

`McpHubFeatures` (`mcp-client/hub-features.ts`) handles operations beyond a
plain tool call. Both paths resolve the same connection through
`connectMcpServer`. `runMcpServerOperation` uses the credential door's `operate`
rather than plain `callTool`. Both use the same usage mode and package grant
checks and write an audit row. The
[audit writer](../../../packages/worker/src/credentials/mcp-call-audit.ts)
records the allowlisted method (such as `prompts/get`), redacts unknown methods,
and omits `toolName` when absent. It does not store arguments, results, or error
messages. A connection with a saved tool limit is tools-only, and task or resume
follow-ups pass the limit of the tool that started them.

### Publishing on Kody's own `/mcp`

A server's settings row carries `exposure_json`: per kind (prompts, resources,
resource templates), `all` or a list of exact names, URIs or URI templates.
`NULL` publishes nothing, which is the default. `registerExposedMcpServers`
(`mcp/register-exposed-mcp-servers.ts`) runs with Kody's own tools on both
`/mcp` lanes and registers the chosen entries from the hub's read snapshot.
Remote tools are never registered; Kody's tool list stays `search`, `execute`
and `api`.

- **Names:** `helpdesk/triage` for a prompt or resource name.
- **URIs:** `kody+helpdesk+tickets://42`. Only the scheme changes, so a URI
  template still expands and the original URI is recovered exactly.
- **Reads:** `prompts/get` and `resources/read` call `runMcpServerOperation`,
  the path `$prompts.get` and `$resources.read` use, so access checks and audit
  rows match. An input request becomes an error that names the `execute` call
  where the caller can answer it.
- **Not published:** a disabled server, a server limited to packages, a
  connection with a tool limit, and a server that is not connected.
- **Setting it:** The server's page calls the same
  [`mcpServerSetExposure` capability](../../../packages/worker/src/mcp/capabilities/mcp-servers/mcp-server-set-exposure.ts#L40-L55),
  which checks `integration:write` on that server. The
  [settings service writes a `credential.details_updated` audit row when exposure changes](../../../packages/worker/src/mcp-client/settings-service.ts#L475-L484).

- **Accessor namespaces** in execute on `kody.mcp["<server-name>"]`: `$tools`,
  `$prompts`, `$resources`, `$changes`, `$tasks`, `$events`
  ([usage](../../use/mcp-client-servers.md#prompts-resources-tasks-and-events)).
  Tool names are slugged to word characters, so `$` cannot collide.
- **Snapshots and search:** snapshots carry prompts, the first 200 resources and
  resource templates. `search({ entity: "mcp-server:<name>" })` lists them in
  their own sections; they are ranking keywords, not capability rows.
- **Input requests:** a call that needs input returns a `__mcpCall` envelope
  with `status: 'input_required'`, `requests` and an opaque `resume`. On a
  2026-07-28 server the token wraps the server's `requestState` without storing
  that state in the hub. On a 2025 server the hub answers `elicitation/create`
  by parking the open call in memory for five minutes; a late resume returns
  `expired`. Form requests are answered by the caller. The
  [URL-mode `url` field](../../../packages/worker/src/mcp-client/hub-features.node.test.ts)
  points at `/@<slug>/-/mcp-servers/:serverId/input/:id`, whose
  [loader](../../../packages/worker/src/app/handlers/org-mcp-server-input.ts)
  requires sign-in and `integration:use` on the saved server and returns only
  HTTP(S) targets. The hub stores the provider URL with a 30-minute expiry; it
  is removed on resume or on a read after expiry. Sampling and roots are not
  advertised, and an embedded request for either fails the call.
- **Tasks:** when a tool returns a task, the hub polls for 20 seconds, then
  returns `status: 'working'` with a handle. The hub stores one row per task
  (id, tool, caller scope, registration, expiry) and no results. A handle
  answers only the caller scope that started it
  ([test](../../../packages/worker/src/mcp-client/hub-features.node.test.ts)).
- **Events:** `$events.poll` is a one-shot poll. Packages subscribe with
  `mcp.server.event`; the hub asks the server for webhook delivery and falls
  back to polling on the alarm. `POST /webhooks/mcp-events/:ownerId/:serverId`
  [returns 404](../../../packages/worker/src/app/handlers/mcp-event-webhook.ts)
  for a missing or disabled saved server. Otherwise it forwards the POST to the
  hub, which
  [verifies the Standard Webhooks signature](../../../packages/worker/src/mcp-client/hub-features.node.test.ts)
  with a hub-issued secret, sealed at rest, before dispatching the event.
- **Change notices:** on a resource watch, `$changes.poll` or alarm wake, the
  hub opens `subscriptions/listen` (2025 servers: list-changed handlers and
  `resources/subscribe`). A listen stream has no replay, so the hub also
  compares hash-only fingerprints of each list on snapshot reads,
  `$changes.poll` and alarm wakes (watched resources on the last two) and writes
  differences to a durable per-server change log (500 rows, 7 days). The stream
  closes after 30 idle seconds and is never used to keep the hub alive.
- **Alarm:** set only while a package subscription or an unexpired watch exists,
  from 60 seconds backing off to 5 minutes. It re-lists, compares, polls event
  subscriptions and delivers through the package subscription invoke path, with
  its metering and limits.
- **Telemetry:** `recordMcpClientEvent` counts input rounds, URL page opens and
  expiries, task lifecycle, event polls, deliveries, gaps, webhook subscriptions
  and signature failures, listen opens and closes, change notices by kind and
  source, alarm wakes and remote calls per wake.
- **Lifecycle:** re-adding a server changes its registration id, which
  invalidates resume tokens, task handles, watches and the change log. Removal
  and account deletion delete all of it. None of it is transferred.

## Management surfaces

- **UI** `/@<slug>/-/mcp-servers`: add (optional bearer), authorize, reconnect,
  refresh, enable/disable, package usage, published prompts and resources,
  pre-registered client, remove; live state, tools and mark.
- **Capabilities** (`mcpServers`): `mcpServerAdd` (optional `bearerToken`),
  `mcpServerList`, `mcpServerReconnect` (explicit authorization restart),
  `mcpServerRefresh`, `mcpServerRemove`, `mcpServerSetEnabled`,
  `mcpServerSetExposure`.
  `resourceLock({ kind: 'mcp_server', server, package_id })` locks an
  any-context server to its first package; on a locked server it adds nothing
  and returns an owner `approval_url`. Unlock and extra grants are website-only
  (integrations use kind `integration`).
  `resourceLock({ kind: 'secret', name, package_id })` returns an approval URL
  and never adds `allowed_packages`.

## Isolation and lifecycle

- Every path is `userId`-scoped (D1, hub id, synthesis). Account deletion purges
  the hub (`purgeForAccountDeletion`) and settings rows; export includes the
  settings rows ([data storage](./data-storage.md)).
- **Episodes** (`mcp-connection-episode/<id>` in hub storage): after `ready`, a
  `disconnected` / `failed` state gets two lightweight reconnects
  (`connectToServer` + discover, no OAuth) before `mcp.server.disconnected` fans
  out to the owner's packages. Token-recovery parks that stamp `last_error`
  (including never-`wasReady` "no refresh token" parks) also queue the episode.
  The hub client peeks pending events after snapshots, waiting/search peeks and
  mutations, dispatches to same-user subscribers (`waitUntil` on account,
  waiting and callback requests) and acks only dispatched ids. Incomplete
  discovery, retryable invoke failures and failed enabled-server lookups leave
  the notice pending. Recovery emits `mcp.server.reconnected`
  ([package subscriptions](../../guides/package-subscriptions.md)).
