---
id: packages_integrations_mcp
title: Packages, integrations, and MCP servers
summary:
  Packages are saved behavior. Integrations are account-owned logins. MCP
  servers are how agents connect. Use this when those three look
  interchangeable.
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

## One example that uses all three

Connect Slack at `/@<slug>/-/integrations`. A saved helper package uses the
Slack grant to read a channel. The agent connects to Kody over MCP, finds the
package with `search`, and calls its export without seeing the token.

## Next

[Connect an agent](./connect-your-agent.md),
[test a provider](./integration-bootstrap.md), or
[save a package](./package-lifecycle.md).
