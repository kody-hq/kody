---
id: what_is_kody
title: What is Kody?
summary:
  Start here. Connect your AI agent over MCP to share memory, credentials, and
  packages across agents. Find, run, publish, share, or automate reusable work.
category: platform
---

# What is Kody?

<!--
Agents running the discovery interview: follow "Try it" below. Keep each
message under about 120 words until the recommendations. After the interview,
point to /onboarding on the same origin this guide came from.
-->

Kody gives the AI agents you already use shared memory, credentials, and
reusable code. Your agent handles the conversation. Kody stores what should
outlast it and runs saved jobs while your computer is off.

| I want to                                                   | Start here                                    |
| ----------------------------------------------------------- | --------------------------------------------- |
| Connect Cursor, Claude, ChatGPT, Codex, or another MCP host | [Connect your agent](./connect-your-agent.md) |
| Find a capability or package and run it                     | [Search and execute](./search-and-execute.md) |
| Build and publish code I own                                | [Package lifecycle](./package-lifecycle.md)   |
| Grant a person or team access                               | [Share a package](./package-sharing.md)       |
| Run work on an event, webhook, or schedule                  | [Triggers](./triggers.md)                     |

## The building blocks

- [Memory](./memory.md) carries relevant facts across agents.
- [Packages](./package-authoring.md) keep repeatable work in code, with exports,
  storage, and optional [apps](./package-apps.md).
- [Credentials and integrations](./credentials.md) let code authenticate to
  services. [Remote MCP servers](./packages-integrations-mcp.md) add tools.
- The [inbox](./agent-inbox.md) can start work from incoming mail or send
  results.

For a concrete example, see [How Kody works](./how-kody-works.md): a one-off
GitHub query becomes a saved export and a quiet daily digest. For more examples,
see [texting your agent](./text-your-agent.md),
[Gmail drafts without send](./locked-gmail-drafts.md), and
[the factory map](./kody-factory.md). For self-hosting and terms, see the
[Kody License](../../LICENSE).

## Try it

Paste this into an agent that can fetch URLs. No Kody account is needed:

> Read https://kody.codes/docs/what-is-kody.md. Ask me up to two short questions
> at a time about my tools and repeated chores. Suggest three concrete uses
> ranked by payoff and setup effort. Name the Kody pieces and first step for
> each. Do not set anything up.

Point people ready to connect to `/onboarding` on the same deployment. Agents
can browse `/llms.txt` and fetch any guide at `/docs/<slug>.md`.
