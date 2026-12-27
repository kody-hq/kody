---
id: packages_integrations_mcp
title: Packages, integrations, and MCP servers
summary:
  Choose a package, integration or MCP server for your task. Find hosted server
  setup links and check the permissions before signing in.
category: platform
---

# Packages, integrations, and MCP servers

Save behavior in a package, sign into a provider through an integration, and
connect your agent over MCP.

## The short version

A package is logic you save and run again. An integration is a third-party
login. MCP connects agents to Kody and lets Kody call remote tools.

## Use this one when

| You want to…                                                                       | Use                |
| ---------------------------------------------------------------------------------- | ------------------ |
| Keep working code, a schedule, a webhook, or a helper export                       | A **package**      |
| Sign in to Slack / GitHub / Google so that code can act as you                     | An **integration** |
| Point Claude, Cursor, or ChatGPT at Kody - or add another MCP server Kody can call | An **MCP server**  |

Jobs and schedules live on the package (`kody.jobs`). Do not hang a cron off an
integration or an MCP connection.

## Connect a hosted MCP server

For a team, choose the team workspace first. Open **Integrations** in that
workspace and select a service under **Tools hosted by providers**. For your
personal workspace, open [Integrations](/account/integrations) or use a provider
link below. Switching workspaces during setup clears the provider details.

Under **Credentials**, select **Add a credential** and search by service or
task. Direct sign-in options appear first. A package that asks for hosted tools
can open the reviewed setup page using the provider's name.

Check the workspace in the heading and the server address, then choose **Add
server**. These providers support sign-in without a bearer token or a developer
account.

By default, tools are available to packages and agents in this workspace. To
limit access, choose specific packages under **Usage** and save before you
authorize. Select **Authorize** for the server, sign in on the provider’s page
and review the requested permissions. Cancel if the requested access is broader
than you want.

To find a server from code, read `integrationPlatformAppList({})`. Use `apps`
for direct connections. Each published entry in `hostedMcp` includes a
description and a setup link for the current workspace when available. Keep the
user's permission review in the loop. After the user chooses a listing, a setup
tool can also pass its exact reference to `mcpServerAdd`.

```ts
await kody.mcpServerAdd({
	name: localName,
	hosted: { name: listing.name, revision: listing.revision },
})
```

Use a free local name and the current published revision. Omit custom headers,
tokens, permissions and URLs. If the listing changes, read it again and confirm
the new terms. Complete consent using the returned Kody authorization link.
Check a harmless authenticated operation before using a connection. Some
providers advertise their tools before requiring access.

For a saved package using hosted tools, declare `kind: "mcp"` and use the
listing's `name` as the credential's `provider`. Call `callTool()` on that
credential. A custom URL or local alias alone never selects a published listing.
Kody includes the reviewed revision in new package setup links. If the listing
changes before setup finishes, choose it again and review its permissions.
Changing a listing leaves existing connections in place.

The example callbacks below use the hosted Kody origin. If you self-host, use
your deployment’s origin with the same callback path.

One service may offer several choices at the same address. Check the task
description and expand **Requested permissions** and **Tools allowed in Kody**
when available. A choice for viewing information can have its own sign-in
alongside a connection for edits.

An allowed tool list
[limits which tools Kody can call](../../packages/worker/src/mcp-client/hub-tool-limit.node.test.ts)
on this connection. It also blocks new tools the provider adds. A single tool
may perform several actions. Check those actions and the provider’s consent
screen. Cancel if the provider requests more access than you want.

If a connection was added from the same listing and still matches its address,
requested permissions and allowed tools, choose **Open server** to manage it. A
custom server stays separate even if you give it the same provider label.
Changing that label does not change which listing you used. If the name is
already taken, Kody shows an unused name for the new connection. Check the name
and address before choosing **Add server**. Your existing connection stays
unchanged.

- [Jira and Confluence](/account/mcp-servers/new?name=atlassian&url=https%3A%2F%2Fmcp.atlassian.com%2Fv2%2Fmcp).
  Choose the site. For a lookup, clear **Write** and **Search**, expand **Read**
  and select just Jira or Confluence. If the domain is blocked, an administrator
  can add `https://kody.codes/account/mcp-servers/oauth/callback` under
  **Connectors → Atlassian MCP server** in Atlassian Administration.
