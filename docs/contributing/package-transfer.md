# Package transfer

`adminPackageTransfer` moves selected packages between orgs without changing
their package IDs. The
[transfer handler](../../packages/worker/src/mcp/capabilities/admin/admin-package-transfer.ts)
requires the acting admin to own both orgs.

- **Reviewing a plan?** Check [what moves](#what-moves-and-what-stays),
  [enablements](#enablements), [blockers](#dry-run-blockers), and
  [release and approval changes](#release-and-approval-review).
- **Preparing the target?** Inventory the
  [credentials in use](#credentials-the-packages-use) and decide
  [which to move](#moving-credentials).

## Runbook

1. [Dry-run](#dry-run-example) with the package set. Add packages until no
   `old_org_importer` or `event_edge_broken` blockers remain.
2. Add the credentials the packages use (`credential_use`) to the batch with
   `adminCredentialTransfer`, or set them and connect the rest in the target.
3. [Apply and poll](#apply) with `expectedFingerprint` from the reviewed
   dry-run. Record `backup_key`. Check the apply status for `parked_releases`
   and `post_commit_warnings`. If `post_commit_step_failed` appears without
   `parked_releases`, parking may have failed too. Inspect the affected staged
   releases before pushing or publishing.
4. Watch each moved job's next real run and send a test delivery to each
   webhook.
5. For packages that cannot be staged, check the warnings and update their
   manifests and imports to the target scope before republishing.

## Dry-run example

```ts
await kody.adminPackageTransfer({
	fromOrgId: 'org_source',
	toOrgId: 'org_target',
	packageIds: ['package-id-1', 'package-id-2'],
	mode: 'dry-run', // then 'apply'
	enablements: 'move', // default; use the same value on apply
	// On apply: the fingerprint of the dry-run you reviewed.
	expectedFingerprint: undefined,
})
```

For staging that needs more time, start `adminPackageTransferDryRunJob` with two
distinct org IDs and up to 16 package IDs. Poll the same capability with
`{ instanceId }` alone, using the returned `instance_id`. Review `result` when
the job is complete. To apply a successful plan, call `adminPackageTransfer`
with `mode: 'apply'`, the same selection and options, the instance ID as
`dryRunJobId`, and `result.plan.fingerprint` as `expectedFingerprint`.

To plan packages and credentials together, also pass `credentialIds`. Review
`result.credential_use_scan` for references from packages staying in the source
org. If it supplies a `next_cursor`, use it as `credentialUseCursor` with the
same selection to continue the scan. Apply the reviewed combined plan with
[`adminCredentialTransfer`](../../packages/worker/src/mcp/capabilities/admin/admin-credential-transfer.ts)
using the same selection and options, `dryRunJobId`, and `expectedFingerprint`.

Background transfer staging has a 60-minute lifetime. The planner starts with 40
minutes and can continue to minute 45 if a staging checkpoint finished in the
last two minutes of the initial window. Credential-use scans stop starting new
pages at minute 50 to leave time for review and apply. The continuation does not
restart planning, renew staged releases, or change apply validation. A
synchronous dry run still has 60 seconds.

The `builds` phase in `result.plan.timings` reports each package's build
progress: the current step (if any), completed and total steps, and the time,
status, and last observed error category and sanitized message for each started
step. Step durations measure time spent waiting on the checkpoint, including
retries or replay. If the job refuses before returning a plan, check
`result.timings`. A planning-budget refusal also returns `result.progress` with
packages staged out of the total and the current wave, if any. Timing and
progress are not part of the fingerprint.

For the shared transfer engine, see
[org resource transfer](./org-resource-transfer.md).

### Use existing destination dependencies

If a static dependency will stay in the source org, provide a
`dependencyRewrites` array on the package dry run (inline or checkpointed) and
on apply. For example:

```ts
dependencyRewrites: [{ from: '@source/helper', to: '@destination/helper' }]
```

The transfer rewrites static `kody:` imports and manifest dependency keys in
staged releases, preserving export paths and leaving the live source unchanged
until cutover. The replacement must already be published and serving in the
destination; it is not moved. The dry run reports the verified mappings under
`scope.dependency_rewrites` with the replacement IDs and serving commits. Those
details are fingerprinted. Apply refuses a missing replacement or a changed
plan. The destination build still has to resolve the imported exports. This does
not rewrite dynamic invocation strings or wire credentials.

## What moves and what stays

The package id stays the same. The package becomes `@<target>/<kody_id>`.

Moves with the package: code and git history, published versions and artifacts,
package storage, package jobs, webhooks, the community listing (same id,
ratings, forks), follows, and grants on the package, its app, and its jobs.

Stays in the source org, listed in the dry run with a set or connect link in the
target:

- package-scoped secrets, and credentials and mappings not moved in the same
  batch (see [Moving credentials](#moving-credentials))
- repos, integrations, BYO OAuth apps, MCP servers, and org-wide secrets
- team and member access

Webhook URLs and signing keep working: each endpoint's sealed URL and
verification secrets are resealed in place for the target owner.

### Enablements

`enablements: 'move'` is the default. Like `adminOrgResourceTransfer`, it moves
the selected packages' cron, subscription, and webhook enablements, preserving
their `on`, `paused`, or `off` state. Set `enablements: 'leave'` to keep off
cron and subscription enablements in the source org without creating any
cross-org pins. Apply refuses if any would stay on or paused, or if any webhook
enablement would stay, even if it is off. Webhook enablements must move with
their endpoints to preserve disabled ingress behavior. Turn off live cron or
subscription enablements or choose `'move'` and review a new dry run. The option
is part of the fingerprint; use the same choice on apply.

In the dry run, `scope.enablements_mode` shows the resolved option, and
`scope.enablements` lists each package, trigger kind and name, state, enabler,
whether the enabler is a target member, and a `move` or `stay` disposition. The
top-level `enablements` list still shows only the rows that will move. After
apply, follow each moved enablement's `reverify_after_apply` checklist in the
target org: check the enabler's credential access and resolution, relevant
approvals, and the trigger's schedule, webhook ingress, or event routing. The
checklist names needs with stored mappings for that enablement. Use
`scope.credential_use` for the broader source credential inventory; confirm the
actual credential picks in the target.

## Old names

The transfer writes one `package_owner_redirects` row per old slug, keyed by the
source org. Like a GitHub repo transfer:

- Old URLs keep serving: webhook ingress (in place), app hosts (in place),
  package and listing pages (redirect to the new pair).
- Old `kody:@<source>/<name>` imports keep resolving with a deprecation warning,
  but only for callers in the target org. Imports never cross orgs.
- The redirect lasts until a package with that slug is created in, renamed to,
  or moved into the source org. That drops the row and the new package wins.
  `packageSave` warns the creator with a follower count, never who follows.
- Moving the package back restores its old name and drops the redirect.

## Dry-run blockers

- `old_org_importer`: a package that stays imports a moved one. Move both.
- `old_org_source_reference` (warning): code in a package that stays names a
  moved package's `kody:` specifier, including a dynamic `import()`. The scan
  reads published code, so it cannot catch specifiers built at runtime. It is
  paged (`packageTransferSourceScanBudget`): synchronous dry runs read one
  bounded batch and return `source_reference_scan.next_cursor`. Background dry
  runs page automatically in durable steps. If a background scan cannot finish,
  the job reports a refusal with an incomplete-scan reason. Pass the remaining
  cursor as `sourceReferenceCursor` to continue. The scan is advisory and not
  part of the fingerprint.
- `event_edge_broken`: a subscriber and its emitter would end up in different
  orgs, or a platform-topic subscriber would leave a first-party org for one
  that is not. Move emitters with their subscribers, or use
  [`subscriptionRepoints`](../../packages/worker/src/package-transfer/subscription-repoints.ts)
  on the dry run and apply to point a moving subscriber at a published topic
  from a destination package or a package moving in the same batch.
- `enabler_not_target_member`: add the named enabler to the target org or turn
  off the listed trigger before applying.
- `enablements_left_live_in_source`: `enablements: 'leave'` would leave an on or
  paused cron or subscription enablement in the source. Turn it off or move it.
- `webhook_enablement_left_in_source`: the webhook endpoint moves with the
  package, so its enablement must move too, even if it is off. Use
  `enablements: 'move'`.
- `webhook_signing_secret_missing`: a webhook verifies with a secret that has no
  sealed snapshot and is not set in the target.
- `package_not_in_source`: an id is not a live package of the source org.

Warnings list package secrets and credentials to set again, redirects a move
ends, the new app host (add it to any OAuth provider redirect URIs), and
packages that need reapproval or a manual publish.

## Release and approval review

Both package transfer and org resource transfer stage a build under the target
name, with the manifest and imports rewritten for the move. In the dry run,
`summary.package_releases` lists each package's staging result and each
approval's `carry` or `reset` decision. A staged result includes the commit,
content hash, target capability fingerprint, and `expires_at`. The plan
fingerprint covers the staged content hash but omits the staging ref and expiry.
For failed staging, it includes the failure code but omits the detail. See
[how staging works](#how-staging-works) for build inputs and failure details.

A
[capability approval](../../packages/worker/src/package-transfer/approval-disposition.ts)
carries only if the applier is a target org owner or admin and the approved
fingerprint matches the staged release's capabilities under the target grants
and credential bindings. This includes webhook grants covered by capability
approval. Internet visibility carries only if the approval used by the serving
release carries. Apply records the applier as the new approver and preserves the
original approver and approval time in the audit trail.

| Reason                     | Meaning                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------- |
| `fingerprint_matches`      | Carry the approval, or retain visibility with the matching serving approval.                         |
| `capabilities_changed`     | Reset because the fingerprint differs in the target.                                                 |
| `no_matching_approval`     | Clear visibility because no serving approval can carry.                                              |
| `applier_cannot_approve`   | Reset because the applier lacks the target role.                                                     |
| `release_cannot_be_staged` | Reset and report the specific `staging_failure`, such as a missing published source or failed build. |
| `source_org_review`        | Reset source-org approval requests, security audits, app-cookie warnings, and merge requests.        |

If a package cannot be staged, it still moves, clears visibility, and resets
approvals. Follow the dry-run warnings to update and republish its source. No
approval carries at that later publish.

Apply uses the reviewed staged release. If the staged plan or release expires,
or the release or reviewed plan no longer matches, apply refuses the transfer:
“Run a fresh dry run.” Review the new decisions before applying. Unused staged
refs and artifacts are cleaned up after expiry.

### How staging works

The
[release stager](../../packages/worker/src/package-transfer/stage-release.ts)
builds the rewritten published source for the target org. If it cannot resolve
or record the staged credential needs, it reports
`staged_credential_needs_unavailable`. The
[Git stager](../../packages/worker/src/repo/published-source-sync.ts) requires
the default branch tip to match the published commit and pushes to a staging ref
instead of advancing the default branch. The release stager reports a Git
precondition failure as `staged_git_ref_unavailable` without retrying it. If the
source branch tip differs, publish or reconcile it before running a fresh dry
run.

Packages that import other packages in the same batch stage in dependency order
([co-moving order](../../packages/worker/src/package-transfer/co-moving-order.ts)).
Their builds resolve those imports from the staged, not yet saved releases under
the target names through a scoped
[staging overlay](../../packages/worker/src/package-runtime/staged-transfer-overlay.ts).
The co-moving releases do not have to be saved in the target first. Do not add
`dependencyRewrites` for a package that moves in the batch: the batch rename
already points its importers at the target name. If a co-moving dependency fails
to stage, its importers are refused with `renamed_build_failed` naming it.
Packages that import each other in a cycle are refused with
`transfer_dependency_cycle`; break the cycle or move them in separate transfers.

### Source branch reconciliation

The D1 cutover changes ownership and published and serving pointers together.
Serving uses those pointers, and clones and builds use the published commit
while the default branch catches up. After cutover the workflow fast-forwards
the branch only if it still has the expected head. If the branch moves or short
retries run out, the workflow parks reconciliation and reports the reason in
`parked_releases` without rolling back the move. Check that field and reconcile
the default branch with the published commit before pushing or publishing.

For staged releases, review uses parsed credential needs; cutover uses the
validated raw closure to preserve its stored format. The cutover batch records
the closure in D1 when it fits the 1 MiB limit. The
[credential-needs cutover test](../../packages/worker/src/package-transfer/release-cutover-credential-needs.node.test.ts)
covers reading that row on a KV miss.

## Scale

The dry run and apply read only the moved packages, the rows they own, the
target rows they could clash with, and the old-org importer and subscriber edges
that touch them (`package-transfer/snapshot.ts`), never the whole source org.
The fingerprint covers that scoped plan, so unrelated changes in either org do
not drift it. Post-commit cache cleanup is per moved package too. A test with
hundreds of packages in each org holds the dry run under
`packageTransferDryRunBudgetMs`.

## Credentials the packages use

The dry run's `scope.credential_use` lists, per moved package, the credentials
it reaches in the source org and how. It is budget-bound, so it is advisory and
outside the fingerprint:

- `mapping`: a stored mapping or a declared need that resolves through a mapping
  names the credential.
- `auto`: a need in the published needs closure (its own or one inherited from
  an import) auto-resolves to it for a scanned caller.
- `name`: a `{{secret:name}}` placeholder in its bundle, or in the bundle of any
  package it imports. The whole recorded import graph counts, transitive imports
  included, and `via` names the import.
- `literal`: the credential's name appears as a string in that code. This is
  weaker evidence and only listed.

A package whose bundle, import graph, or needs closure cannot be read is
`status: 'unknown'` with a reason, and the dry run warns
`credential_use_unknown`. Unknown means unknown, not none. Each use of a
credential that is not in the batch warns `credential_stays_behind`. Names built
at runtime stay invisible. See
[how the scan resolves needs](#how-the-scan-resolves-needs) for missing closures
and caller-dependent results.

### How the scan resolves needs

The
[needs reader](../../packages/worker/src/package-transfer/credential-needs-for-scan.ts)
starts from the stored closure and supplements it with implicit webhook needs
from the published manifest. An absent closure leaves the scan unknown; a
manifest alone does not substitute for it.

The
[caller-scope reader](../../packages/worker/src/package-transfer/credential-caller-scopes.ts)
builds credential pools for interactive sessions and their active API tokens,
trigger identities, and ready app runs-as profiles. Interactive candidates come
from active org members and active users reached by live user or team grants;
the reader checks their live org bindings before computing pools. The
[scanner](../../packages/worker/src/package-transfer/credential-use.ts) resolves
each need across those pools, including package-scoped Keys and imported need
aliases. A mapping that applies to one caller does not rule out auto-resolution
for another.

Scan pages can reuse caller pools from KV while their input digest matches and
the cache entry has not expired. On a cache miss with more than 16 callers,
durable scans compute pools in checkpointed batches of 16. They recheck the
input digest before using the result and recompute once if it changed. If a
synchronous scan fails to read inputs or compute pools, it defers packages that
need those pools so a later page can retry.

## Moving credentials

`adminCredentialTransfer` moves chosen secrets and platform OAuth connections,
alone or with `packageIds` in the same atomic batch, on the same engine and with
the same dry-run, then apply-with-`expectedFingerprint` shape:

```ts
await kody.adminCredentialTransfer({
	fromOrgId: 'org_source', // a personal org, or an org
	toOrgId: 'org_target',
	credentialIds: ['credential-id'],
	packageIds: [], // optional: packages that use it, moved together
	mode: 'dry-run', // then 'apply' with expectedFingerprint
})
```

It takes the same `subscriptionRepoints`, `dependencyRewrites`, and
`enablements` as `adminPackageTransfer`. Pass the same values to dry run and
apply: they shape the plan, so a change is `plan_drifted`. A batch whose staging
needs more than the synchronous budget runs as `adminPackageTransferDryRunJob`
with `credentialIds` and the same options. The job pages the credential-use scan
of packages that stay in the source in durable steps after planning and reports
it as `result.credential_use_scan`; any use, unknown, or unfinished page leaves
the job `refused`. Start another job with `credentialUseCursor` set to its
`next_cursor` to scan on. Apply a complete job with `adminCredentialTransfer`,
`mode: 'apply'`, the instance ID as `dryRunJobId`, and `result.plan.fingerprint`
as `expectedFingerprint`.

- The acting site admin must be Owner of both orgs. A personal credential can
  only be selected by its actual owner. Private connection and vault names are
  not reported to another admin.
- A personal credential becomes org-owned in the target. Org to org works too.
  Moving it back into the personal org is the reverse.
- The value never leaves Kody. Apply re-seals it for the target inside the
  worker (`resealOrgTransferSecrets`) and proves the new ciphertext opens before
  commit. No response, log, error, or audit event carries it.
- The entry keeps its id, kind, provider, host approvals (`allowed_hosts`),
  allowed packages, and fill placement (`placement_json`, the placement opt-in)
  exactly. The dry run lists them, and a change after the dry run is plan drift.
  Local reads and raw signing reset to off (`credential_setting_reset`).
- A secret lands in the target's org-level (user-scope) bucket. The batch
  creates that bucket if the target has none. A same-named secret there is a
  `target_entry_exists` clash.
- For a mapping reviewed by the transfer, the `credential_mappings` row moves
  when its package and every credential in the row move. The
  [mapping planner](../../packages/worker/src/package-transfer/credentials.ts)
  refuses a partial mapping with `credential_mapping_partial`. The
  [transfer mapping filter](../../packages/worker/src/package-transfer/credential-needs-for-scan.ts)
  drops mappings for known undeclared needs from consideration and retains rows
  whose needs it cannot read.
- A platform OAuth connection stays in `user_integrations` under the target org
  and keeps its credential id, provider account, scopes, and OAuth grant (see
  the
  [credential transfer test](../../packages/worker/src/package-transfer/credential-transfer.node.test.ts)).
  Apply re-seals its access and refresh tokens and checks the connection's
  refresh lease. Apply refuses with `connection_refresh_in_progress` while any
  holder remains, even after the lease expires. Retry after it finishes. If the
  lease was abandoned, refresh or reconnect in the source org and review a fresh
  dry run. If a refresh races the commit or changes the sealed grant after the
  plan reads it, the batch aborts without moving anything. A same-named
  connection or MCP server in the target clashes.

The move refuses (`credential_used_in_source`) while anything left in the source
still uses a moved credential. The dry run lists each in
`credential_transfer.source_users`, or in `credential_use_scan.source_users` for
code:

- mappings of packages that stay
- member and team grants on the credential
- personal grants to other orgs. A grant to the target stays dormant on the row
  and is live again after a reverse.
- app consent grants that map it
- webhooks that verify with it
- secret providers it opens
- code of packages that stay that fills it by name, auto-resolves it, or
  resolves it through an inherited mapping (the same scan as `credential_use`).
  String literals alone warn with `credential_maybe_used_in_source`.

The code scan is bounded by `packageTransferCredentialUseBudget`, so it runs
outside the fingerprint and pages in package id order. Each dry run returns one
page in `credential_use_scan`. When `next_cursor` is set, dry-run again with
`credentialUseCursor` until it is null. Uses are blockers in that page, and
packages that cannot be read are listed in `unknown`.

Apply does not rescan inside the request. It checks the plan against
`expectedFingerprint` (refusing `plan_drifted` right away), then starts an
`OrgTransferApplyWorkflow` instance and returns `outcome: started` with
`workflow.instance_id`. Poll `adminOrgTransferApplyStatus({ instanceId })` until
`status` is `complete` or `errored`. The
[workflow](../../packages/worker/src/package-transfer/apply-workflow.ts) checks
the plan again, pages the credential use scan for selective credential moves,
and rechecks changed scan inputs and the acting admin's authorization under both
write leases before moving resources.

A scan refuses on use (`credential_used_in_source`), unknown package
(`credential_use_unknown`), or unfinished scan (`credential_use_unscanned`), for
packages staying in the source. Report a scan that cannot advance its cursor
rather than retrying the same plan. The status result's `scan.cached` counts
eligible cached scan results, including ones from the dry run.

Package-only transfers (`adminPackageTransfer`) also apply through the workflow,
but skip the whole-source credential scan.

An import pinned to a dependency commit whose artifact row retention has pruned
reads the dependency's serving bundle. Static imports are bundled into the
importer, so its own bundle already covers that code.

Not moved: bring-your-own OAuth connections, connections pinned to an external
OAuth app, MCP servers, package-scoped Keys, and vault-backed secrets. The owner
can reconnect in the target. Full org transfer can move a BYO OAuth app and its
org-owned connections, but it does not carry pinned members' grants. Outside
this admin tool, reconnect remains the supported way to use a connection in a
different org.

Audit: `org.credentials_transferred_out` / `org.credentials_transferred_in` on
both orgs (`org.packages_*` when packages move in the batch), plus the admin
capability audit. Each moved OAuth connection also records
`credential.transferred_out` in the source and `credential.transferred_in` in
the target.

## Apply

Apply returns `outcome: 'started'` after plan validation. Poll
`adminOrgTransferApplyStatus({ instanceId })` with `workflow.instance_id` before
treating the transfer as complete.

Apply refuses on any clash, blocker, or fingerprint drift. Each package and job
StorageRunner is frozen for the copy and commit. Storage calls in that window
fail with `storage_moving`, which is a retryable infrastructure code: ack
webhook deliveries go back to `queued` and retry, sync webhooks answer 503 so
the sender retries, and job runs back off and retry the same occurrence. Then
ownership switches in one D1 batch with the redirect rows, a `package_transfers`
record, and `org.packages_transferred_out` / `org.packages_transferred_in` audit
events on both orgs.

## Copying credentials without moving them

Use `adminCredentialCopy` to create independent target copies of selected
org-level credentials. For authorization and batch behavior, see the
[credential copy implementation](../../packages/worker/src/org-copy/credential-copy.ts).

- Run with `mode: 'dry-run'` and review the planned copies, findings, connection
  types to reconnect, and allowed-package IDs omitted from the target.
- Use `mode: 'apply'` with the reviewed `expectedFingerprint`. Apply
  [assigns new IDs, preserves supported settings, and leaves the source records in place](../../packages/worker/src/org-copy/credential-copy.node.test.ts).
- Grant and audit planning are separate from writing:
  [`planGrantUpsert`](../../packages/worker/src/orgs/access-writes.ts) supplies
  prepared grant and access-epoch statements and an audit event. Copy commits
  the credential, any creator grant, and the outbox events together.
  `upsertGrant` runs the plan itself for standalone grant writes.

## First-party orgs

Create the org with the normal `orgCreate`. Site admins skip the name policy
there, so a reserved `kody-*` handle works and the skip is audit-logged (see
[security](./security.md)). Comp the new org with the same manual plan as the
`kody` org (`pro`, from `adminOrgGet({ org: 'kody' })`):

```ts
await kody.adminOrgPlanSet({
	org: 'kody-ops',
	plan: 'pro',
	reason: 'First-party org, comped like kody',
})
```

Then add the org id to `FIRST_PARTY_ORG_IDS` in `packages/worker/wrangler.jsonc`
before moving any platform-topic subscriber into it.

## Related

- [Org resource transfer](./org-resource-transfer.md)
- [Package subscriptions](../guides/package-subscriptions.md)
