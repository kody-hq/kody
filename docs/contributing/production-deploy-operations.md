# Production deploy operations

Operational reference for the production deploy pipeline. For incident triage
and rollback steps, see [Production rollback](./rollback.md).

- [Candidate gate and release rehearsal](#candidate-gate-and-release-rehearsal)
- [Production freeze and release ledger](#production-freeze-and-release-ledger)
- [Production reconciliation and drift audit](#production-reconciliation-and-drift-audit)
- [Approved Worker operations](#approved-worker-operations)

## Candidate gate and release rehearsal

The production candidate gate deploys the verified release archive to
`kody-release-candidate` and its `-platform` and `-runtime` siblings in a fixed
preview stack in the CI Cloudflare account. It uses the existing preview
generators to provision separate data and service bindings and to bind the
candidate API edge to the candidate origin's `KodyApi` entrypoint. Each run
seeds the synthetic org and packages, then mints an MCP OAuth credential and a
short-lived API credential scoped to executing the saved packages.

### Add a platform Durable Object to an existing candidate

A regular Deploy stops at the candidate gate if its platform has a pending
Durable Object migration. After a successful Validate on current main, a
maintainer or admin can run [Deploy](../../.github/workflows/deploy.yml)
manually with `candidate_platform_tag` set to the exact new tag, for example
`chat-rooms-v1`. Review the migration and the tested release first. This input
allows one pending additive platform tag on the fixed CI candidate. A retry
after it was applied skips the migration. Unknown history, multiple pending
tags, removals, transfers and renames fail closed.

Deploy then runs the usual probes and proceeds toward production. Production
still has its own migration gate. For Chat, confirm the production APP_DB step
applied `0496-chat.sql` before using the
[approved Worker operation](#approved-worker-operations) `migrate-platform`.
Then rerun Deploy with the candidate input empty and verify the recorded tuple
and health.

### Rehearsal credentials and probes

PR previews, candidates, and rehearsals require the repository Actions secret
`CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN` for Artifacts REST. The token needs
Artifacts Read and Artifacts Write on the CI account. Do not put the preview
credential in the production environment or attach the rehearsal job to it.

[Validate](../../.github/workflows/validate.yml) queues one deploy rehearsal at
a time. The [rehearsal script](../../tools/ci/worker-release-rehearsal.ts) waits
for the gate probes before preparing the shared target. It uses two temporary PR
fleets for migration changes, incompatible migration history, package app
canaries, and changes to the scripts that provision or clean up the fleets. With
enough Durable Object capacity, both start together on the same runner. Target
promotion still waits for both gate probes. Check the job log for fleet setup,
probe, and cleanup times. GitHub shows the wait for the job separately.

Before merging, add one label at a time to a same-repository PR:
`release-rehearsal:normal:<validate-run-id>`,
`release-rehearsal:broken-package:<validate-run-id>`, or
`release-rehearsal:rollback:<validate-run-id>`. Use the run ID for a passing
Validate run for that exact PR tree. These modes test the same artifact on a
dedicated rehearsal gate stack and exercise promotion or failure against a
separate rehearsal target. Run normal first to establish a live rehearsal
baseline. The broken-package and rollback drills refuse to bootstrap that
target. The rollback drill sets a rehearsal-only freeze ref. Where workflow
dispatch is available, select the non-main branch instead of using a label. To
rehearse a human rollback, select `human-rollback` on that branch, provide the
successful normal rehearsal run ID and type `rollback-candidate` to approve
returning to that run's starting tuple. Before merge, use the label
`release-rehearsal:human-rollback:<normal-rehearsal-run-id>:yes` instead. The
final segment is the typed approval. The normal run records its Validate run ID
so the label fits GitHub's 50-character limit. The label verifies the normal
run's checked-out tree even if the PR has advanced.

Both isolated package probe lanes must execute a saved importer that imports a
second saved package and returns `kody-deploy-probe-import-ok`.

## Production freeze and release ledger

The freeze flag is the existence of `refs/heads/deploy-state/merge-freeze`.
[Deploy](../../.github/workflows/deploy.yml) runs
[`tools/ci/production-merge-freeze.ts`](../../tools/ci/production-merge-freeze.ts)
`check` before mutating production (a read error also fails closed). If
promotion fails or production health checks still fail after a retry, Deploy
attempts to set `refs/heads/deploy-state/merge-freeze` and restore the exact
versions read at the start of that run. Once origin promotion starts, recovery
stops before restoring any Worker if the previous origin lacks
`APP_BROWSER_VISITS=1`. Verify the freeze and live versions, then follow the
[account visit recovery procedure](./rollback.md#g-the-target-predates-account-visits).
Nightly Validate also sets this ref on failure. For a manual freeze, an approved
operator can push the existing main tip to that ref with
`git push origin origin/main:refs/heads/deploy-state/merge-freeze`. Restrict
writes to deployment automation and approved operators. Remove the ref with
`git push origin :refs/heads/deploy-state/merge-freeze` only after verifying
production and reviewing the failure. A green nightly does not clear it.

After the production release checks pass, the Deploy workflow appends the three
live version IDs, the checked-out commit, and the migration heads to
`refs/heads/deploy-state/production`. Each state commit contains `release.json`;
its first-parent history is the ledger.

## Production reconciliation and drift audit

[`tools/ci/reconcile-inputs.ts`](../../tools/ci/reconcile-inputs.ts)
(`productionStateKey`, `sealState`, `writeProductionState`) derives a separate,
purpose-specific encryption and fingerprint key from the existing production
`COOKIE_SECRET`. Allow the deploy workflow to write
`refs/heads/deploy-state/reconcile-*`. These refs store authenticated encrypted
state, including generated configuration and keyed fingerprints, never Worker
secret values. Rotating the cookie secret requires retiring the old reconcile
refs with an approved operator before the next deploy can seed new state.

The daily production reconciliation workflow bypasses the resource cache and
checks managed secret bindings against the last sync. It fails on drift so the
existing default-branch `@kody-ops/ci-cards` integration opens a Factory card.
Cloudflare does not expose deployed secret values, so this audit can detect
missing managed bindings, not out-of-band value changes. Use GitHub's production
secrets as the source of truth for rotations.

## Approved Worker operations

To roll back, dispatch
[**Approved production Worker operation**](../../.github/workflows/production-worker-operations.yml)
on `main` with operation and confirmation both set to `rollback`. Its
`Authorize production operation` step checks that both `GITHUB_ACTOR` and
`GITHUB_TRIGGERING_ACTOR` have repository `maintain` or `admin` permission. It
restores the newest recorded tuple other than the one already live, in platform,
runtime, origin order. If the origin would change, the operation checks the
target version for `APP_BROWSER_VISITS=1` before promoting any Worker. It does
not replay old triggers or roll back data. Check migration compatibility before
approving.

For a fresh topology, select `bootstrap`. For an approved Durable Object
migration on a steady topology, select `migrate-platform` or `migrate-runtime`.
Type the operation again to confirm. These operations can start serving before
the usual release verdict. Review bindings, secrets, and migrations before
approval, and run normal Deploy afterward to verify and record the tuple. Do not
use bootstrap to recover an ambiguous partial transfer.

The workflow uses the existing `production` environment and Cloudflare deploy
credential. Allow the Deploy workflow's token to fast-forward
`deploy-state/production` without allowing force pushes.
