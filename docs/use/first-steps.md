# First steps

Use the [discovery loop](../guides/search-and-execute.md) to find, inspect, and
run one operation. Ask for a result, such as "Find a package for GitHub PR
readiness," rather than naming a tool up front.

## Habits that help

- **Check your workspace before writing.** Run `metaGetCurrentUser` in MCP and
  `kody whoami` in the CLI. Reconnect to the right workspace if they differ; a
  saved credential cannot be moved between orgs.
- **Verify memory first.** Read related facts with `metaMemoryVerify` before
  deciding whether to upsert or delete. See [Memory](./memory.md).
- **Prove a service connection before building.** Follow
  `guide:integration_bootstrap` for credential setup and a cheap authenticated
  call. [Provider guides](https://kody.codes/docs/connect) cover
  service-specific steps.
- **Ask for confirmation before destructive changes.** See
  [Mutating actions](./mutating-actions.md).
- **Persist repeatable behavior.** Prefer a close community fork, then
  [save code and choose a trigger](../guides/package-lifecycle.md). Use a
  [workflow](./workflows.md) for deferred one-shot work.

## Where to go next

[Search](./search.md) covers result and entity fields. [Execute](./execute.md)
covers parameters, timing, and recovery.
