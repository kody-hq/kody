---
id: text_your_agent
title: Text your agent
summary:
  How to let a spouse or friend talk to *your agent* over a familiar chat
  surface (iMessage worked example). Surface vs brain vs home: the agent holds
  the conversation; Kody is the home it reaches into for memory, secrets,
  packages, and jobs. Covers OpenClaw/Bezalel/Grok Bot patterns and a simpler
  SMS path with Twilio.
category: platform
---

# Text your agent

Use an agent that already supports iMessage, SMS, or Discord, then connect it to
Kody over MCP. The host holds the conversation; Kody supplies shared memory,
credentials, packages, and jobs.

## The three layers

Name them once and keep them:

| Layer            | What it is                                    | Examples                                                          |
| ---------------- | --------------------------------------------- | ----------------------------------------------------------------- |
| **Surface**      | Where humans already talk                     | iMessage, SMS, Discord, Slack, email                              |
| **Brain**        | The agent host that holds the conversation    | OpenClaw, OpenMuse, Pi, Grok Bot / Cursor, Claude, ChatGPT, Codex |
| **Tools / home** | Shared durable state the agent calls over MCP | Kody (memory, secrets, packages, jobs, webhooks)                  |

The surface never has to know about Kody. Kody never has to become a chat app.
The brain sits in the middle: it receives the human message, reasons, calls Kody
when it needs tools or memory, and replies on the same surface. Some personal
agents bring their own surface too (a phone or web chat), and the split stays
the same.

## Worked example: iMessage

Goal: your partner texts a number or Apple ID they already know, and _your_
agent answers with your preferences, calendars, and packages in mind.

### 1. Pick a brain that already speaks a messaging surface

Apple has no personal iMessage API. Use
[OpenClaw's iMessage plugin](https://docs.openclaw.ai/channels/imessage) with
`imsg rpc` on a signed-in Mac (Full Disk Access for reading and Messages
Automation for sending); an SSH wrapper can reach that Mac remotely. Or use a
managed line via [Bezalel](https://bezalel.sh/docs.md). For Discord search
Community for `grok-bot`. Kody can receive normalized events; the bridge owns
conversation and replies.

### 2. Connect that agent to Kody over MCP

Use [Connect your agent](./connect-your-agent.md). After connect, the same agent
that answers iMessage can `search` and `execute` against your account: memories
travel, secrets stay unread, packages and jobs keep running while the phone
conversation continues.

### 3. Decide who is allowed to talk to it

A spouse texting "what's for dinner" is a different trust boundary than a public
Discord help channel. Scope the surface (contacts, allowlists, a dedicated line)
in the agent host. Use Kody [secrets](./secrets.md) and package locks when the
agent should act with your credentials without ever reading them.

## Realistic iMessage bridges

If your chosen brain does not already own iMessage, you still need a bridge:

| Approach                                                            | Fit                                  | Notes                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **Photon Spectrum** (managed iMessage lines in the cloud)           | Hosted-line model, no personal Mac   | What Bezalel-style setups and adapters use; see [Photon iMessage](https://photon.codes/platform/imessage) |
| **BlueBubbles** (self-hosted on a Mac you control)                  | Historical / self-hosted alternative | REST/webhooks into your own agent or a Kody package if you already run a BlueBubbles Mac.                 |
| **AirMessage / DIY Mac helper** (Shortcuts, AppleScript, `chat.db`) | Fragile                              | Works until an OS update; treat as temporary                                                              |
| **Pure cloud "just works"**                                         | Not available                        | Something always bridges or hosts a line                                                                  |

A later optional Kody package could wrap Photon webhooks the way Discord and
AgentMail packages do. Prefer agent-native channels first unless you
specifically want events landing in Kody packages with no model in the loop
([Jobs, workflows, and webhooks](./triggers.md)).

## Simpler path: SMS without blue bubbles

When blue-bubble iMessage is not required, use a normal phone number.

[`@kody/twilio`](https://kody.codes/@kody/twilio) is the existing SMS lane:
inbound SMS can wake a workflow or package; your agent (or a no-model job)
replies. Same three layers - surface is SMS, brain is still your agent (or a
deterministic package), tools are still Kody.

## Parallel: Discord in the official Kody server

Community chat often wants the same shape:

1. Human posts in Discord (surface).
2. `@Kody` or a grok-bot wake reaches an agent (brain).
3. That agent calls Kody packages and memory (tools), then replies in-thread.

Use the `grok-bot` Community example for the same split on Discord.

## What to build vs what not to wait for

First connect an existing chat agent to Kody and restrict its senders. Add a
bridge only when you need a surface the agent does not already support.
Normalize message ingress into events for unattended package work; keep replies
on the original surface. Kody is not its own text inbox or chat model.

## Where to go next

- [What is Kody?](./what-is-kody.md) - how your agent and Kody split the work
- [Packages, integrations, and MCP servers](./packages-integrations-mcp.md) -
  keep those three from collapsing into each other
- [Connect your agent](./connect-your-agent.md) - wire the brain to the home
- [Jobs, workflows, and webhooks](./triggers.md) - when the surface should knock
  on a package instead of waking a model
