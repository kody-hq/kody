---
id: agent_guidance
title: Where to put agent instructions and memory
summary:
  Choose where agent guidance lives: export JSDoc, package README or AGENTS.md,
  shared memory, or MCP server instructions. Check before writing memory or
  changing the MCP overlay.
category: platform
---

# Where to put agent instructions and memory

Put guidance at the narrowest layer that reaches the agent who needs it. Prefer
code and typed defaults over instructions for repeatable behavior.

## The four layers

| Guidance                                  | Put it here                                                                                                                         | Example                                                   |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| One export's call shape or limits         | [Export JSDoc](./package-authoring.md#export-jsdoc), surfaced in search Purpose                                                     | Use preview before commit                                 |
| One package's intent or workflow          | [Package docs](https://kody.codes/docs/package-authoring#package-docs-readme.md-agents.md): README for people, AGENTS.md for agents | How to stage and smoke-test an upload                     |
| Durable personal fact with no better home | [Memory](./memory.md); `metaMemoryVerify` then review before writing                                                                | A project nickname or personal preference                 |
| Rare policy for all sessions              | MCP instruction overlay                                                                                                             | A general pointer to waiting state when blocked on access |

Keep team knowledge in team docs or instructions. Ask before copying a personal
memory into an org package. Put credentials in [Secrets](./secrets.md), not
guidance.

## Built-in MCP instructions and the user overlay

The built-in stub covers search, execute, and local CLI pointers. Read the
existing overlay with `metaGetMcpServerInstructions`; append only policy that
must reach every conversation with `metaSetMcpServerInstructions`. The overlay
appears after the stub in new sessions. Reconnect hosts that cache it.

Before calling `metaMemoryUpsert` or `metaSetMcpServerInstructions`, check the
table. Update package docs or JSDoc instead if they reach the right reader.
