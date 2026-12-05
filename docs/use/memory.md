# Memory and conversation context

What a memory is, what does not belong in one, and the verify-first write
workflow live in [Shared memory](../guides/memory.md). This page is the
MCP-level reference: `conversationId`, `memoryContext`, and retrieval behavior.

Kody supports two related memory features:

- **compact auto-surface** on `search` and on `execute` when `memoryContext` is
  present
- **long-term memory retrieval and persistence** via **`memoryContext`** and
  memory capabilities

## `conversationId`

Pass the server-returned ID unchanged on related calls; omit it for a new
conversation. It is not required for retrieval and does not suppress repeat
memory snippets.

## `memoryContext`

Pass a short task, query, key entities, and constraints. `search` falls back to
the query, including domain-scoped search; `execute` retrieves only with the
hint. Opt-in orgs may also use it to
[categorize the session](./privacy.md#what-kody-records-for-session-analytics).

## Automatic memory surfacing

When retrieval runs, Kody may return the top one or two relevant active
**personal** memories, including ones surfaced earlier, in the tool text (as
`## Relevant memories (personal)`, each line tagged `[personal]`) and in
structured content (`scope: "personal"`). Auto-surface is compact: **subject**,
**summary**, and **id** (structured). Details stay behind `metaMemoryGet`. Later
ranked hits that share a non-empty `dedupe_key` are collapsed so two copies of
the same fact cannot spend both slots; blank or missing keys surface
independently. Ask before copying a personal memory into an org package.

### Search relevance floor

`search` excludes missing or below-floor embedding matches. Local dev and tests
use hash stand-ins and skip that floor. See
`tools/evals/memory-surface-floor.json` for retuning.

## Verify-first rule for memory writes

Follow [Shared memory](../guides/memory.md#writing-memory-verify-first) before
any mutation.

## Memory capabilities

Use these through **`execute`**:

- **`metaMemoryVerify`** - required first step before mutating **personal**
  memory (always the signed-in person's personal org)
- **`metaMemoryUpsert`** - create a new personal memory when `memory_id` is
  omitted, or update when `memory_id` is provided
- **`metaMemoryDelete`** - soft-delete by default; pass `force: true` for
  permanent deletion
- **`metaMemoryGet`** - load one personal memory by id
- **`metaMemorySearch`** - browse/search personal memories directly

Memory records can also include optional **`source_uris`** - opaque canonical
document URLs such as GitHub files, R2 object URLs, or Notion pages.

## Account download and categories

Download personal memories as JSON from your personal org's
`/@<slug>/-/memories`. Categories are freeform; suggested values and the
account-download details are in [Shared memory](../guides/memory.md).