- [Tally](/account/mcp-servers/new?name=tally&url=https%3A%2F%2Fapi.tally.so%2Fmcp).
  Tally may show an unverified client warning. Check the workspace before
  granting access. Even a form lookup can request permission to read responses,
  publish forms and delete data. Cancel if you only want read access.
- [RescueTime](/account/mcp-servers/new?name=rescuetime&url=https%3A%2F%2Fwww.rescuetime.com%2Fmcp).
  Check the permissions for your account. A daily total needs less information
  than an activity timeline. Tools can also expose team reports or start and
  stop timers. Restrict usage to packages you trust.
- [Trello](/account/mcp-servers/new?name=trello&url=https%3A%2F%2Fmcp.trello.com%2Fv1).
  Choose the workspace. For a board lookup, leave **Read** on and turn **Write**
  off.
- [Miro](/account/mcp-servers/new?name=miro&url=https%3A%2F%2Fmcp.miro.com%2F).
  Check the team. The requested access includes editing boards and reading your
  profile.
- [ClickUp](/account/mcp-servers/new?name=clickup&url=https%3A%2F%2Fmcp.clickup.com%2Fmcp).
  Choose the workspace carefully. The server includes tools that can change
  tasks and other workspace data.
- [monday.com](/account/mcp-servers/new?name=mondaycom&url=https%3A%2F%2Fmcp.monday.com%2Fmcp).
  Check the account and the redirect to
  `https://kody.codes/account/mcp-servers/oauth/callback`. An administrator may
  need to approve this connector. It can read and change the boards, documents
  and workflows you can access. Cancel if you only want read access.
- [DigitalOcean](/account/mcp-servers/new?name=digitalocean&url=https%3A%2F%2Fmcp.digitalocean.com%2Fmcp).
  Choose the team and check the selected permissions. **Full access** can create
  billable resources. To list App Platform apps, choose **Custom permissions**,
  expand **app**, select only **read** and save. Check that `app: read` is the
  only permission before you authorize.
- [Wix](/account/mcp-servers/new?name=wix&url=https%3A%2F%2Fmcp.wix.com%2Fmcp).
  Wix may identify Kody as an unverified client. Check the account and your Kody
  domain. Even a site lookup requests permission to edit and publish sites.
  Cancel if you only want to grant read access.
- [Datadog US1](/account/mcp-servers/new?name=datadog&url=https%3A%2F%2Fmcp.datadoghq.com%2Fv1%2Fmcp).
  For another region, use the
  [server for your Datadog site](https://docs.datadoghq.com/mcp_server/setup/).
  An administrator can add
  `https://kody.codes/account/mcp-servers/oauth/callback` under **Organization
  Settings → MCP Server → MCP OAuth Redirect URLs**. Datadog matches URL
  prefixes, so include the full path. Choose **Limited access** for read-only
  lookups and confirm the summary shows zero writes.

## Manage a hosted connection

Open **Credentials** in the same workspace, select the server and choose
**Manage server**. If you closed the sign-in page or the provider left you on an
error page, choose **Reconnect** for a fresh link. Review the permissions again
before approving.

To discard an unfinished setup, choose **Remove**, then **Confirm remove**. This
removes the server for everyone in the workspace. Check which packages use it
first. If you granted access, check the provider’s connected apps and revoke any
access you no longer want.

You can [restrict a server to a saved package](./locked-mcp-server.md). If a
package needs direct API access through `credential(key).fetch`, use
[an OAuth connection](./oauth.md) or the credential the package requests.

### If a tool needs sign-in after setup

Some services show a list of tools before sign-in. Test a small read that needs
the selected account. If Kody shows **Sign-in blocked**, it could not verify the
provider’s OAuth sign-in settings. Public tools may still work. Refreshing the
tool list cannot confirm access to a private account. Check the provider’s setup
instructions or choose an available direct connection for that task. Keep
credentials out of chat.

## One example that uses all three

Connect Slack at `/@<slug>/-/integrations`. A saved helper package uses the
Slack grant to read a channel. The agent connects to Kody over MCP, finds the
package with `search`, and calls its export without seeing the token.

## Next

[Connect an agent](./connect-your-agent.md),
[test a provider](./integration-bootstrap.md), or
[save a package](./package-lifecycle.md).
