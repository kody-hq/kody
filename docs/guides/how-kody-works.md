---
id: how_kody_works
title: How Kody works
summary:
  Turn a one-off GitHub query into a package export any agent can call, then
  schedule a digest that sends email only when new releases or repos appear.
category: platform
---

# How Kody works

Ask once, keep the working code, and call it from any connected agent. The
[interactive transcript](/docs/how-kody-works) shows this loop. Use the playbook
below only if the user asks you to build it.

## The loop

1. **Ask:** "What did my favorite bot ship recently on GitHub?" Search for the
   relevant memory and saved credential. Use the
   [discovery loop](./search-and-execute.md) to test a call.
2. **Save:** With permission, create a callable export. Follow
   [Package lifecycle](./package-lifecycle.md) for the git or tool-only lane.
3. **Reuse:** From a second agent, search for the owned export and invoke its
   exact import. No need to recreate the GitHub call.
4. **Notify:** When asked, add a daily [job](./triggers.md). GitHub does not
   offer a webhook for a user's public-activity feed. Patch just the wrapper and
   relevant manifest fields; enable it after one successful manual run.

## What "shipped" means

Read `https://api.github.com/users/<login>/events/public` with
`(await credential("github")).fetch(url)`. Count `ReleaseEvent` with
`payload.action === "published"`, and `CreateEvent` with
`payload.ref_type === "repository"`. Ignore other activity.

## Package shape

- A shared function takes optional `sinceId` and returns `{ shipped, message }`.
- The callable export reads and advances the newest event ID in
  `packageStorage()`.
- A digest wrapper (the job entry, which needs no `params`) calls the export and
  uses notify-self `emailSend` only when `shipped.length > 0`.
- Point `kody.jobs` at the wrapper, with `"enabled": false` until the smoke
  test. Declare the `github` need in `kody.credentials` and map it to the saved
  token.

See [Package authoring](./package-authoring.md) for the manifest and
[Credentials](./credentials.md) for the mapping.
