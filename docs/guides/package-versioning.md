---
id: package_versioning
title: Kody package versioning
summary:
  Understand which commit Kody runs, when dependencies update, and what version
  labels mean in the Community catalog.
category: platform
---

# Kody package versioning

## What runs

Publishing deploys a Git commit. Kody records the current published commit in
`entity_sources.published_commit`. Pushing to Git alone does not change what
runs, and Kody has no version selector for choosing which release to run.

While a publish builds, Kody can keep running the previous commit. An
internet-visible app can also keep serving its approved commit while a newer
publish awaits approval. Neither case lets callers pick a version.

## Add a version label

`package.json#version` is optional. It is a label, not a release selector, and
it does not have to follow semantic versioning. Kody ignores a non-string value
instead of rejecting the manifest. For catalog display, Kody trims the string
and keeps it only if it is nonempty, at most 64 characters long, and contains no
whitespace after trimming.

Publishing does not set or increment the label, and `kody package publish` has
no version flag. If you want a version label, edit `package.json#version`
yourself, then commit and publish the change.

## When dependencies update

Declare static Kody imports in `package.json#kody.dependencies` as a map of
`"@scope/package": "*"`. The only allowed value is `*`: no ranges, tags, or
commit SHAs.

- **Static imports in a saved package:** `*` means the dependency's latest
  published commit when your package publishes. Kody captures that commit in
  your published bundle. Publishing the dependency does not change your bundle.
  Republish your package to pick up the change.
- **Ad hoc `execute` and computed imports:** A direct import in an ad hoc
  `execute` call resolves the dependency's current published commit rather than
  a snapshot from an earlier call. A computed `import(specifier)` also resolves
  the current published commit when called. Use a static import when you know
  the name in advance; a literal dynamic Kody import is not supported.

## Community listings and forks

A Community listing identifies its source snapshot by `pinned_commit`. When Kody
publishes the listing, it copies the label from that commit's
`package.json#version` into `package_version`. This is the author's label for
catalog display only. It does not identify the snapshot or control what runs.

A fork is your own copy. When the upstream package publishes again, your fork
stays based on the commit it copied until you absorb the upstream changes. You
can develop and publish your own changes without absorbing upstream.

## Why there is no version selector

Think of Kody packages as deployed services, not npm libraries. Packages can own
databases and emit or subscribe to events. Running two versions of the same
package side by side would mean supporting two database schemas and coordinating
the events each version sends and receives.

Even at large scale, the approach is the same as for other services: publish
compatible changes, migrate data as needed, and give dependents time to adapt
and republish.

## Related

- [Package lifecycle](./package-lifecycle.md)
- [ADR 0001: No user-facing package versioning or import pins](../contributing/decisions/0001-no-package-versioning.md)
- [ADR 0031: Wildcard dependency map](../contributing/decisions/0031-kody-dependencies-wildcard-map.md)
