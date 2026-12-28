# Connect remote MCP servers to Kody

Kody can act as an **MCP client**: you add a remote MCP server, and its tools
become callable as `kody.mcp["server-name"].$tools.tool_name(...)`. That is
connection wiring, not package runtime. See
[Packages, integrations, and MCP servers](../guides/packages-integrations-mcp.md)
when those three look interchangeable.

This is the inverse of [connecting your agent to Kody](./connect-your-agent.md)
(where Kody is the MCP _server_).

## Add a server

1. Open `/@<slug>/-/mcp-servers` or call `mcpServerAdd` with a kebab-case name
   and HTTPS URL. PostHog uses `https://mcp.posthog.com/mcp`; Kody rewrites the
   exact root to `/mcp`.
2. For static auth, submit `bearerToken` (bare token, scheme-prefixed, or full
   Authorization header). The
   [add response](../../packages/worker/src/mcp/capabilities/mcp-servers/mcp-server-add.ts)
   omits the token. For OAuth, open the returned
   `/@<slug>/-/mcp-servers/:serverId/authorize` link, verify the provider and
   client type, then select **Continue** and approve.
3. Confirm with `mcpServerList` and `search({ entity: "mcp-server:<name>" })` or
   `search({ domain: "mcp:<name>" })`. If no tools appear, inspect server Status
   for the sanitized phase, HTTP error, and attempt ID; then reconnect.

[Waiting](./waiting.md) lists user-actionable failures. Status and
`mcpServerList.error` show sanitized refresh warnings, even while Connected if a
refresh-capable provider omitted the refresh token. The
[`hasRefreshToken` status field](../../packages/worker/src/mcp/capabilities/mcp-servers/shared.ts)
is a boolean. Omission during rotation preserves a stored token; concurrent
rotation shares one exchange. Reconnect tries refresh first. Reauthorization
clears stale token state and callback replay reuses the first result. Kody emits
`mcp.server.disconnected` when it parks a connection that was ready.

## Prompts, resources, tasks and events

In execute, call tools as `kody.mcp["name"].$tools.tool(input)`. The other
namespaces below use the same accessor, and
`search({ entity: "mcp-server:<name>" })` lists the prompts, resources and
resource templates it found.

```js
const s = kody.mcp['helpdesk']
await s.$prompts.list()
await s.$prompts.get('triage', { ticket: '42' })
await s.$resources.list({ cursor })
await s.$resources.templates()
await s.$resources.read('tickets://42')
await s.$resources.watch('tickets://42', { ttlMs })
await s.$changes.poll({ cursor, waitMs })
await s.$tasks.get(taskId) // also wait(taskId, { timeoutMs }), cancel(taskId)
await s.$events.list()
await s.$events.poll({ name: 'ticket.created', cursor })
```

A call that cannot finish yet returns an envelope instead of a result:

| `__mcpCall.status` | Meaning                                | Next step                                                        |
| ------------------ | -------------------------------------- | ---------------------------------------------------------------- |
| `input_required`   | The server asked a question            | Repeat the call with `{ resume, responses }` in the options slot |
| `working`          | A long-running tool returned a task    | `$tasks.wait(task.id)` or `$tasks.get(task.id)`                  |
| `expired`          | A 2025 server's question is now closed | Start the call again                                             |
| `cancelled`        | The task was cancelled                 | None                                                             |
| `failed`           | The task failed                        | Read `message`                                                   |

Pass the options as the second argument to a tool call or `$resources.read`, or
as the third argument to `$prompts.get` (pass `{}` for prompt arguments if there
are none).

`requests` is keyed by request name. A `form` request has a `message` and a
`requestedSchema`; answer it yourself in `responses`, as
`{ [name]: { action: 'accept', content } }`. In a URL-mode request, the
[`url` field contains a Kody page link](../../packages/worker/src/mcp-client/hub-features.node.test.ts),
not the provider URL. Send the link to someone who can use the saved server,
then resume. The
[page loader](../../packages/worker/src/app/handlers/org-mcp-server-input.ts)
requires sign-in and `integration:use` on the server.

