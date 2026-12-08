---
id: kody_factory
title: The Kody factory map
summary:
  Map Kody's discovery, credentials, integrations, packages, storage, schedules,
  hosted surfaces, memories, and the limits of hosted execution.
category: platform
image: /images/kody-factory-map.webp
imageAlt: Kody presenting a map of the software factory
ogImage: /images/kody-factory-map-og.jpg
---

# The Kody factory map

Kody gives agents shared tools, credentials, and durable state.
[Connect over MCP](./connect-your-agent.md), then
[search for the tool or package](./search-and-execute.md) before writing code.

## What is on the factory floor

| Need                              | Use                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| Reach a service                   | [Credentials](./credentials.md) or [remote MCP servers](../use/mcp-client-servers.md) |
| Save reusable code and data       | [Packages](./package-lifecycle.md) and `packageStorage()`                             |
| Run later or respond to an event  | [Schedules, workflows, and webhooks](./triggers.md)                                   |
| Serve a browser or HTTP interface | [Package apps](./package-apps.md)                                                     |
| Carry facts between agents        | [Memory](./memory.md)                                                                 |

## The boundary around the factory

Hosted Kody cannot see your Mac's disk, your local Obsidian vault, local-only
CLI processes, `localhost`, or devices reachable only on your home network.
Installing a desktop MCP server does not make it reachable from Kody's
Cloudflare Workers. A local agent can still use those things directly in the
conversation; the boundary matters when a package or job needs them while that
agent is not running.

To bring a local capability into the factory, run an MCP server beside the local
resource and expose that server through a protected public HTTPS route. The
[home MCP guide](./local-mcp-tunnels.md) describes the Cloudflare Tunnel and
Access pattern and points at
[home-mcp-starter](https://github.com/kody-bot/home-mcp-starter). Then connect
its URL as a [remote MCP server](../use/mcp-client-servers.md). Search ranks the
server; `search({ entity: "mcp-server:<name>" })` lists its tools.

Work that does not fit a Worker isolate - a large npm graph, native code, or
multi-minute CPU - follows the same split: the saved package orchestrates, and
the owner operates the process. See
[Offload work that does not fit a Worker isolate](./heavy-work-offload.md).

## A practical route through the map

[Discover and smoke-test](./search-and-execute.md),
[connect credentials](./integration-bootstrap.md), then
[reuse or publish a package](./package-lifecycle.md) for recurring work. Put
runtime data in package storage, source in the repo, and durable user
preferences in memory.

## Concurrency and multi-key updates

Each `get`, `set`, and `delete` call is an independent request. The key-value
API has no multi-key atomicity, no compare-and-swap, and no transaction, and
nothing is held between a `get` and the `set` that follows it. Package code can
run concurrently (two installs, two app visitors, a job next to an export), so a
read-modify-write of one shared value can lose updates: both writers read the
same old value, and whichever `set` lands last wins.

The fix needs no extra API. Store one key (or one SQL row) per record and derive
the index from storage instead of keeping it in a shared value.

### Anti-pattern: rewriting a shared registry array

Two callers can read the same array, append different records, and overwrite one
another. Replace the shared read-modify-write with one record per key or one SQL
statement per write.

### Pattern 1: one key per record, list by prefix

Use `packageStorage().set('install:' + record.id, record)` and `delete(key)` for
each install. List `{ prefix: 'install:', pageSize: 1000, startAfter }`. While
`truncated`, pass `nextStartAfter` as the next `startAfter`. Different keys do
not overwrite one another; writes to the same key are last-write-wins. Each
listed entry counts as one row read.

### Pattern 2: a SQL table with an idempotent upsert

Create `installs(id TEXT PRIMARY KEY, name TEXT NOT NULL)` once. Each write is
one statement with bound values:

```sql
INSERT INTO installs (id, name) VALUES (?, ?)
ON CONFLICT (id) DO UPDATE SET name = excluded.name
```

For reads, use `ORDER BY id LIMIT 1000` and page with `WHERE id > ?`, bound to
the last ID. Separate `sql()` calls are independent requests.
[Storage reference](../use/execute.md#storage) covers return shape, limits, and
metering.
