# Org resource transfer

`adminOrgResourceTransfer` moves every resource one org owns to another org:
packages, repos, sources, secrets, values, integrations, BYO OAuth apps, MCP
servers, webhooks, package jobs, and package storage. Memories are personal:
they stay with their owning user and are never moved to another org, including
when the source is a personal org. Use it when an owner approves consolidating a
personal org into a team org, or the reverse.

Choose the operation by what should happen to the source:

| Goal                                                      | Procedure                                                                                                                                                               |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consolidate two orgs by moving the source org's resources | [Review a transfer dry-run](#dry-run), then [apply the transfer](#apply).                                                                                               |
| Copy selected credentials to another org                  | [Review a credential copy](#copy-credentials-without-transferring-them). For OAuth, [stage and verify the copy before finalizing](#stage-and-finalize-oauth-transfers). |
| Make a new draft from one published package               | [Copy a package](#copy-a-package-without-transferring-it). To move selected packages instead, use [package transfer](./package-transfer.md).                            |

## Transfer an org's resources

The transfer is a destructive
[site-admin capability](../../packages/worker/src/mcp/capabilities/admin/admin-org-resource-transfer.node.test.ts)
with an
[audit record in both orgs](../../packages/worker/src/org-transfer/apply.node.test.ts).
Run it through `execute` as an operator, not from package or user code.

```ts
await kody.adminOrgResourceTransfer({
	fromOrgId: 'org_source',
	toOrgId: 'org_target',
	mode: 'dry-run', // then 'apply'
	skipOrphans: false,
	// On apply: the fingerprint of the dry-run you reviewed.
	expectedFingerprint: undefined,
})
```

The engine lives in `packages/worker/src/org-transfer/`.

## Copy credentials without transferring them

Run `adminCredentialCopy` through `execute` with a signed-in session or a
[user-owned device token from `kody login`](../../packages/worker/src/org-copy/credential-copy.node.test.ts).
The
[copy permission checks](../../packages/worker/src/org-copy/credential-copy.ts)
require an active site admin who is also an owner or admin of the source org,
without a delegated profile. The caller needs Create on secrets or integrations
in the target, depending on what they copy.
[Only the vault owner can copy from their private vault](../../packages/worker/src/org-copy/credential-copy.node.test.ts).

```ts
const selection = {
	fromOrgId: 'org_source',
	toOrgId: 'org_target',
	credentialIds: ['credential_example'],
}
const plan = await kody.adminCredentialCopy({ ...selection, mode: 'dry-run' })
await kody.adminCredentialCopy({
	...selection,
	mode: 'apply',
	expectedFingerprint: plan.fingerprint,
})
```

Review the plan before applying. Each copy has a new identity, with an audit
entry in both orgs. Kind, provider, allowed hosts, and fill placement carry
over. Allowed package IDs carry over only if the same ID belongs to a live
package in the target. The plan lists each omitted ID. If none of a locked
credential's allowed packages exist in the target, the plan reports
`allowed_packages_unavailable` and apply is refused. Source grants do not carry
over, and values are never returned.

### Stage and finalize OAuth transfers

Applying an OAuth copy creates a pending transfer, with the original still
usable. Platform OAuth copies reference the same global app. Bring-your-own
OAuth copies use a new target-owned app with its own sealed client secret and
the same provider configuration. A target app with the same slug blocks the
copy. External OAuth stays pinned to the app owner and requires a delegation
decision; the dry run lists it for reconnect rather than bypassing that pin.

The dry run reports the app configuration strategy, account label, requested and
granted scopes, refresh policy, and known source dependents. During the overlap,
only the original sends refresh requests. The target uses a separate sealed copy
of the access token and picks up the original's current access token when it
needs refresh. It does not store a refresh token until finalize. Deleting the
pending copy does not delete or revoke the original. Reconnecting the copy
replaces its grant and ends the pending transfer. If the original is deleted or
reconnected, the pending copy cannot pick up a replacement grant.

Wire up and verify the target before finalizing. Use the same org and source
credential IDs for `finalize-dry-run`, then pass that fingerprint to
`finalize-apply`. The
[`reviewCredentialRemoval` check](../../packages/worker/src/package-transfer/credentials.ts)
treats the original as a source removal, not a move: a personal grant to the
target org counts as a dependency, just like a grant to any other org. Source
usage does not block staging a copy. The
[finalization check](../../packages/worker/src/org-copy/credential-copy.ts)
refuses known use with `credential_used_in_source` and also refuses an
incomplete usage scan. Successful finalization seals the original's latest
tokens for the target, hands over refresh, and deletes the original locally
without revoking the upstream grant. It records an audit event in both orgs. The
source bring-your-own app stays in place.

MCP servers, vault-backed credentials, package-scoped keys, rotating
refresh-token logins, and compositions still require separate setup.

## Copy a package without transferring it

`adminPackageCopy` makes an independent draft from a published package. Use
transfer instead to move the original. See
[what the draft contains](#what-the-draft-contains) before applying.

### Plan and apply the copy

`adminPackageCopy` is execute-only. The caller must be a site admin (the
capability is hidden from everyone else). The
[copy permission checks](../../packages/worker/src/org-copy/package-copy.node.test.ts)
also require Read on the source package and Create on the destination. Use a
session or a device token from `kody login`, not an organization-bound or
delegated credential. PR preview seed accounts are not site admins, so they
cannot reach the copy handler; verify a change on a branch preview's `rh-admin`
instead ([admin on previews](./preview-manual-testing.md)).

```ts
const selection = {
	fromOrgId: 'org_source',
	toOrgId: 'org_target',
	packageId: 'package_example',
	targetName: 'optional-new-name',
}
const plan = await kody.adminPackageCopy({ ...selection, mode: 'dry-run' })
await kody.adminPackageCopy({
	...selection,
	mode: 'apply',
	expectedFingerprint: plan.fingerprint,
})
```

Review the findings and skipped resources before applying. A changed plan or a
target name collision refuses apply. Publish an unpublished source first;
approve a held published revision before copying it. The
[revision selection test](../../packages/worker/src/org-copy/package-copy.node.test.ts)
covers refusing a missing or held publish instead of using another revision.

### What the draft contains

Apply copies the published file tree and retargets its manifest name. The new
package has its own identity and repository, with an
[independent Git root commit](../../packages/worker/src/repo/published-source-sync.node.test.ts)
rather than fork history. Both orgs record the copy in their audit trails. The
[copy implementation](../../packages/worker/src/org-copy/package-copy.ts)
creates a private, unlisted, non-serving draft without copying the source's
grants, credential and secret bindings, OAuth connections, KV, jobs, triggers,
or webhooks. The target owner can review it in Files and then run
`packagePublishExternalPush`. A later publish can create jobs and triggers
declared in the manifest.

## What moves and what stays

`packages/worker/src/org-transfer/tables.ts` classifies every owner-keyed APP_DB
table as `move` (with how) or `keep` (with why). A test fails when an account
data target is missing from that map, so a new owner-keyed table needs a
deliberate decision.

These stay with the source org:

- Memories (personal-only), including conversation suppressions and memory
  vectors. Shared org knowledge belongs in documented packages and org
  instructions.
- Email inboxes, addresses, sender identities, and notification destinations.
- Chat rooms, event history, media, invitations and creator grants. A bot
  profile that stays keeps its room grants. A package app profile that moves
  [loses its grant to the source room](../../packages/worker/src/org-transfer/apply.node.test.ts).
- Usage, credit, and billing history, `RunLog`, and `UserMeter`.
- Person-owned rows (logins, passkeys, API tokens, OAuth clients).
- Org structure (memberships, invites, teams, handles, limits).
- Codemod run history and live MCP sessions.
- Session-scoped secret and value buckets.

Packages are renamed to `@<target slug>/<kody id>` in the registry. See
[release and approval review](./package-transfer.md#release-and-approval-review)
for how dry run stages the renamed source and reports which approvals carry or
reset. A package that cannot be staged still moves and needs a source update.

## Dry-run

The [transfer snapshot](../../packages/worker/src/org-transfer/snapshot.ts)
reads live and soft-deleted rows for the resource tables in scope. Deleted
target rows can still hold unique keys; deleted source rows stay behind. The
snapshot also loads source jobs, both hubs' server IDs, target member roles,
source credential IDs with personal grants, and a live memory count rather than
memory rows.

Dry-run reads both orgs and returns a summary of counts and names only: package
renames, repos, secret and value names with their scope, integrations, OAuth
apps, MCP servers (`{id, name}`), webhooks, enablements, jobs, storages to copy,
orphans, clashes, blockers, and warnings. It never returns row values.

- `webhooks`: each entry has `url_changed: true`, `old_path_prefix`,
  `new_path_prefix`, and `manage_path`. Public webhook URLs embed the owner slug
  (`/@<slug>/webhooks/<kody id>/<name>/<url secret>`), and the URL secret moves
  with the endpoint, so the new URL is the old URL with the old prefix swapped
  for the new one. The URL secret segment is never in the output.
- `enablements`: rows planned to move, with package, `trigger_kind`,
  `trigger_name`, `state`, `enabler_user_id`, and `enabler_is_target_member`.
- `jobs`: id, name, package, and the schedule summary.
- `clashes`, `blockers`, and `warnings` are findings:
  `{ code, message, table?, subject? }`. `subject` names the row (a package,
  secret, or server name) or, for post-commit warnings, the step. The codes are
  listed in `packages/worker/src/org-transfer/findings.ts`.
- `kept.memories`: `{ count, note }`. `count` is the live memories the source
  owns (`deleted_at` is null), and it is present when that count is zero. `note`
  says memories are personal and stay with their owner. Conversation
  suppressions, memory vectors, and memory embed fingerprints are left
  untouched. `skipOrphans` does not delete them.
- `refusals`: the findings apply would refuse on (see the list that follows).
- `fingerprint`: SHA-256 of the normalized summary, with keys and list entries
  sorted. It covers names, planned counts, destinations, and findings. It
  excludes secret and token values, storage contents, the user storage bucket
  inventory count, and transient staging details (see
  [release and approval review](./package-transfer.md#release-and-approval-review)).

Apply refuses when the plan has any of these:

- Clashes: the target already has a package, repo, secret, value, integration,
  OAuth app, MCP server, or webhook with the same identity. Clashes also cover a
  server id already registered in the target's McpClientHub, and a target
  StorageRunner that already holds data.
- Blockers: resource grants naming source-org subjects, on or paused trigger
  enablements whose enabler is not a target-org member, an integration whose
  OAuth app is not live, or an MCP server with no connection in the source hub.
- Orphans, unless `skipOrphans: true` (`orphans_present`).
- A missing or mismatched `expectedFingerprint` on
  [apply through the admin capability](../../packages/worker/src/mcp/capabilities/admin/admin-org-resource-transfer.ts)
  (`plan_drifted`). Pass the fingerprint of the dry-run you reviewed.

A refusal is returned, not thrown: `outcome: 'refused'` with `refusals`. Input
errors (the same org twice, an org that is not live or is suspended) still
throw.

Both orgs must be live (not deleting, deleted, or suspended), and they must
differ.

## Orphans

An orphan is a row whose parent no longer exists, such as an `entity_sources`
row for a deleted package or a webhook endpoint whose package is gone. With
`skipOrphans: true` the transfer does not move orphans; it cleans them up in the
source org instead:

- Soft-deleted in the D1 batch: webhook endpoints, community listings, secret
  and value buckets, and secret-provider bindings.
- Deleted in the D1 batch: published bundle artifacts, Artifacts push
  subscriptions, community forks, secret-provider grants, and package kody-id
  and slug redirects.
- Cleaned up after commit: sources are deleted with their Artifacts repos.
  Storage buckets are cleared on their StorageRunner and then deleted, like
  package delete. A soft-deleted bucket would keep its `(user_id, storage_id)`
  key and block a later transfer back.

## Apply

The
[admin capability](../../packages/worker/src/mcp/capabilities/admin/admin-org-resource-transfer.ts)
returns `outcome: 'started'` after accepting the reviewed plan. Poll
`adminOrgTransferApplyStatus({ instanceId })` with `workflow.instance_id` for
the result. The
[workflow](../../packages/worker/src/package-transfer/apply-workflow.ts)
rechecks site-admin status under the write leases and reconciles staged branches
after the move; it does not run the selective credential scan.

Apply status reports the failing checkpoint as `failed_step` when available.
[Recognized staging failures](../../packages/worker/src/org-transfer/staging-error.ts)
include a `code` and `recovery` guidance, such as reviewing a fresh dry run
after staging expires.

Apply holds the account write lease on both orgs (taken in id order) for the
whole run, re-plans under the lease, and refuses on anything the dry-run would
refuse. Then, in order:

1. Re-seal every encrypted column under the target owner's key context: secret
   and value entries, integration access and refresh tokens, OAuth app client
   secrets, and webhook URLs and HMAC secrets. Each value is decrypted and
   checked after re-sealing.
2. Write a backup of every affected row (ciphertext included) to the
   `OPERATOR_BACKUPS` R2 bucket. Apply fails closed when the binding is missing.
3. Copy OAuth app logos under the target owner.
4. Copy every moved package, job, and storage bucket's StorageRunner. KV values
   travel by structured clone, so Dates, Maps, and typed arrays survive. Stage
   SQL rows in pages, then restore the schema and rows in a single target SQL
   transaction. Defer foreign keys while loading all tables (including cycles)
   and validate them before finishing the copy. Then verify KV entry counts and
   SQL row counts per table.
5. Stage McpClientHub servers (tokens included) in the target hub in one storage
   write. A staged server is not registered, so nothing (not even a hub restart,
   which redials every registered server) can connect it before commit. An undo
   drops the staged server and its keys without touching the rest of the hub.
6. Record the previous job contexts in the transfer journal before changing
   ownership in the jobs worker. An active claim or an unfinished runnable
   occurrence, including a scheduled retry, blocks the move. Let the original
   owner finish that occurrence before retrying the transfer.
7. Commit every APP_DB change in one D1 batch, with an
   `org.resources_transferred_out` / `org.resources_transferred_in` audit event
   on each org and an `access_epoch` bump on both.

If a step fails before commit, the
[engine](../../packages/worker/src/org-transfer/apply.ts) attempts to undo
completed steps in reverse order. The workflow reports `outcome: 'failed'`, the
failed step and message in `failure`, and the `backup_key` if available. It does
not list failed undo steps; check the target for stray copies of storage, logos,
or staged MCP servers before retrying.

A guest merge with jobs uses the same job journal even when it copies storage
directly. If the merge aborts,
[cleanup](../../packages/worker/src/org-transfer/staging-cleanup.ts) uses the
transfer ID to restore each job’s previous owner and context. A live claim on
the target delays that restoration. The staging janitor first retries after the
five-minute staging window. It keeps retrying while the job lease is active.
Check the journal before retrying a failed move.

The job list and packages live in separate databases. A concurrent transfer can
temporarily remove a job while the next transfer reads that list. The commit
checks for pending moves and compares the number of completed or aborted
transfers for both orgs with the count before planning. A change means the
operator needs a fresh plan, even if the other move already rolled back.

After commit, best-effort cleanup runs: source storage is cleared, each moved
MCP server is removed from the source hub with all its keys (without first
redialing it, when the source hub has not started yet) and only then registered
and connected in the target hub, so only one hub can refresh its OAuth tokens;
old logos are deleted, orphans cleaned, repo sessions on moved sources
discarded, package and job vectors reindexed under the target, and the skills,
subscription, invoke-contract, and community caches refreshed. Failures there
come back as `post_commit_warnings` (code `post_commit_step_failed`, `subject`
naming the step). The workflow status reports the final `outcome` (`refused`,
`failed`, or `applied`) in `result`. The dry-run response, not the workflow
result, contains the plan summary.

`mcp_connections` has one entry per moved MCP server after the target hub dialed
it: `{ id, name, source_removed, state, needs_authorization, authorize_url }`.
`state` is null when the connect step failed. `source_removed: false` means the
source hub still holds the server, so both hubs may refresh its tokens; remove
it from the source by hand. When `needs_authorization` is true, `authorize_url`
is the Kody consent page in the target org
(`/@<target>/-/mcp-servers/<id>/authorize`), never the provider's URL.

## What the owner redoes

- MCP servers with `needs_authorization` need the owner to open `authorize_url`.
- Webhooks: update every external sender to the new URL (swap `old_path_prefix`
  for `new_path_prefix`). The old URL stops resolving.
- BYO integration OAuth apps need no change. Their redirect URI is
  `<origin>/connect/oauth`, with no org slug, so the URI registered with the
  provider keeps working. The remote MCP server OAuth callback
  (`<origin>/account/mcp-servers/oauth/callback`) has no slug either.

## Secret values

Secret values, tokens, and client secrets stay inside the worker. They are never
returned, logged, or included in error messages, and they never enter package or
user code. Decrypt failures use the generic secret errors.
`packages/worker/src/org-transfer/reencrypt.ts` is the only transfer module
allowed to touch the credential crypto boundary.

## Backups

Backups live at
`org-resource-transfers/<fromOrgId>/<toOrgId>/<stamp>-<uuid>.json` in
`OPERATOR_BACKUPS`. They hold row data with encrypted columns still sealed under
the source key context, so restoring means writing those rows back as they were.
Account deletion and org hard purge delete every backup that names the owner as
source or target. Account export skips them because the owner already exports
the same rows from D1.

McpClientHub connections move DO to DO in memory and are not in the backup. The
target hub does not dial a moved server until after commit, so an undo never
follows a refresh by the target. The source stays connected until after commit;
if it refreshes a rotating token during apply, the target's copy is stale and
that server needs reconnecting.

## Production runbook

1. Confirm the owner's approval and both org ids.
2. Dry-run. Resolve clashes and blockers with the owner; decide on orphans.
3. Apply with `expectedFingerprint` set to the reviewed dry-run's fingerprint.
   Poll the workflow status, check its final `outcome`, and record `backup_key`
   in the operator log.
4. Review `post_commit_warnings` and investigate any failed cleanup steps.
5. Send the owner the follow-ups: `mcp_connections` that need authorization and
   the changed webhook URLs.
6. Check for parked source branches in the apply status. For packages the dry
   run cannot stage, review the warnings and use the
   [owner-scope codemod](./package-codemod-catalog.md#0011-owner-scope-follows-registry)
   as needed with `userIds` set to the target org id.
7. Spot-check that a moved package runs, its secrets resolve, and its storage
   reads back.

## Related

- [Package transfer](./package-transfer.md) moves selected packages
- [Package codemods](./package-codemods.md)
- [Data storage](./architecture/data-storage.md)
- [Disaster recovery](./disaster-recovery.md)
- [Account write lease repair](./account-write-lease-repair.md)
