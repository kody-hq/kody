---
id: quick_example
title: First build: run once, then save a package
summary:
  Test one useful call against your account, save the working code as a package
  you own, and find it again from another agent.
category: platform
audience: agents
---

# First build: run once, then save a package

Take one useful call from your connected agent and save the working module as
code you own. For choosing that task, follow [First run](./onboarding.md).

## Run one call

Confirm `search` works in the host authorized at `/onboarding/step-1`. If OAuth
is still open, wait for the person to confirm **Connected** at `/onboarding`,
then retry once. If no task is chosen, ask what they want to try; do not add a
server for them.

Use the [discovery loop](./search-and-execute.md): find the operation, read its
schema, and run one call. Prefer tools already available in the account. Show
the result before saving anything.

## Save and find the package

Use `packageSave` for the first version, or adapt the owned helper Connect
already copied into their account. See
[Package lifecycle](./package-lifecycle.md) for choosing the lane. Use their
owned import, not a `kody:@kody/*` import. Name the package after the task and
confirm `search` finds it under their account. If save fails, keep the working
call and fix the package files before retrying.

They can edit the package, [attach an app or trigger](./triggers.md), or leave
it callable on demand. Send them to `/onboarding/step-3` to reuse it from
another agent.
