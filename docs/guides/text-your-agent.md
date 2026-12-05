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

The **surface** carries messages (iMessage, SMS, Discord, Slack, email). The
**agent host** (e.g. OpenClaw, OpenMuse, Pi, Cursor, Claude, ChatGPT, Codex)
reasons and replies. **Kody** provides shared state and tools via MCP; the
surface does not need to know about Kody.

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

Use managed lines via [Photon Spectrum](https://photon.codes/platform/imessage),
a BlueBubbles Mac (REST/webhooks), or a DIY Mac helper (Shortcuts, AppleScript,
`chat.db`; fragile across OS updates). There is no bridge-free cloud setup.
Prefer agent-native channels; use [package webhooks](./triggers.md) for
unattended events.

## Simpler path: SMS without blue bubbles

Use [@kody/twilio](https://kody.codes/@kody/twilio) to wake an agent, workflow,
or package on ordinary SMS.

## Parallel: Discord in the official Kody server

See Community's `grok-bot` example: a Discord message wakes the agent, which
calls Kody and replies in-thread.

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
