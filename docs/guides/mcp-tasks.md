---
id: mcp_tasks
title: MCP Tasks
summary:
  Let a compatible MCP client run a long execute call as a task and poll for the
  result. An experiment you turn on at Experiments or with experimentSet.
category: platform
audience: agents
---

# MCP Tasks

**Experimental.** With MCP Tasks, an eligible cloud `execute` call returns a
task that the client polls for the result. It is a compatibility pilot for the
SEP-2663 MCP extension and may change or go away.

## How to turn it on

Turn on **MCP Tasks** at `/account/experiments`, or ask your agent to call
`experimentSet({ experiment: "mcp-tasks", enabled: true })`. Turning it off
sticks until you turn it on again. Kody can disable the pilot for everyone.

## What a client needs

- A connection to your Kody MCP server with OAuth, on the `2026-07-28` protocol.
- The `io.modelcontextprotocol/tasks` extension declared on each request.

Other calls and clients get ordinary `execute` results. So do calls routed to an
execution context.

If your connection reaches several workspaces and only one of them has MCP Tasks
turned on for its members, `server/discover` may not list the extension. Turning
the experiment on for yourself covers every workspace.

## Follow the result

Call `tasks/get` with the task ID until the status is `completed`, `failed` or
`cancelled`. Tasks expire after one hour. A
[different OAuth grant gets the same response as an unknown task ID](../../packages/worker/src/mcp/tasks/tasks-wire.node.test.ts).
`tasks/cancel` attempts to stop the run; work already running in the sandbox may
continue.
