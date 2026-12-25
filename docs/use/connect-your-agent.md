# Connect your agent

[Get started](https://kody.codes/onboarding) shows the setup steps for the host
you select. Use **Not listed** for any other Streamable HTTP MCP client. The
production URL is `https://kody.codes/mcp`; use the current origin's `/mcp` on
preview and local deployments.

## Add the MCP server

Complete OAuth in that host. Approval gives the agent full access to the
connected Kody account, not a limited permission set. Account > Agents
(`/@<slug>/-/agents`) lists connections, lets you revoke them, and reopens the
same installation instructions even for already connected hosts.

### Client notes

- **Cursor:** install the [Kody plugin](https://cursor.com/marketplace/kody) or
  run `/add-plugin kody` in chat. Authenticate from the MCP list.
- **Claude Desktop:** Settings > Connectors > custom connector. Do not edit
  `claude_desktop_config.json` for a remote server. Start a new chat after
  OAuth.
- **Claude Code:** `claude mcp add --transport http -s user kody <url>`, or use
  `"type": "http"` in `.mcp.json`. Then `/mcp` > Kody > Authenticate.
- **ChatGPT desktop / Codex IDE:** MCP servers > Add server > Streamable HTTP.
  Enter the URL, save, restart, then authenticate. They share
  `~/.codex/config.toml` with Codex CLI. In ChatGPT, `/mcp` shows connections.
- **ChatGPT web:** Plugins > Add custom MCP server > OAuth. See
  [OpenAI's setup](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
  for workspace and admin requirements; mobile cannot add it. Remove the old
  public directory plugin and add a custom connection. If `api` is absent, use
  the CLI (for example, `npx @kodycodes/cli api tokenList`).
- **Codex CLI:** `codex mcp add kody --url https://kody.codes/mcp`, then
  `codex mcp login kody` if needed. Use the deployment URL on other origins. See
  [OAuth troubleshooting](./troubleshooting.md#codex-keeps-asking-for-codex-mcp-login-kody)
  and
  [app details errors](./troubleshooting.md#authorize-says-kody-couldnt-load-the-apps-details).
- **OpenCode:** `opencode mcp add kody --url <url>`, or add `mcp.kody` with
  `"type": "remote"` in `opencode.json`. Run `opencode mcp auth kody` if
  prompted.
- **Copilot:** `copilot mcp add --transport http kody <url>` or
  `~/.copilot/mcp-config.json` (`mcpServers`). In VS Code use Add to VS Code or
  `.vscode/mcp.json` (`servers`, `"type": "http"`), then Agent mode. In the
  GitHub Copilot app, use Settings > MCP Servers > custom remote HTTP.
- **Grok.com:** [Connectors](https://grok.com/connectors) > New Connector >
  Custom. Business and Enterprise admins add the server in the cloud console
  first. See [xAI connector docs](https://docs.x.ai/grok/connectors).
- **Grok CLI:** `grok mcp add --transport http --scope user kody <url>`. First
  use opens OAuth; in the TUI use `/mcps` then `i`. Check with
  `grok mcp doctor kody`.
- **Grok Bot:** Start from the
  [Kody Bot template](https://x.ai/bot/yTSGElYcIjFW_5IXu2I-e) for the plugin,
  CLI and Git setup, skills, and first chat. In an existing bot, add Kody from
  Plugins. Complete **Authorize** when prompted.
- **Devin:** Add a remote MCP connector in Devin Desktop and complete OAuth.
  Personal OAuth is not available to API or service-user sessions. Use
  Organization access under Customize > MCPs for those sessions.
  `create_as_user_id` needs `ImpersonateOrgSessions`; attribution alone does not
  make Personal OAuth available.
- **Gemini or Jules, Wajo, Cue, Dots:** Use a custom MCP connector where the
  host offers one, then OAuth.
- **OpenClaw:**
  `openclaw mcp add kody --url <url> --transport streamable-http --auth oauth`,
  then `openclaw mcp login kody`. Check with `openclaw mcp doctor kody --probe`.
  Or use Control UI > Settings > MCP.
- **Hermes Agent:** `hermes mcp add kody --url <url> --auth oauth`. For manual
  config under `mcp_servers.kody`, use `hermes mcp login kody` then
  `/reload-mcp` in open sessions. Check with `hermes mcp test kody`. See
  [OAuth over SSH](https://hermes-agent.nousresearch.com/docs/guides/oauth-over-ssh).
- **Muse Code:** Add a remote `streamable_http` server under `mcp_servers` in
  `~/.config/muse/settings.json`, then `muse mcp login kody`. Headless Muse may
  ask for the loopback URL. Installing from chat runs in its VM and does not
  configure Muse.
- **Muse chat:** [Set up a custom connector](../guides/muse-chat.md) with a
  pre-registered confidential OAuth client. Enter the secret in Muse's Secure
  credentials store.
- **OpenMuse:** [Wire Kody into your fork](../guides/openmuse.md); no one-click
  connector ships with the self-hosted agent.
- **Instinct:** It does not have native MCP. Ask it to install
  `npm install -g @kodycodes/cli` (Node ≥22.19), run `kody login --device`, and
  send you the link and code. Check the code before approving. Use `kody search`
  and `kody execute`.
- **Open WebUI:** Use Streamable HTTP with **OAuth 2.1** (dynamic) first.
  Enabling it in chat should open authorization; try another browser if it does
  not. For **OAuth 2.1 (Static)**, create a confidential client in Workspace >
  Agents > Advanced > MCP OAuth clients. Register the exact callback
  `{open-webui}/oauth/clients/mcp:{connection-id}/callback`. Use the Kody origin
  as OAuth Server URL if discovery fails.

### Remote or headless machines

Remote MCP OAuth may need the browser to reach the host's loopback callback. See
[headless authorization](./troubleshooting.md#authorizing-from-a-remote-or-headless-machine)
for Codex `--no-browser`, OpenCode forwarding, and CLI device login. Keep
callbacks on loopback. CLI API tokens do not work on `/mcp`.

### MCP Tasks pilot

Eligible cloud `execute` calls can return a task that the client polls for the
result. It is an [experiment](../guides/mcp-tasks.md) and is off by default.

- **Opt in:** Turn on MCP Tasks at `/account/experiments` or with
  `experimentSet`. The flag must not be globally disabled, and the modern OAuth
  client must declare Tasks.
- **Follow the result:** Tasks expire after one hour. A
  [different OAuth grant gets the same response as an unknown task ID](../../packages/worker/src/mcp/tasks/tasks-wire.node.test.ts).
  Cancellation attempts to terminate the workflow; work already running in the
  sandbox may continue.

See the
[pilot details](../contributing/decisions/0005-mcp-dual-lane-stateless-migration.md#mcp-tasks-compatibility-pilot)
for routing exceptions, admission and workflow limits.

### Coding vs non-coding agents

[Choose your first host](../guides/connect-your-agent.md#which-agent-should-go-first).

## Where to go next

- [Make something useful and connect a second agent](../guides/connect-your-agent.md#make-something-useful)
- [Troubleshoot a connection](./troubleshooting.md)
