---
id: connect_your_agent
title: Connect your agent over MCP
summary:
  Set up the Kody MCP server in Cursor, ChatGPT, Claude, Codex, and other
  agents. Authorize OAuth, make one useful thing, then reuse it from a second
  agent.
category: platform
---

# Connect your agent over MCP

Open [Get started](/onboarding) and choose the agent you already use. Follow its
plugin or CLI steps, or select **Not listed** to copy the server URL. Kody's MCP
endpoint is `https://kody.codes/mcp` in production and `/mcp` on the current
origin for other deployments.

## Connect one agent

1. Follow the [per-host instructions](../use/connect-your-agent.md).
2. Sign in or create an account in the OAuth window. If asked to verify your
   email, keep the window open, verify by email or at `/pending-verification`,
   then continue.
3. Approve access only for a host you trust. Start a fresh chat if the host does
   not show Kody tools after approval.

Agents can discover the OAuth settings at `/auth.md` and the server card at
`/.well-known/mcp/server-card.json`.

### Which agent should go first?

Any MCP host can run an existing package. A coding agent is easier for editing
package source. If your agent has a shell, see
[Local CLI execute](./local-execute.md).

Stay in chat to use tools and packages that are already connected. Switch to a
coding agent to move or edit a website, work with local files or a Git repo, or
run terminal commands:

- From [ChatGPT.com](/with/chatgpt), switch to [Codex](/with/codex) and connect
  and authorize Kody there. The web connection does not carry over. The ChatGPT
  desktop app, Codex CLI, and Codex IDE extension share local MCP configuration,
  so you only add the Kody server once across those local clients.
- From [Claude chat](/with/claude), switch to [Claude Code](/with/claude-code)
  and connect and authorize Kody separately. The Claude chat connector does not
  carry over.

## Make something useful

Paste the prompt from `/onboarding/step-2` into that agent. It loads
`search({ entity: "guide:onboarding" })` and helps you choose and finish one
small task. Try [saving one piece of code](./quick-example.md) or
[turning an email reply into memories](./first-win.md).

## Connect a second agent

On `/onboarding/step-3`, pick an agent in a different ecosystem. Claude Code and
Claude Desktop count as one. Grok, Cursor Local, Cursor Cloud, and Grok Bot are
grouped together; Grok Bot shares Cursor Cloud's connection. Connected agents
stay selectable so you can revisit their setup steps.

Paste the portability prompt. The second agent follows `guide:portability` to
find and reuse the same memory or package. The second ecosystem earns two weeks
of Pro once per account. Existing Pro subscribers get the equivalent credit
toward their next invoice.

See [Troubleshooting](../use/troubleshooting.md) for authorization or missing
tools, or [Shared memory](./memory.md) for what travels between agents.