`$resources.watch` lasts up to 24 hours (50 per server). `$changes.poll` returns
`{ changes, cursor, gap }`: list changes for the server and updates to resources
you watch. Each change names the list or URI, not its content
([watcher test](../../packages/worker/src/mcp-client/hub-features.node.test.ts)).
Without a cursor, polling starts at the current head. A cursor older than the
retained log or from a previous registration can report `gap: true`. The hub
compares current fingerprints with retained baselines; it does not replay every
change that happened while disconnected. Packages can subscribe instead; see
[package subscriptions](../guides/package-subscriptions.md#mcpserverevent).

Servers still on the 2025 protocol support prompts, resources, input requests
and change notices. Tasks and events need a 2026-07-28 server that declares
them. A connection saved with a tool limit offers tools only.

## Publish a server's prompts and resources on Kody MCP

By default Kody does not register a connected server's prompts and resources on
its own `/mcp` endpoint. To register them, open the server's page and choose
them under **Publish on Kody MCP**, or call `mcpServerSetExposure`:

```ts
await kody.mcpServerSetExposure({
	server: 'helpdesk',
	exposure: { prompts: 'all', resources: ['tickets://open'] },
})
```

Each kind (`prompts`, `resources`, `resourceTemplates`) is `'all'` or a list of
exact names, URIs or URI templates. An omitted kind publishes none of that kind.
Pass `{}` to clear all exposure. The setter returns `exposure: null` when
cleared; `mcpServerList` omits `exposure` for that server.

A published prompt is named with the server, such as `helpdesk/triage`. A
published resource URI is prefixed the same way, such as
`kody+helpdesk+tickets://open`. Registration uses the server snapshot, which
includes up to 200 concrete resources, and skips resource URIs without a scheme.
Getting a prompt or reading a resource asks the connected server each time.

[Exposure does not register remote tools](../../packages/worker/src/mcp/register-exposed-mcp-servers.node.test.ts#L95-L112);
call them from `execute`. Registration
[skips disabled servers](../../packages/worker/src/mcp/register-exposed-mcp-servers.ts#L24-L39)
and
[servers locked to packages or saved with a tool limit](../../packages/worker/src/mcp/register-exposed-mcp-servers.node.test.ts#L155-L178).
An MCP client that keeps a long session may need to reconnect to see a change.

## Check what a server can do

Some connections in **Integrations** request a specific set of permissions.
Compare the list on Kody's confirmation screen with the provider's request.
Cancel if the provider asks for more. You can see the requested and granted
permissions in the server details after signing in. A tool can appear in the
list even if you didn't grant permission to use it.

For a custom connection, you can supply `oauthScopes` to `mcpServerAdd`. Use the
exact names the provider offers. For example, with a provider that advertises
both permissions, `["tasks:read", "tasks:create"]` requests access to read and
create tasks. Include `offline_access` only when the provider offers it and your
workflow needs it. Leave out `bearerToken`.

Check `mcpServerList` for `oauthScopes.requested` and `oauthScopes.granted`. A
null grant means Kody has no verified permissions to show. If the provider omits
permissions on the first grant or reports extra access, Kody refuses to save the
new token. Check and revoke unwanted access at the provider, including after a
failed sign-in. Use a new server name to change the request. Reconnecting
retains the original list. Leaving out `oauthScopes` uses the server's normal
sign-in flow.

## Lock a server to a package

See [Lock an MCP server to a package](../guides/locked-mcp-server.md) for
runtime access and grant management.

## OAuth allowlists (common failure)

When Kody connects, it identifies itself as an OAuth client using:

- **Client origin:** the deployment's canonical app origin (for hosted Kody,
  `https://kody.codes`)
- **Redirect URI:** `{origin}/account/mcp-servers/oauth/callback`
- **Client ID Metadata Document (HTTPS only):**
  `{origin}/oauth/client-metadata.json`

On HTTPS deployments, Kody presents that CIMD URL as `client_id` when the remote
authorization server advertises `client_id_metadata_document_supported`.
Otherwise it falls back to Dynamic Client Registration. Local `http` origins
skip CIMD and use DCR only.

## Pre-registered OAuth client (GitHub and similar)

When Status asks for a pre-registered client, create an OAuth app at the
provider with the exact callback above. On `/@<slug>/-/mcp-servers/:serverId`,
set **OAuth client** ID and secret, then approve from the returned link. The
[settings action](../../packages/worker/src/app/handlers/account-mcp-servers.ts)
requires `integration:write`. Use the same page to replace or remove the client.
A configured client overrides CIMD/DCR. Any change signs the server out.

For `Invalid origin uri` or redirect errors, allowlist the values shown on the
server page (also `oauthClientOrigin` and `oauthCallbackUrl`), reconnect or
re-add the server, and authorize again. The remote identity provider owns this
list. Static authorization skips OAuth when sufficient.

## Home MCP servers

Household LAN tools (notes, lights, TVs, thermostats, local CLIs) belong on a
process you run at home. Publish that process with Cloudflare Tunnel and Access,
then add the HTTPS `/mcp` URL here as `home` (or another short name). The
[home MCP guide](../guides/local-mcp-tunnels.md) and
[home-mcp-starter](https://github.com/kody-bot/home-mcp-starter) cover CIMD
OAuth, Docker, and the Access path split. After authorize, call
`kody.mcp["home"].$tools.tool_name(...)`.

## Related

- [Architecture: MCP client servers](../contributing/architecture/mcp-client-servers.md)
- [Troubleshooting](./troubleshooting.md)
