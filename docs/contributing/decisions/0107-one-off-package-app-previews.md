# 0107: One-off app previews are separate from live packages

- **Status:** accepted
- **Date:** 2026-12-11

## Context

People need to review a website before publishing it. A build can contain
generated pages and images that belong outside Git. Ordinary package publishing
resolves a Git commit, and its offload transport checks that uploaded source
bytes match that commit.

## Decision

Keep previews in a
[separate registry](../../../packages/worker/migrations/0401-package-previews.sql),
not hidden saved packages or Git refs. For direct assets, permission to deploy
is the provenance and the sealed manifest digest identifies the deployment.
Promotion must use that same deployment without another upload or build and must
honor the ordinary publish gates. The Git-bound upload keeps its commit-matching
contract.

Enforce access at a
[shared serving boundary](../../../packages/worker/src/package-previews/serve.ts)
for both wildcard and inline routing. Anonymous friend passes are for
platform-served static previews only. Each pass identifies one preview, binds to
its exact origin, expires, and permits only GET and HEAD.
[Pass requests](../../../packages/worker/src/package-previews/serve.workers.test.ts)
do not start an app runtime or assume the publisher's identity. Usage is
attributed to the workspace that created the preview.

This release supports static assets only. Full-stack package apps cannot be
previewed, and the unpublished commit picker does not create previews.
Full-stack previews are planned separately. They must remain private, isolate
runtime state from the source app, and preserve the approval boundaries in
[ADR 0104](./0104-package-apps-act-as-a-publisher-profile.md).

## Consequences

Previews have their own caps and expiry and do not appear in normal package
search or listings. A source app's deletion or transfer revokes its previews. A
scheduled cleanup reclaims expired data. Revisit the static-only sharing
decision if a future sharing model can safely preserve the capability approval
guarantees in [ADR 0069](./0069-internet-visible-capability-pinning.md).
