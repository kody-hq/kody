# Package codemods

A **package codemod** is a versioned, pure, deterministic, idempotent transform
over a saved package's **published file tree**: the package-source analogue of
D1 migrations, run fleet-wide with audit and revert. Package contracts:
[packages and manifests](./packages-and-manifests.md); source and publish
storage: [data storage](./architecture/data-storage.md).

## What codemods are and are not

**Are:** transforms over the published snapshot `runRepoChecks` validates (not
live working copies); versioned platform code; pure (`detect` and `transform`
take and return in-memory file maps, no I/O or request context); deterministic
and idempotent; conservative (`needsManual` instead of guessing).

**Are not:**

- D1 migrations (`packages/worker/migrations/`).
- Repo-session edits of arbitrary working trees.
- Community publishes: apply and revert never advance listing snapshots.
- **Personal codemods.** The engine runs only platform-authored, CI-tested
  transforms over other users' source. Users transforming their own packages
  already have repo sessions, `repoRunChecks`, gated publish and git history,
  packaged as
  [`@kentcdodds/codemod-runner`](https://kody.codes/community/b06c0f98-865a-4379-adb0-d0fb2cdda14f)
  (inspect and fork before running). Never grow the engine to run user
  transforms; the line is who authored the transform.

## Codemod contract

Modules: `packages/worker/src/package-codemods/codemods/NNNN-kebab-name.ts`,
registered in `registry.ts`; types in `types.ts`:

```ts
type PackageCodemodFinding = {
	path: string | null
	message: string
}

type PackageCodemodTransformResult = {
	files: Record<string, string>
	changed: boolean
	changedPaths: Array<string>
	needsManual: Array<PackageCodemodFinding>
}

type PackageCodemod = {
	id: string
	description: string
	/** Host facts the engine computes and passes in through the context. */
	hostFacts?: Array<PackageCodemodHostFactKind>
	detect(
		files: Record<string, string>,
		context: PackageCodemodContext,
	): Array<PackageCodemodFinding> | Promise<Array<PackageCodemodFinding>>
	transform(
		files: Record<string, string>,
		context: PackageCodemodContext,
	): PackageCodemodTransformResult | Promise<PackageCodemodTransformResult>
}
```

- `detect` is a read-only scan for discovery and reports.
- `transform` leaves unsure files unchanged with a `needsManual` finding.
  **Partial transforms are intentional**: `changed: true` plus findings still
  dry-runs and applies the partial tree (findings go on the ledger; the
  no-new-failures gate still runs). All-or-nothing codemods return the original
  tree with `changed: false`.
- Pure means no `fetch`, D1, KV, secrets or caller reads.

## Authoring guide

1. Add the module with the next sequential id (ids are stable contracts) and
   register it.
2. Prefer mechanical rewrites with fixture tests beside the codemod
   (`*.node.test.ts` / `*.workers.test.ts`, small in-memory trees) covering
   already-migrated code, comments and look-alike strings.
3. Emit `needsManual` for multiple interpretations, generated or minified
   output, symbols static analysis cannot resolve, or rewrites that would delete
   user logic.
4. **Never put source contents in findings**: messages are fixed strings and
   `path` names the file, per the
   [privacy policy](../use/privacy.md#platform-maintenance-package-codemods)
   ("codemods are forbidden from embedding file contents in their findings").
5. Add (and later delete) a section in the
   [catalog](./package-codemod-catalog.md).

## Codemod catalog

Per-codemod behavior: [package codemod catalog](./package-codemod-catalog.md).

## Engine

`runPackageCodemodStep` (`package-codemods/engine.ts`) is **paged**: each call
handles up to `limit` items and returns `nextCursor` plus a status `summary`;
continue with the same `runId` and cursor until `nextCursor` is null.

- The admin UI pages over HTTP. MCP `execute` and workflow sandboxes take **one
  dry-run, apply or revert page per sandbox** (the 5-minute observer budget);
  start a new `execute` or `workflows.create` with `runId` and cursor. Scan
  pages are cheap enough to chain.
- Continuations inherit stored filters; different filters (including
  `packageIds`) are rejected, only added `excludePackageIds` are accepted. New
  targets need a new run. Results include a `nextStep` restating this.

### Step limits

| Mode                         | Default `limit` | Max `limit` |
| ---------------------------- | --------------- | ----------- |
| `scan`                       | 20              | 50          |
| `dry-run`, `apply`, `revert` | 5               | 10          |

- Scan may read five D1 pages of 50 per step and return a progress `nextCursor`
  with zero matches.
- Adaptive page size: each step marks its page open in KV; finding it still open
  means the last step was killed, so the size halves (min 1), then doubles back
  after successful steps. Results report the `limit` used.
- Scan, dry-run and apply stop taking packages after 15 s or 8 MiB of loaded
  source and return `nextCursor` at the last finished package. Retried pages
  return already-recorded items. Read fleet totals from `runSummary` on the page
  where `nextCursor` is null.

### Modes

| Mode      | Behavior                                                                                                                                                                                                                                                                                                                          |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scan`    | Run `detect` only; record findings per package.                                                                                                                                                                                                                                                                                   |
| `dry-run` | Run `transform` in memory, then run the full publish check suite (`runRepoChecks`) on **both** the original and transformed trees. Pass only when transformed checks introduce **no new failures** compared to the original. Also verifies mechanical idempotency by transforming twice and requiring an unchanged second result. |
| `apply`   | Same gates as dry-run. On success: snapshot the original published tree to KV for revert, commit to the codemod branch and publish (see [drift](#drift-and-applymode)), refresh the saved-package projection, and dispatch subscription events (see below). Re-checks drift immediately before the write.                         |
| `revert`  | For each `applied` item on a prior apply run: load the KV revert snapshot, verify `published_commit` (and, when unlocked, HEAD) still equals the item's `afterCommit`, restore the snapshot through a branch, mark the source apply item `reverted`, and dispatch `package.codemod.reverted`.                                     |

**Apply writes** a child of `published_commit` to branch `kody/codemod-<id>`
first:

- Unlocked and aligned (HEAD equals published): publish it and fast-forward the
  default branch; if the branch moved meanwhile, the migration stays live and a
  merge request asks the owner to bring it into main.
- Unlocked and drifted: publish it without touching the default branch and open
  a merge request, so owner work on HEAD is untouched.
- Locked (`saved_packages.locked_at`): only a merge request, item `proposed`
  with `proposed_commit`, `applied` when merged; rejecting or closing marks
  `declined` and later steps skip the package. Reruns at the same
  `proposed_commit` return the earlier result.
- Opted out (`codemods_opted_out_at`): `skipped_opted_out`.
- Per-package failures are isolated.

**Landed-but-errored publishes:** before recording `failed`, apply re-reads the
source; if `published_commit` moved to the transformed tree, the item is
`applied` and apply republishes that commit from the codemod branch to finish
credential needs and the checks seal (no-op once sealed; a failure is noted in
`error`). If a publish lands after `failed` was recorded, a later apply finding
nothing to transform finishes an unsealed `published_commit` that is the
`kody/codemod-<id>` tip. Locked merges recover via their own finish retry.

### Run lifecycle

Runs start `running` and become `completed` only when paged to a null cursor.

- **Heartbeat:** each step re-asserts `running` and bumps `updated_at`;
  continuing a `failed` or `abandoned` run reopens it.
- **`failed`:** run-level throws (paging, ledger); item failures never fail the
  run.
- **`abandoned`:** admin stop (`POST /admin/codemods/run/stop.json`: button,
  step ceiling, stuck cursor), explicit MCP recovery or lazy reconciliation when
  admin history loads and the heartbeat is over an hour old. There is no
  sweeper.

Abandoned and failed apply runs can hold `applied` items and can be reverted
(the UI blocks revert only while `running`).

### Drift and applyMode

Drift means default-branch HEAD differs from `published_commit`. Scan skips
drifted packages as `skipped_drift`; dry-run and apply always work on the
published tree and apply takes the drifted lane above. There is no per-codemod
`applyMode` any more: every codemod uses the branch lane
([tests](../../packages/worker/src/package-codemods/engine.published-only.node.test.ts)).
`kody-published` remains a Kody-reserved ref
(`repo/package-push-ref-policy.ts`).

### Safety rails

- **`skipped_unpublished`:** no published commit.
- **`skipped_drift`:** scan of a drifted package, or a revert whose
  `published_commit` (or unlocked HEAD) no longer equals `afterCommit`.
- **Apply snapshots:** the pre-codemod tree is staged in `BUNDLE_ARTIFACTS_KV`
  with a manifest at `package-codemod-revert:{userId}:{itemId}` and byte chunks
  under that key's `:chunk:` prefix. The manifest and chunks have a **90-day
  TTL**. The manifest key is stored as `revert_snapshot_key`.
- **Check gate:** dry-run and apply require no `runRepoChecks` regressions.

### Item statuses

`detected`, `clean`, `dry_run_ok`, `dry_run_new_failures`, `needs_manual`,
`skipped_drift`, `skipped_unpublished`, `skipped_opted_out`, `applied`,
`proposed`, `declined`, `reverted`, `failed`.

## Ledger

D1 (`0001-squashed-init.sql`); cursors live on step responses, not here.

- **`package_codemod_runs`:** `id`, `codemod_id`, `mode`, `scope_user_id`
  (`NULL` for fleet), `initiated_by_user_id`, `filters_json`, `status`
  (`running` | `completed` | `failed` | `abandoned`), `revert_of_run_id`,
  `created_at`, `updated_at`.
- **`package_codemod_run_items`:** `id`, `run_id`, `user_id`, `package_id`,
  `kody_id`, `status`, `before_commit`, `after_commit`, `proposed_commit`
  (`kody/codemod-<id>` commit), `changed_paths_json`, `findings_json`,
  `check_summary_json`, `error`, `revert_snapshot_key`, `owner_detail_json`,
  `created_at`, `updated_at`.

Large text columns are bounded to restorable UTF-8 limits (findings cap 50,
changed paths 200, with truncation notices). The ledger makes runs resumable,
auditable and revertible while snapshots last (90 days). Rows are scoped by the
owning saved package; cross-user reads are a bug.

## Operator surfaces

### Admin UI

`/admin/codemods` runs scan, dry-run, apply and revert with `userIds`,
`packageIds` and `limit` filters for canaries.

### User-owned packages

Use
[`@kentcdodds/codemod-runner`](https://kody.codes/community/b06c0f98-865a-4379-adb0-d0fb2cdda14f)
([why](#what-codemods-are-and-are-not)).

### MCP — fleet (`admin` domain)

Admin-only (`requiredRole: 'admin'`,
[authorization](./architecture/authorization.md)):

- `adminPackageCodemodScan`, `adminPackageCodemodDryRun`,
  `adminPackageCodemodApply`, `adminPackageCodemodRevert`
- `adminCodemodStaleRunList` and `adminCodemodStaleRunRecover`
  ([stale run recovery](#stale-run-recovery))
- `adminPackageCodemodOwnerNotice` ([owner notice](#owner-notice)) and
  `adminPackageAppHostMigrationOwnerNotice`
  ([host notice](#package-app-host-migration-notice))
- `adminPackageAppCapabilityMigrationReport` (a
  [`0018`](./package-codemod-catalog.md#0018-declare-package-app-capabilities)
  run's counts)
- `adminPackageCodemodKodyCommitReport` (packages codemods wrote to before the
  parent fix)
- `adminPackageHistoryRepair` (dry run default; `apply: true` publishes one
  repair merge per package as a `history-repair` run;
  [community packages](./community-packages.md))

`filters`: `userIds`, `packageIds`, `excludePackageIds` (recorded `needs_manual`
with a fixed "excluded by the operator" finding) and `scope`
(`'credential-need-enforcement'` keeps runs to packages non-authors may run;
[`0013`](./package-codemod-catalog.md#0013-declare-credential-needs)). Reverts
ignore `scope`.

### Stale run recovery

`kody.adminCodemodStaleRunList({})` previews running runs whose last heartbeat
is more than one hour old, along with their stored scope and the action the
history page would take. Pass the returned `nextCursor` as `cursor` to page.
Listing does not change any runs.

Call `kody.adminCodemodStaleRunRecover({ runId, action: 'abandon' })` to abandon
one stale run. Use `action: 'resume'` to set a stale, abandoned or failed run
back to running and refresh its heartbeat. Recovery is audited and does not
process packages. Stale `history-repair` runs can only be abandoned. History
repair pages use a new run ID for every apply page and continue by cursor, not
run ID.

For other codemods, continue with the original `codemodId`, mode, `runId`, and
last returned continuation cursor, if available:

- Fleet runs have no `scopeUserId`. Call the matching admin MCP codemod
  capability.
- For a user-scoped run, call the site-admin website server operation
  `adminCodemodRun` from `#start/server/admin-mutations` with
  `data: { codemodId, mode, runId, cursor, scope: { userId: scopeUserId } }`.
  The fleet MCP capabilities cannot continue a user-scoped run.
- For a revert, also pass `revertOfRunId` from the recovery result. The recovery
  result includes it even when a failed or abandoned revert was not in the stale
  running list.

The history page still automatically abandons stale running runs and audits
those changes.

## Rollout doctrine

Breaking package API changes follow:

1. **Land the platform change** with shims and warnings so old patterns publish.
2. **Fleet scan**; review findings and `needs_manual` volume.
3. **Fleet dry-run**; fix codemod gaps.
4. **Canary apply** (`userIds` / `packageIds`); watch checks, projections and
   subscribers.
5. **Fleet apply**.
6. **Owner notice** before any runtime rule refuses what affected packages still
   do; required whenever a codemod cannot fix some packages
   ([owner notice](#owner-notice)).
7. **Land enforcement**: publish checks block new uses, then enable the runtime
   rule.

Skipping 3 or 4 risks mass check failures, 6 breaks packages without warning, 7
lets debt return. Then drop shims (or file an issue)
([cleanup](./cleanup-after-migrations.md)).

### Owner notice

`adminPackageCodemodOwnerNotice` emails owners of packages a **scan** run
flagged (run a fresh scan after fleet apply; other modes are refused; a running
scan can be previewed, not sent). Pass `runId`, a stable `noticeId` (for example
`2026-10-body-placeholders`), `subject`, `whatBreaks`, `howToFix`, `effectiveAt`
(words), and optional `findingMessages` (exact messages; omit for all).

- **Dry run by default** (`dryRun: true`): owners, packages, status, and a
  first-email preview; review it before `dryRun: false`.
- **Recipients:** each verified-email `owner` of the org; a personal org without
  memberships goes to the user whose id is the org id; none is `no_recipients`.
- **Once per notice and recipient:** KV claim
  `package-owner-notice:v1:<noticeId>:<ownerId>:<userId>` (180 days) after each
  send. Reruns skip delivered (`already_sent`) and retry the rest
  (`send_failed`). `claim_failed` means sent but unclaimed, so a rerun may
  resend. KV has no atomic claim: run one notice from one place at a time.
- **Content:** up to 25 packages with links and findings, then the fix. Never
  put secrets, internal hostnames or other owners' data in `whatBreaks` or
  `howToFix`.
- **Paging:** owners in id order, `limit` 20 (max 50), pass `nextCursor` until
  `null`. Scans over 10,000 items are refused; filter first.

### Package app host migration notice

`adminPackageAppHostMigrationOwnerNotice` announces the move from
`{user}.kody.run/{app}` to `{app}--{user}.kody.run` from a
`0019-detect-package-app-host-migration` scan, with the same recipients, claims
and paging. Approved wording lives in `host-migration-owner-notice.ts` and
`host-migration-agent-prompt.ts`. Use a separate `noticeId` for each kind. An
optional `usernames` filter limits previews and sends to those current owner
handles. Filtered results report handles missing from the scan.

For `final-reminder`, supply both `usernames` and `appsByUsername`: an exact
list of app name leaves with recent old-address traffic for each selected owner.
The apps must be in the scan under their current owners and have valid new
hosts. This selection does not depend on finding categories. The notice is
refused if a selected owner's profile app serves the old host instead of the
redirects. The dry run shows a preview for each selected owner with pending
recipients.

The original `announce` and `reminder` use finding categories:

- **Emailed:** owners with an app storing browser data (localStorage, IndexedDB,
  Cache Storage, service worker) or tied to the old address (mount path, build
  base, cookie Path or Domain, origin check, manifest), listing old and new
  addresses.
- **Outside requests** (List-Unsubscribe, OAuth callback, webhook receiver not
  covered by `kody.webhooks`) get an extra paragraph; owners with only those are
  not emailed (`totals.outsideOnly`).
- **Dry run** (default) returns whole-run `totals`, this page's owners and a
  preview; `totals.recipients.apps` equals the sum of emailed owners' `apps`.
- One prompt copy per email; `{app}` is filled for one app, else the owner
  substitutes per app.

### Scheduled host migration reminder

Lane `package_app_host_migration_reminder` (requires
`PACKAGE_APP_HOST_MIGRATION_REMINDER_ENABLED=true`) starts a fresh scan on
December 3, 2026 at 00:00 UTC, sends from 15:00 UTC once complete, and stops
December 10 at 00:00 UTC. The
[runner](../../packages/worker/src/package-codemods/host-migration-reminder.ts)
uses kind `reminder`, ID `host-migration-reminder`, and KV progress
`package-app-host-migration-reminder:v1` (set `done: true` before the scan to
cancel). Send failures retry on a later tick; a failed claim write ends the run
([tests](../../packages/worker/src/package-codemods/host-migration-reminder.node.test.ts)).

## Revert

A revert run (`revert_of_run_id` = the apply run) pages through `applied` items,
loads each KV snapshot (`revert_snapshot_key`), and restores it through the
codemod branch with commit message `revert codemod(<id>)`, closing any open
codemod merge request. It requires `published_commit` (and, for unlocked
packages, default-branch HEAD) to still equal the item's `afterCommit`;
otherwise the item is `skipped_drift`. On success it marks the **source apply
item** `reverted`, refreshes projections and dispatches
`package.codemod.reverted`. Missing or expired snapshots fail the item; edits
made after apply are not restored.

Runs are single-pass: failed or drift-skipped items keep `applied`, so retry
with a **new** revert run against the same apply run. Steps take no per-package
lock; overlapping steps of the **same** codemod are benign (publishes serialize
in the repo session DO), but never fleet-apply two **different** codemods at
once (the second may transform stale source).

## Subscription events

Successful apply or revert dispatches `package.codemod.applied` /
`package.codemod.reverted` to the owning user's packages declaring the topic,
like `run.error.recorded` ([payloads](../guides/package-subscriptions.md)).

## Related

- [Packages and manifests](./packages-and-manifests.md)
- [Adding capabilities](./adding-capabilities.md) — MCP capability registration
- [Package subscriptions](../guides/package-subscriptions.md) — event payloads
- [Data storage](./architecture/data-storage.md) — published source and KV
