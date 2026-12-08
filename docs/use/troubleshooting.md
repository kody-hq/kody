# Troubleshooting

## Contact support

Open [Support](https://kody.codes/support) or email `support@kody.codes`. For
another deployment, use `support@<APP_BASE_URL hostname>`. For DNS or missing
verification mail, see [site and mail help](../guides/cant-open-or-get-mail.md).

## MCP requests fail with `email_verification_required`

Use the signup link or **Resend verification email** on `/pending-verification`,
`/account`, or the authorize page. Caps: 3 resend requests per account per 15
minutes and 5 verification emails per address per 24 hours; password resets do
not count. Keep the original authorize tab open, verify in another tab, then
approve again. For hard bounces see
[mail recovery](../guides/cant-open-or-get-mail.md#signup-or-verification-email-never-arrives).

## Codex keeps asking for `codex mcp login kody`

Update Codex, then run `codex mcp logout kody` and `codex mcp login kody`. If it
repeats hourly or on each launch, send support the Codex version and cadence.
Access tokens last one hour; the host must refresh at `/oauth/token`. OpenAI
clients have separate grants; concurrent refreshes of one family reuse the
current result for the previous token within up to one hour. Older tokens or a
second rotation can return `invalid_grant` and require browser login.

## Authorizing from a remote or headless machine

Codex and OpenCode MCP OAuth use loopback, not device codes or `kody_at_`
tokens. Bind only to `127.0.0.1` and forward over SSH, never expose the port.

**Codex:** Run `codex mcp login kody --no-browser` remotely. Approve locally,
then paste the final redirected URL (its load can fail) into the remote
terminal. Or pin `mcp_oauth_callback_port = 5555` in `~/.codex/config.toml`, run
`ssh -L 127.0.0.1:5555:127.0.0.1:5555 user@host`, then `codex mcp login kody`.

**OpenCode:** Default callback is `http://127.0.0.1:19876/mcp/oauth/callback`.
Run `ssh -L 127.0.0.1:19876:127.0.0.1:19876 user@host` then
`opencode mcp auth kody`. If configured, forward `oauth.callbackPort` (or
`callback_port`) instead. Without a tunnel, approve locally and run
`curl 'http://127.0.0.1:19876/mcp/oauth/callback?code=...&state=...'` remotely
while auth waits.

**Kody CLI:** `kody login --device`; open `https://kody.codes/device` on your
own device and approve only the matching code you started. For
`kody login --no-browser`, first forward the callback with
`ssh -L 127.0.0.1:43742:127.0.0.1:43742 user@host`. Or have a connected agent
call `cliCredentialBootstrap`, then run `kody auth bootstrap --code <code>`
remotely. In CI set `KODY_API_TOKEN`.

## Authorize says the request is missing its original connection details

The authorize page needs the original OAuth query (`client_id`, `state`, PKCE).
Clicking Approve before that page finishes loading can replace those parameters
with an empty honeypot field, and the server then asks you to start over. Use
the browser Back button when the previous history entry still has `client_id` in
the URL, or start the connection again from your client.

## Authorize says Kody couldn't load the app's details

For `metadata_fetch` (host metadata timeout, 404, invalid response), press
**Retry**. Codex CLI can use
`codex mcp login <server> --oauth-client-registration dcr`; Codex app and
ChatGPT must retry. For `missing_registration`, remove/re-add Kody or run
`codex mcp logout <server>` then `codex mcp login <server>`.

## The host never opens the Kody authorize window

Dynamic OAuth needs the host to open `/oauth/authorize`. If Admin add-connection
succeeds but enabling the MCP tool in chat never opens that window, retry from
another browser or device. That is a host or environment issue, not a failed
Kody registration. In Open WebUI, do not set an OAuth MCP tool as a model
default or pre-enabled tool - enable it in the chat so the host can open the
authorize window. Hosts that require a pre-registered Client ID and Client
Secret can mint one at Account → Agents → Advanced → MCP OAuth clients
(`/account/mcp-oauth-clients`) and use the host’s static OAuth mode. Static mode
runs authorize and token exchange.

## Adding a remote MCP server fails with `Invalid origin uri` or redirect URI errors

Add the Kody origin and callback to the remote provider, then remove and re-add
the server.
[OAuth allowlists](./mcp-client-servers.md#oauth-allowlists-common-failure) has
exact URLs and the CIMD exception.

## The `api` tool is missing (only `search` and `execute`)

See
[API tokens](../guides/api-tokens.md#only-search-and-execute-in-your-tool-list)
for ChatGPT (use the CLI) and other clients (refresh the tool list). Until the
client shows `api`, use `npx @kodycodes/cli api <operationId>`.

## Search returns no good matches

- **Rephrase the query** using domain vocabulary from the search tool’s domain
  hints (for example “GitHub”, “Cloudflare”, “meta capabilities”).
- Try **`metaListCapabilities`** for the full live registry, including dynamic
  entries from MCP servers.
- **`entity: "capability:id"`** looks up a **known** id. It does **not** turn an
  empty ranked **`query`** into better matches - rephrase or list capabilities
  instead.

## Package checks fail with isolate memory or CPU limits

For source walks, lint, and typecheck, exclude unused fixtures, scripts,
generated code, and examples with `.kodyignore`. Never exclude imported files,
`README.md`, or `AGENTS.md`. For bundle or rebuild limits, reduce the import
graph: [offload heavy work](../guides/heavy-work-offload.md) or
[publish a locally built artifact](../guides/publish-large-packages.md) if only
publish fails. Vendoring or dynamic imports still bundle the dependency.

## Saved packages missing

Saved packages require an **authenticated MCP user**. If the client is not
signed in, user-scoped package results are empty.

## Fetch or secret errors

Use the error's approval link. Host approval applies even to
self-authored/adopted packages. For a package denial,
[review the package allowlist or adoption](./secrets-and-values.md#package-approval);
publish/save warnings do not grant access.

## MCP servers

Use `mcpServerList` or [MCP servers](./mcp-client-servers.md) to check
authorization, the sanitized settle error (phase, status, URLs, attempt ID), and
reconnect. **Specific packages only** hides and blocks tools for ad hoc and
other packages; see [server locks](../guides/locked-mcp-server.md). After a
password reset/change, reconnect the MCP host; old grants and tokens are
revoked, so refresh is insufficient.

## Job, webhook, or package app failed

Open **[`/@<slug>/-/activity`](./activity.md)** (failures-first) or ask your
agent to use **`runSummary`** / **`runList`** / **`runGet`**. Ad-hoc
**`execute`** runs, including successes, are stored there with jobs, webhooks,
and other surfaces. Switch Activity to **Recent runs** (or pass
`status: success`) to see them; Open errors hides successes.
