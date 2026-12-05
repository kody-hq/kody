---
id: openmuse
title: OpenMuse and Kody
summary:
  How and why to use OpenMuse, CopilotKit's open-source, self-hostable personal
  agent, alongside Kody. OpenMuse is the personal-agent app (phone and web chat,
  an agent computer, goals, reviewed actions); Kody is the home that agent
  shares with your other agents (memory, credentials it never reads, packages,
  jobs, webhooks, inbox). Covers what each is good at, what to put where, and
  how to connect OpenMuse's agent harness to Kody over MCP.
category: platform
---

# OpenMuse and Kody

Use [OpenMuse](https://github.com/CopilotKit/OpenMuse) for personal-agent chat,
a browser it can control, local work, and human review. Connect it to Kody over
MCP for state and tools shared across agents.

| Layer       | Use                                                                                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surface     | OpenMuse's phone or web UI, streamed chat and cards                                                                                                       |
| Brain       | Its CopilotKit chat/task agents or your own AG-UI agent                                                                                                   |
| Shared home | Kody [memory](./memory.md), [credentials](./credentials.md), [packages](./package-lifecycle.md), [triggers](./triggers.md), and [inbox](./agent-inbox.md) |

Connecting MCP does not grant Kody access to OpenMuse's browser profile or local
sandbox. Package recurring work other agents or triggers should reuse.

## Connect OpenMuse to Kody

Add `https://kody.codes/mcp` to the agent harness. OpenMuse has no built-in Kody
connector or MCP settings screen.

### Before you start

Use one Kody account with verified email per OpenMuse deployment (one owner).
Run OpenMuse
[with a real model](https://github.com/CopilotKit/OpenMuse#configure-the-agent-and-google).
Consent grants full account access; connect only a deployment you control.
Revoke at `/@<slug>/-/agents`.

### Option A: add Kody to OpenMuse's built-in agent

OpenMuse builds its chat agent and its delegated-task agent with CopilotKit's
`BuiltInAgent` (under `apps/server/src/engine/` in the OpenMuse repo).
`BuiltInAgent` accepts MCP clients, as described in CopilotKit's
[MCP servers docs](https://docs.copilotkit.ai/mcp-servers). In your fork, create
one Streamable HTTP client for Kody and pass it to both agents:

```ts
import { createMCPClient } from '@ai-sdk/mcp'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const kody = await createMCPClient({
	transport: new StreamableHTTPClientTransport(
		new URL('https://kody.codes/mcp'),
		{ authProvider: kodyOAuth },
	),
})

const agent = new BuiltInAgent({
	// ...OpenMuse's existing model, tools, and prompt
	mcpClients: [kody],
})
```

Add `@ai-sdk/mcp` and `@modelcontextprotocol/sdk` as direct server dependencies.
`kodyOAuth` implements `OAuthClientProvider`: use discovery and dynamic
registration or provide a confidential client from `/account/mcp-oauth-clients`
via `clientInformation()`. Kody uses OAuth 2.1, not an API key. Sign in and
authorize once, then store refreshable tokens server-side. Tell the agent to
search Kody for shared state.

### Option B: put Kody behind your own AG-UI agent

OpenMuse can hand conversation to an external AG-UI agent. Set
`AGENT_BACKEND=agui`, `AGENT_URL`, and optionally `AGENT_TOKEN` as shown in its
[`.env.example`](https://raw.githubusercontent.com/CopilotKit/OpenMuse/main/.env.example).
If the harness you already use speaks AG-UI and supports remote MCP servers,
connect Kody there the way that harness connects any OAuth MCP server, then
point OpenMuse at it.

Two limits from OpenMuse's own docs: the external agent replaces conversational
routing only, and a remote AG-UI backend has to bring its own equivalents of
OpenMuse's browser and computer tools.

## Check that it works

Ask OpenMuse to `search` Kody for an existing memory. An empty result is valid
for a new account. Save a small memory or package through
[Get started](/onboarding/step-2), then
[reuse it from a second agent](/docs/portability). Review or revoke the grant at
`/@<slug>/-/agents`.

## A worked example

Review a trip email reply in OpenMuse. With permission, save the preference in
Kody memory; put only recurring work into a smoke-tested package.

## Things to know

OpenMuse is alpha; check its
[verification notes](https://raw.githubusercontent.com/CopilotKit/OpenMuse/main/docs/VERIFICATION.md)
for model, Google, and Rich Threads setup. MCP wiring is yours. Treat tool
results as data. Keep email/calendar review in OpenMuse and host approval in
Kody.

## Where to go next

- [What is Kody?](/docs/what-is-kody) for the full picture of the home.
- [Connect your agent](/docs/connect-your-agent) for the three-step flow and
  what approving means.
- [Text your agent](/docs/text-your-agent) for the same surface, brain, and home
  split over iMessage, SMS, and Discord.
- [Jobs, workflows, and webhooks](/docs/triggers) for work that runs while every
  app is closed.
