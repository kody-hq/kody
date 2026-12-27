# MCP client servers (user-added MCP servers)

Kody as an **MCP client** of remote servers a user adds: discovered tools become
synthesized capability domains callable as
`kody.mcp["<server-name>"].<tool>(input)`. The inverse of `/mcp` (Kody as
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
  `handleOAuthCallback`, `getSnapshot`, `callTool`, `purgeForAccountDeletion`.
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
The migration seeds the ten existing listings. Subsequent updates are data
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

Integrations includes published entries in its deferred catalog read. The setup
page looks up the requested name and checks the exact URL. It offers to open a
saved server when the stored directory identity, address, requested permissions
and allowed tools match. Editing the provider label never changes that identity.
A limited request never matches the default listing. The directory keeps the
original scope order for review and a separate sorted set for uniqueness. Rows
with inconsistent values are hidden until an administrator reviews and saves the
draft. A name collision can use a separate local name while keeping the reviewed
listing. Before adding a listed server, the website rechecks the address and
revision, loads the permission list from D1 and rejects static credentials.
Listing and publishing never contact a provider or grant access.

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

The hub stores the selection under the new server ID before connecting.
`addToolLimitedServer` can also take an OAuth scope request. Its separate RPC
prevents a caller from silently creating an unrestricted connection on an older
hub. The list follows the connection through reconnect, client changes, restarts
and workspace transfer. Removing the server deletes its list. Changing either
limit requires a new connection.

The hub filters discovered tools before returning snapshots and checks the name
again on every `callTool`, including package credentials. Invalid saved lists
block every call. New or renamed tools stay unavailable until reviewed. Tool
names cannot constrain arguments, guarantee behavior or narrow a provider grant.
Avoid general dispatch tools when they could run unrelated operations. Check the
provider consent separately and restrict **Usage** to reviewed code.

The read-only `platform_hosted_mcp` view hides tool-limited entries from older
directory readers. During a rollback, leave directory edits paused until the
current writer is back. Hiding a listing cannot disable a saved connection.
Deploy hub enforcement before enabling setup and verify every running Worker
supports it. Before rolling back beyond that hub, disable affected connections
and withdraw their listings. After automatic recovery, check which hub handles
calls before resuming access.

### Optional permissions on hosted servers

The preceding directory release reserves `oauth_scopes` and hides any listing
where it has a value. Wait for all Workers to support scope limits before
publishing one. Before rolling back, withdraw those listings and pause
reconnections. After an automatic rollback, check for pending authorizations and
verify existing grants with the provider. A hidden listing leaves saved
connections intact. Revoke unintended access before resuming.

`addScopedServer` uses a distinct hub method so an older worker cannot silently
ignore the request. The hub stores the public names with the server ID. They
survive restarts, reconnects and workspace transfers. A different permission
request needs a new server. Removing a server deletes its list. Existing
listings and connections without a list continue to use SDK discovery.

The MCP SDK can select every protected-resource scope or use a challenge, then
add `offline_access`. The registration fetch wrapper narrows Kody's dynamic
client registration at the discovered endpoint. The redirect hook checks the
same selection for every client mode. Both require the SDK's offer to contain
each requested permission. The consent page checks the pending URL and displays
the requested names. A provider can still present additional choices on its own
screen.

The first token response must explicitly report a nonempty subset. A renewal can
narrow that grant. An omitted renewal scope retains the last grant. An
unexpected permission rejects the new response before persistence. The summary
reports only known identifiers. These checks rely on the provider's report and
do not constrain tool discovery or prove what individual tools can do. Check the
real operation, limit package access, and verify revocation at the provider
separately.

## OAuth flow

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
3. **The provider URL never leaves the hub client;** callers get
   `authorizationPending`. Every `authUrl` (account UI, `mcpServerAdd` /
   `mcpServerList` / `mcpServerReconnect`) is the consent page
   `/@<slug>/-/mcp-servers/:serverId/authorize`
   (`app/handlers/org-mcp-server-authorize.ts`), requiring a signed-in org
   member with `integration:write`. It reads `readPendingAuthorization` and
   shows server name, authorization-server host and client mode
   (`pre-registered` when `client_id` is the configured client, else `cimd` or
   `dcr`). Continue posts a form token (HMAC over person, org, server and
   pending URL, `mcp-client/authorize-consent.ts`; reconnect retires older
   forms). Cross-origin protection, CSP no-framing and `form-action 'self'`
   apply, so the page fetches, receives the URL as JSON and navigates via a
   `rel="noreferrer"` link (providers checking Referer never see Kody's).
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

- **Registry:** `getCapabilityRegistryForContext` loads usable enabled servers
  from D1 (`any`, or `packages` including `storageContext.packageId`) plus hub
  snapshots; `synthesizeMcpServerToolDomain`
  (`mcp/capabilities/mcp-server/index.ts`) builds domain `mcp:<server-name>`
  with `mcp:<server-name>:<tool>` capabilities, `source: 'mcp-server'`. Unscoped
  `search({ query })` ranks the **server** (name, description, instructions) as
  an `mcp-server` entity; list tools via
  `search({ entity: "mcp-server:<name>" })` or
  `search({ domain: "mcp:<name>" })`.
- **Execute:** only `kody.mcp["<server-name>"].<tool>(input)`, never flat
  `kody.*`; search detail returns the accessor. A tool missing from the saved
  list triggers one re-read (connected servers only), then fails with the
  refreshed list.
- **Package-local CLI hops** send `{ packageBinding }` so the call acts as that
  claimed package ([Open API](./open-api.md#capabilityproxy)).
- **Call path:** worker → credential door `callTool` → hub `callTool` →
  `MCPClientManager.callTool` → remote. The door writes one `mcp.call` org audit
  row (tool, server, outcome, error class, duration; no arguments or results);
  `credential.resolve` stays the connection decision. Results needing protocol
  content upstream (non-text blocks) use `__mcpContent` / companion markers;
  structured content and `isError` are kept
  ([raw MCP content blocks](../../use/raw-content-blocks.md)). Malformed blocks
  are rejected with a source-specific error; URL-only image/audio is not
  fetched.

## Management surfaces

- **UI** `/@<slug>/-/mcp-servers`: add (optional bearer), authorize, reconnect,
  refresh, enable/disable, package usage, pre-registered client, remove; live
  state, tools and mark.
- **Capabilities** (`mcpServers`): `mcpServerAdd` (optional `bearerToken`),
  `mcpServerList`, `mcpServerReconnect` (explicit authorization restart),
  `mcpServerRefresh`, `mcpServerRemove`, `mcpServerSetEnabled`.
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
