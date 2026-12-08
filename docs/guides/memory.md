---
id: memory
title: Shared memory
summary:
  What a Kody memory is (personal-only), why it follows the person instead of
  one host's chat or a team org, how memories surface automatically on search
  and execute, the verify-first rule for writes, and what does not belong in
  memory (package state, config, credentials, shared org knowledge). Load this
  when someone asks what their agents remember about them or how memory travels
  between agents.
category: platform
---

# Shared memory

Save a personal fact once so every agent connected as you can use it, even from
a team connection. Host-specific notes stay in that host.

> [!WATCH] https://www.youtube.com/watch?v=N5lbkRP_L_I Watch: Kody memory

## What a memory is for

Save durable personal facts another agent needs: a profile fact, identifier,
relationship, or project context. Categories are freeform. Put repeatable
behavior and defaults in code instead.

## What a memory is not for

Kody has a home for each kind of state, and memory is only one of them:

| State                                 | Home                                     |
| ------------------------------------- | ---------------------------------------- |
| A durable **personal** fact           | **Memory** (your personal org)           |
| Shared org / team knowledge           | Documented packages and org instructions |
| Repeatable behavior and task defaults | Package code and documentation           |
| A credential                          | [Secrets](./secrets.md)                  |
| A cursor, checkpoint, or runtime knob | `packageStorage()` inside the package    |
| Versioned configuration               | The package repository                   |
| An OAuth login                        | An integration                           |

If the fact is about a package's job or about the org rather than about you, it
does not belong in memory. Agents must **ask before copying** a personal memory
into an org package. Choosing among MCP server instructions, package docs,
export JSDoc, and memory is covered in
[Where agent guidance lives](./agent-guidance.md).

## How memories surface

`search` retrieves up to two relevant personal memories; `execute` does so when
given `memoryContext`.
[MCP reference](../use/memory.md#automatic-memory-surfacing) explains ranking,
deduplication, and follow-up reads.

## Writing memory: verify first

Call `metaMemoryVerify` before creating, updating, or deleting. Review related
records, decide whether to upsert or delete, then tell the user what changed.
[Ask before memory mutations](./platform-friction.md#memory-changes-require-approval).

## Capabilities

Use `metaMemoryVerify`, `metaMemoryUpsert`, `metaMemoryDelete`, `metaMemoryGet`,
and `metaMemorySearch` through `execute`. See
[operation details](../use/memory.md#memory-capabilities).

## Your copy

Download JSON at `/@<slug>/-/memories` in your personal org. It contains only
memories; select **Include deleted** to include deleted records.

## Where to go next

- [Where agent guidance lives](./agent-guidance.md) - choose among MCP
  instructions, package docs, JSDoc, and memory before writing guidance.
- [Connect your agent](./connect-your-agent.md) - Step 3 is a second agent
  reusing a memory the first one saved.
- [Email and memories](./first-win.md) - an optional playbook that turns a
  welcome-email reply into memories.
- [Memory and conversation context](../use/memory.md) - the MCP-level reference:
  `conversationId`, `memoryContext`, and retrieval behavior.
