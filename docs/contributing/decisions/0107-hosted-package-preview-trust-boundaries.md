# 0107: Hosted package preview trust boundaries

- **Status:** accepted
- **Date:** 2026-12-12

## Context

A package author needs to review a full app, share a specific version, and
publish what was reviewed. A preview is not a deployment of the live app.

## Decision

Serve sealed revisions on a separate preview origin. Keep preview storage,
realtime, mocks, and grants separate from production. Signed-in access requires
a server-side membership check. Mock previews are the default. Connected
previews require exact-revision owner approval under
[ADR 0104](./0104-package-apps-act-as-a-publisher-profile.md).

An anonymous share grants expiring, revocable access to one sealed revision on a
dedicated host. Check the share and preview server-side on every request. Never
use member cookies or pass a visitor identity, owner capabilities, or live
egress authority to a share viewer, including for connected previews. Shares
expose HTTP only, not realtime or agent operations. Preview responses are
private, non-cacheable, and marked noindex.

Promotion compares the current `main` to the head recorded at preview creation.
Run the normal publish checks and approvals before advancing it. Fast-forward to
the verified source commit or commit the sealed source snapshot. Then use the
normal publish path for that exact `main` commit. Never copy preview data,
mocks, or grants into production. If finalization fails after advancing `main`,
keep the saved operation in **Finishing publish**. Calling promote again retries
the same candidate, without a background scheduler. Report success only when Git
`main`, the published commit, and the serving commit all match the promotion
commit.

In v1, promotion refuses before changing `main` if an internet-visible app would
need a new public-app serving approval. Use the normal publish workflow to
review a wider capability set. Promotion does not provide a pre-advance review
flow for this approval. Promotion also refuses if normal publish would pause for
credential approval: that approval resumes from the default branch and cannot
resume a candidate still staged off `main`.

## Consequences

Deleting or expiring a preview revokes all its shares. Updating creates a new
revision that requires new share links. A failed finalization can temporarily
leave the previous version live while the exact new revision is being finished.
