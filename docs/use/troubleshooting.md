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

Codex, OpenCode, and the Kody CLI finish OAuth on a loopback callback on the
machine they run on. On a remote VM or NAS, the browser on your computer cannot
reach that callback, so login stalls or the final page fails to load. Codex and
OpenCode have no device-code login for MCP, and Kody API tokens (`kody_at_`) are
not accepted on `/mcp`, so a static bearer header is not an option.

**Codex**

1. On the remote machine, run `codex mcp login kody --no-browser`.
2. Open the printed link in the browser on your own computer and approve.
3. Copy the final redirected URL from the address bar (it fails to load; that is
   expected) and paste it into the remote terminal.

Or pin the callback port in `~/.codex/config.toml` and forward it:

```toml
mcp_oauth_callback_port = 5555
```

```bash
ssh -L 127.0.0.1:5555:127.0.0.1:5555 user@host
codex mcp login kody
```

See the Codex
[`mcp login` source](https://github.com/openai/codex/blob/main/codex-rs/cli/src/mcp_cmd.rs)
and [config reference](https://developers.openai.com/codex/config-reference).

**OpenCode**

OpenCode has no device-code flow for MCP. Its config schema documents the
callback as `http://127.0.0.1:19876/mcp/oauth/callback` (port `19876`). If you
set `oauth.callbackPort` (or `callback_port`) for `kody`, forward that port
instead. Pinning a port also keeps newer builds from picking a random one.

```bash
ssh -L 127.0.0.1:19876:127.0.0.1:19876 user@host
opencode mcp auth kody
```

Without a tunnel, approve in your own browser, copy the final callback URL from
the address bar, and request it on the remote machine while
`opencode mcp auth kody` is still waiting:

```bash
curl 'http://127.0.0.1:19876/mcp/oauth/callback?code=...&state=...'
```

See OpenCode's [MCP servers docs](https://opencode.ai/docs/mcp-servers/) and
[config schema](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/v1/config/mcp.ts).

**Kody CLI**

Use the device flow. `kody login --device` prints `https://kody.codes/device`
and a short code; open it on your phone or laptop, check that the code matches,
and approve. Only approve a code you started yourself.

```bash
kody login --device
```

`kody login --no-browser` prints the link but still waits on the loopback
callback at `http://127.0.0.1:43742/callback`. To use it, forward that port
first:

```bash
ssh -L 127.0.0.1:43742:127.0.0.1:43742 user@host
kody login --no-browser
```

Or skip the browser login. From an agent already connected to Kody, ask it to
run `cliCredentialBootstrap`, then on the remote machine run
`kody auth bootstrap --code <code>`. For scripts and CI, set `KODY_API_TOKEN`.
See the
[CLI README](https://github.com/kody-hq/kody/blob/main/packages/cli/README.md).

Keep every callback bound to `127.0.0.1`. Forward ports over SSH only, and never
expose a callback port on a public interface.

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

- **Host not approved:** complete the approval flow in the app for that secret
  and host. Self-authored and adopted packages still need this host grant.
- **Package not approved for secret:** self-authored and adopted packages can
  read and use user secrets; unadopted community forks need an
  `allowed_packages` grant (or adoption after review). When a credential's
  `allowed_packages` list is non-empty and leaves a package out, that package is
  denied, even if you authored or adopted it, and publish and save warn about
  it. The error names the credential and the package. Approve the package on the
  secret's page (the approval link in the error) or move the use into a package
  already on the list. See
  [Secrets and host approval](./secrets-and-values.md#package-approval).

## MCP servers

If tools from a connected MCP server appear missing, open
[`/@<slug>/-/mcp-servers`](./mcp-client-servers.md) (or ask `mcpServerList`) and
confirm the server is connected and authorized. If authorization finished at the
identity provider but Status stays on tool discovery - or add, reconnect, or
refresh times out before tools appear - the Status field shows the last
sanitized settle error (phase, HTTP status, URLs, and an attempt id). Reconnect
from that page. When **Usage** is **Specific packages only**, ad hoc execute and
other packages cannot see or call `kody.mcp["server-name"]` - only granted
packages can. Home automation is a normal outbound MCP server
(`kody.mcp["home"]`). See [Connect remote MCP servers](./mcp-client-servers.md)
and [Lock an MCP server to a package](../guides/locked-mcp-server.md).

After a password reset or an in-account password change, reconnect the MCP host:
Kody revokes OAuth grants and rejects access tokens issued at or before the
change, so a refresh alone is not enough. Signed-in users can also change or set
a password from [Account](https://kody.codes/account) without waiting for a
reset email.

## Job, webhook, or package app failed

Open **[`/@<slug>/-/activity`](./activity.md)** (failures-first) or ask your
agent to use **`runSummary`** / **`runList`** / **`runGet`**. Ad-hoc
**`execute`** runs, including successes, are stored there with jobs, webhooks,
and other surfaces. Switch Activity to **Recent runs** (or pass
`status: success`) to see them; Open errors hides successes.
