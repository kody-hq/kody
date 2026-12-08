---
id: search_and_execute
title: Search and execute
summary:
  Find tools, packages, guides, and memory with search. Read an exact schema or
  guide section, then run one-off code with the local CLI or choose Open API.
category: platform
---

# Search and execute

Search first. Read the schema for the exact operation you find, then run it.
When Node ≥22.19 and the CLI are available, use
[local CLI execute](./local-execute.md) for one-off modules. Use
[Open API](./open-api.md) (HTTPS or MCP `api`) for a direct operation.

## Search first, then execute

In a connected host, call MCP `search` with these inputs in order:

```json
{ "query": "read current workspace identity", "domain": "meta" }
```

```json
{ "entity": "capability:metaGetCurrentUser" }
```

Check the discovered operation from the CLI after
[setting up authentication](./local-execute.md#setup):

```bash
npx @kodycodes/cli execute --local --code 'import { kody } from "kody:runtime"; export default async function main() { return await kody.metaGetCurrentUser({}) }'
```

Check `org.slug` and `org.kind` before writing. MCP binds one workspace; the CLI
uses its own credential and can target a different workspace.

## Search

- Browse an index with `{ "entity": "guide" }`; load a page or heading with
  `{ "entity": "guide:execution_contexts#busy-machines" }`. Use an array to load
  several exact entities in one call.
- Search with short task terms. Narrow by `domain` or search for an exact
  entity. See [Search reference](../use/search.md) for rankings, types, aliases,
  and how to recover from thin results.
- For community packages, use `communitySearch`; general search does not browse
  community listings. [Fork before building](./package-lifecycle.md) when a
  package fits.
- Use `memoryContext` for relevant durable facts. Reuse a returned
  `conversationId` on follow-up calls.

## Execute

An execute module is ESM with a default function. Import from `kody:runtime`;
put changing arguments in `params`, not embedded in new source on each call. For
saved code, use the exact `kody:@owner/package/export` specifier from search.
Confirm writes and [destructive actions](../use/mutating-actions.md) before
proceeding.

Use MCP execute only when neither the local CLI nor Open API fits. The
[execute reference](../use/execute.md) covers outputs, time limits, recovery,
and workflow handoff. See [Execution contexts](./execution-contexts.md) to pick
a machine or interpret `ranOn`.

## Where to go next

- [First build](./quick-example.md): save working code to a package you own.
- [First steps](../use/first-steps.md): workspace, credentials, and memory
  habits.
