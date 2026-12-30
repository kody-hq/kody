---
id: agent_wiki_building_apps_reliability
title: Keep a Kody app reliable and efficient
summary:
  Idempotent operations, error recovery, access control, and efficient
  background work in Kody apps.
category: platform
audience: agents
---

# Keep a Kody app reliable and efficient

## Idempotency

**Why:** People double-click, connections drop after a save, and webhooks can
arrive more than once. If doing the same operation again has the same effect as
doing it once, retries don't create duplicates.

**Example:** When creating an order, generate one request ID for that attempt
and reuse it for every retry. The server stores that ID with the order and
returns the original order if it sees the ID again. Kody workflows accept an
`idempotencyKey`, and
[subscriptions](/docs/package-subscriptions#delivery-semantics) provide an
`idempotency_key`.

**Pitfalls:**

- Generating a new key on each retry, which makes the retry look like a new
  operation.
- Reusing one key for two separate actions the person meant to take.
- Relying only on a disabled button. It helps with double-clicks, but the server
  still needs to handle repeated requests.
- Checking for an earlier request and then writing, without making the two steps
  atomic. Concurrent requests can both pass the check.
- Adding deduplication to operations that are already safe to repeat.

## Errors and access

**Why:** Losing someone's work or exposing their data does more harm than a
rough visual detail.

**Example:** If saving a form fails, keep the text in the form and say what
happened, and offer a specific way forward; see
[writing copy](/docs/agent-wiki-building-apps-copy-and-components#copy). On the
server, check that the signed-in visitor can access the record being requested.
Use the starter's sign-in helpers and Kody's
[package app docs](/docs/package-apps).

**Pitfalls:**

- Hiding a control in the interface and assuming that protects the underlying
  action.
- Forgetting that realtime broadcasts also need to respect who can see the data.
- Changing stored data in a way that breaks existing records. For schema
  changes, you can use `@kentcdodds/package-storage-migrations`.
- Automatically retrying writes after a transient error unless the write is safe
  to repeat. Follow `Retry-After` as described in
  [package apps](/docs/package-apps#when-a-request-answers-429-500-or-503).

## Cheap idle work

**Why:** Background requests and writes add up across users, even when nobody is
looking. Reading or rewriting the same data repeatedly can also slow the app
down.

**Example:** Load a long list in pages, and write to storage only when a value
actually changes. See [Runtime and efficiency](/docs/platform-efficiency).

**Pitfalls:**

- Leaving listeners, timers, or sockets running after the view that created them
  is gone.
- Adding caching or other optimizations before there's a real need. For a
  personal app, simple code is often the better choice.

Back to [Build a well-made Kody app](/docs/agent-wiki-building-apps).
