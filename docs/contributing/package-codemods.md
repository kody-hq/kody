# Package codemods

Kody users own **saved packages**: source in Artifacts git repos, published
through repo checks into KV bundle artifacts. A **package codemod** is a
versioned, pure, deterministic, idempotent transform over a package's
**published file tree**. Codemods migrate user package source when the
platform's package API changes — the user-package analogue of D1 schema
migrations, applied fleet-wide with audit and revert support.

User-authored package contracts live in
[`packages-and-manifests.md`](./packages-and-manifests.md). Repo-backed source
and publish paths are covered in
[`architecture/data-storage.md`](./architecture/data-storage.md).

## What codemods are and are not

**Codemods are:**

- Transforms over the **published** source snapshot (the same tree
  `runRepoChecks` validates), not live Artifacts working copies.
- **Versioned in-repo** platform code, registered once, run many times across
  users and packages.
- **Pure** — `detect` and `transform` receive an in-memory file map and return
  findings or a new file map; no I/O, no ambient request context.
- **Deterministic and idempotent** — the same input tree always yields the same
  output; running `transform` twice on the result must not change files again.
- **Conservative** — when a pattern match is ambiguous, emit a `needsManual`
  finding instead of guessing.

**Codemods are not:**

- **D1 migrations.** Platform schema changes use SQL migrations under
  `packages/worker/migrations/`. Codemods change user-owned package source in
  Artifacts/KV, scoped per saved package and per user.
- **Repo-session edits.** Codemods do not patch arbitrary git working trees;
  they operate on the published snapshot the checks pipeline already built.
- **Community listing publishes.** A successful apply updates the owning user's
  saved package only. Pinned community listings keep serving the pinned commit;
  listing snapshots are not advanced by codemod apply or revert.
- **Personal codemods.** The built-in system is for **platform-authored**
  migrations: the transform ships in this repo, reviewed and fixture-tested in
  CI, because its correctness is pinned to a platform version and it runs
  fleet-wide over other users' source. A user transforming **their own**
  packages with **their own** transform needs no primitive — every required
  power (repo sessions, `repoRunChecks` against a staged tree, gated publish,
  git history) already exists as user capabilities. That userland pattern is
  packaged as the
  [`@kentcdodds/codemod-runner`](https://kody.codes/community/b06c0f98-865a-4379-adb0-d0fb2cdda14f)
  public package: same contract vocabulary (`detect`/`transform`,
  dry-run-before-apply, drift skips, idempotency verification, revert
  snapshots), with the codemod authored as a package export the user owns. As
  with any public package, inspect the source and fork (which pins your own
  copy) before running it against your packages. Do not grow the built-in engine
  to execute user-authored transforms; the dividing line is who authored the
  transform.

## Codemod contract

Each codemod lives at
`packages/worker/src/package-codemods/codemods/NNNN-kebab-name.ts` (for example
`0001-ambient-storage-to-package-storage.ts`) and is registered in
`packages/worker/src/package-codemods/registry.ts`.

Types in `packages/worker/src/package-codemods/types.ts`:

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
	/** Opt-in; default `head-and-published`. See Drift and applyMode. */
	applyMode?: 'head-and-published' | 'published-only'
	detect(files: Record<string, string>): Array<PackageCodemodFinding>
	transform(files: Record<string, string>): PackageCodemodTransformResult
}
```

- **`detect(files)`** — read-only scan. Returns `{ path, message }` findings
  without mutating the tree. Used for fleet discovery and reporting.
- **`transform(files)`** — returns a new tree plus metadata. When a hunk cannot
  be migrated confidently, leave the file unchanged and append a `needsManual`
  finding rather than applying a risky rewrite. **Partial transforms are
  intentional:** when `changed: true` and `needsManual` are both set, dry-run
  and apply still proceed with the partial tree (per-file conservatism with
  per-package progress). Findings are recorded on the ledger item and returned
  to the operator; the no-new-failures check gate still runs on that partial
  tree. A codemod that must be all-or-nothing should return the original tree
  with `changed: false` and only findings.

Implementations must stay **pure**: no `fetch`, D1, KV, secrets, or reads of the
calling user. The engine supplies the published file map; the codemod returns a
transformed map.

## Authoring guide

1. **Add the module** under
   `packages/worker/src/package-codemods/codemods/NNNN-kebab-name.ts`. Use the
   next sequential id; ids are stable compatibility contracts.
2. **Register** the export in `packages/worker/src/package-codemods/registry.ts`
   so the engine and operator surfaces can resolve it by id.
3. **Prefer mechanical rewrites** with clear before/after fixtures. Cover edge
   cases (already migrated imports, commented code, string literals that look
   like patterns but are not) with **fixture tests** beside the codemod
   (`*.node.test.ts` or `*.workers.test.ts`), using small in-memory file trees
   rather than full publish integration unless the behavior requires it.
4. **Emit `needsManual`** when:
   - multiple interpretations exist,
   - the pattern spans generated or minified output,
   - a required symbol cannot be resolved from static analysis alone, or
   - the codemod would delete user logic to satisfy the migration.
5. **Never put source contents in findings.** Finding `message` values must be
   fixed, codemod-authored strings; `path` identifies the file. Interpolating
   file contents, matched snippets, identifiers from user code, or manifest
   values into a finding would surface private package source to the operator
   running the fleet scan, breaking the
   [privacy policy's codemod disclosure](../use/privacy.md#platform-maintenance-package-codemods)
   ("codemods are forbidden from embedding file contents in their findings").
   Shipped codemods use constant messages; keep it that way.
6. **Document it** with a section in the
   [package codemod catalog](./package-codemod-catalog.md), and delete that
   section when the codemod is removed.

## Codemod catalog

Each registered codemod (what it rewrites, what it leaves alone, and its
`needsManual` findings) is described in the
[package codemod catalog](./package-codemod-catalog.md).

## Engine

The engine entry point is `runPackageCodemodStep` in
`packages/worker/src/package-codemods/engine.ts`. Long runs are **paged**: each
call processes up to `limit` packages (or revert items) and returns `nextCursor`
plus a per-step `summary` count by item status. Continue with the same `runId`
and `nextCursor` until `nextCursor` is null.

The admin UI walks those pages as separate HTTP requests. MCP `execute` and
inline workflow sandboxes do not: dry-run, apply, and revert are check-heavy
enough that a second page in the same sandbox typically exceeds the workflow
observer (5-minute sandbox budget, under the Cloudflare Workflow step timeout).
Those modes take one page per execute or workflow sandbox. When `nextCursor` is
set, start a new `execute` or `workflows.create` with that `runId` and cursor.
Omitted filters inherit from the stored run. A continuation that sends different
filters (including a different top-level `packageIds`) is rejected as a caller
error; only added `excludePackageIds` are accepted. To target other packages,
omit `runId` and `cursor` to start a new run. Capability results include a
`nextStep` string that restates this. Scan pages are cheaper and can often
continue in the same sandbox.

### Step limits

| Mode                         | Default `limit` | Max `limit` |
| ---------------------------- | --------------- | ----------- |
| `scan`                       | 20              | 50          |
| `dry-run`, `apply`, `revert` | 5               | 10          |

Fleet scan mode may scan up to five D1 pages of 50 saved packages per step while
applying filters, and can return a progress `nextCursor` even when the current
step matched zero packages.

The page size adapts per run. Each step marks its page open in KV and closes it
when it returns. If the next step finds the page still open, the previous step
was killed (out of CPU or memory), so it halves the page size (minimum 1). Each
finished step then doubles it back toward the requested `limit`. The step
result's `limit` reports the page size that step used.

Each scan, dry-run, and apply step also has a work budget (15 seconds and 8 MiB
of loaded published source). Once a step passes either one it stops taking
packages and returns `nextCursor` at the last package it finished, so a page of
large packages ends early instead of running the API isolate out of CPU or
memory. A retried page returns the items an earlier attempt already recorded,
and every step result carries `runSummary`, the ledger's counts by status for
the whole run, one per package. Read the fleet total from `runSummary` on the
page with `nextCursor` null.

### Modes

| Mode      | Behavior                                                                                                                                                                                                                                                                                                                          |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scan`    | Run `detect` only; record findings per package.                                                                                                                                                                                                                                                                                   |
| `dry-run` | Run `transform` in memory, then run the full publish check suite (`runRepoChecks`) on **both** the original and transformed trees. Pass only when transformed checks introduce **no new failures** compared to the original. Also verifies mechanical idempotency by transforming twice and requiring an unchanged second result. |
| `apply`   | Same gates as dry-run. On success: snapshot the original published tree to KV for revert, commit and push (see [Drift and applyMode](#drift-and-applymode)), refresh the saved-package projection, and dispatch subscription events (see below). Re-checks drift immediately before the write.                                    |
| `revert`  | For each `applied` item on a prior apply run: load the KV revert snapshot, verify the publish tip is still safe to restore (HEAD match for `head-and-published`; published-commit match for `published-only`), write the snapshot tree back, mark the source apply item `reverted`, and dispatch `package.codemod.reverted`.      |

Apply commits the transform to the `kody/codemod-<id>` branch first. On an
unlocked package it publishes that commit and fast-forwards the default branch;
if the default branch moved meanwhile, the migration stays live and a merge
request asks the owner to bring it into main. On a locked package
(`saved_packages.locked_at` set) apply only opens a merge request and records
the item `proposed` with its `proposed_commit`; nothing publishes until the
owner merges it (`applied`). Rejecting or closing that merge request marks the
item `declined`, and later scan and apply steps skip the package for that
codemod. A rerun whose branch tip still equals the recorded `proposed_commit`
returns the earlier result without a new commit. Packages whose owner opted out
of codemods (`saved_packages.codemods_opted_out_at`) record `skipped_opted_out`
in dry-run and apply. `published-only` codemods **always finalize**
`published_commit`, including on locked packages via `allowLockedPublish`. If
that creates a sibling of pending HEAD, approve-publish promotes that commit:
the owner click passes `allowForce` with destructive overwrite confirmation
(backup required).

Per-package failures are **isolated**; one package error does not abort sibling
items in the same run step.

A publish can land and still report an error, for example when the repo Durable
Object is reset after it moved `published_commit`. Before recording `failed`,
apply re-reads the source: if `published_commit` moved and the published tree
equals the transformed tree, the item is `applied` with that commit. That
publish may have stopped before its credential needs and publish checks seal
were written, so apply publishes the landed commit again from the codemod
branch. A same-commit publish finishes an unsealed commit and is a no-op once it
is sealed. If finishing fails, the item stays `applied` and its `error` says so.

A publish can also land after apply recorded the item `failed` (a timed out call
that finished later, or a step killed mid-publish). A later apply run then finds
nothing left to transform (`clean`, or `needs_manual` with only manual
findings); when its live `published_commit` is unsealed and is the tip of
`kody/codemod-<id>`, apply finishes that publish the same way. Merging a codemod
merge request on a locked package already recovers through the merge request's
finish publishing retry.

### Run lifecycle

Runs are created as `running` and end `completed` only when a caller pages until
`nextCursor` is null. The other transitions keep the ledger honest when paging
stops early:

- **Heartbeat** — every step re-asserts `running` and bumps the run's
  `updated_at`, so `updated_at` doubles as a liveness signal. Continuing a
  `failed` or `abandoned` run reopens it.
- **`failed`** — written when a step throws at the run level (paging, ledger
  writes); per-item failures never fail the run.
- **`abandoned`** — written when the admin UI stops a run (stop button, step
  ceiling, stuck cursor) via `POST /admin/codemods/run/stop.json`, or by lazy
  reconciliation: loading the admin history marks `running` runs whose heartbeat
  is older than one hour. There is no scheduled sweeper; abandoned callers
  (closed tabs, agents that stopped paging) are caught on the next history load.

Abandoned and failed **apply** runs can still hold `applied` items; revert
accepts them (the admin UI only blocks revert while a run is `running`).

### Drift and applyMode

By default (`applyMode: 'head-and-published'`, or omitted), apply requires
Artifacts default-branch HEAD to equal `published_commit`, then writes through
`syncArtifactSourceSnapshot` so HEAD and published stay aligned. Drifted
packages are `skipped_drift`.

Codemods that set `applyMode: 'published-only'` (today: `0012`, `0013`, `0014`,
`0015`) change only the **drifted** lane:

1. Load the published tree (same as today).
2. Run the same transform + check gates.
3. Commit the transformed files as a **child of** `published_commit`.
4. Push that commit to the durable non-default ref `refs/heads/kody-published`
   (never the default-branch tip — owner unpublished work on HEAD is untouched).
5. Call `finalizePublishedEntitySource` to write KV then advance
   `published_commit`.

When HEAD already matches published, published-only codemods still use
`syncArtifactSourceSnapshot` so HEAD and published stay aligned.
`syncPublishedSourceSnapshotOnly` requires `expectedPublishedCommit` and refuses
when `published_commit` moved (concurrent owner publish). On a non-fast-forward
`kody-published` push it re-reads `published_commit`: still equal → force-push
(recover leftover tips after a push that never finalized); moved → refuse.
Revert chooses the lane from tip state: if HEAD still equals the apply
`afterCommit`, restore via `syncArtifactSourceSnapshot`; otherwise restore via
published-only (no HEAD match required; default-branch tip is not moved).

### Safety rails

- **`skipped_unpublished`** — packages with no published commit are skipped.
- **`skipped_drift`** — when Artifacts default-branch HEAD does not match
  `entity_sources.published_commit`, the engine skips and never overwrites
  **unless** the codemod opts into `applyMode: 'published-only'` (see
  [Drift and applyMode](#drift-and-applymode)). Apply re-checks drift after
  transform gates pass and before KV snapshot / publish. Revert for
  `head-and-published` compares HEAD to the prior apply item's
  **`afterCommit`**; `published-only` revert compares `published_commit` instead
  and never moves default-branch HEAD.
- **Apply snapshots** — before publish, apply writes the pre-codemod published
  tree to `BUNDLE_ARTIFACTS_KV` at `package-codemod-revert:{userId}:{itemId}`
  with a **90-day TTL** and stores that key on the ledger item as
  `revert_snapshot_key`.
- **Check gate** — apply and dry-run both require the transformed tree to pass
  `runRepoChecks` without regressions versus the original tree.

### Item statuses

Each per-package row in a run records one of:

`detected`, `clean`, `dry_run_ok`, `dry_run_new_failures`, `needs_manual`,
`skipped_drift`, `skipped_unpublished`, `skipped_opted_out`, `applied`,
`proposed`, `declined`, `reverted`, `failed`.

## Ledger

Every run and per-package item is stored in D1 (tables defined in
`packages/worker/migrations/0001-squashed-init.sql`). Pagination cursors live on
step responses, not in the ledger tables.

**`package_codemod_runs`:** `id`, `codemod_id`, `mode`, `scope_user_id` (`NULL`
for fleet runs), `initiated_by_user_id`, `filters_json`, `status` (`running` |
`completed` | `failed` | `abandoned`), `revert_of_run_id`, `created_at`,
`updated_at`.

**`package_codemod_run_items`:** `id`, `run_id`, `user_id`, `package_id`,
`kody_id`, `status`, `before_commit`, `after_commit`, `proposed_commit` (the
`kody/codemod-<id>` branch commit), `changed_paths_json`, `findings_json`,
`check_summary_json`, `error`, `revert_snapshot_key`, `owner_detail_json`,
`created_at`, `updated_at`.

Ledger writes **bound** large text columns (`error`, `check_summary_json`,
`findings_json`, `changed_paths_json`) to restorable UTF-8 byte limits; findings
cap at 50 entries and changed paths at 200, with truncation notices when
overflowing.

The ledger makes runs **resumable** (page forward with `nextCursor`),
**auditable**, and **revertible** (revert reads KV snapshots keyed by
`revert_snapshot_key`). Revert is only possible while the KV snapshot remains
(90-day TTL). All rows are scoped by the owning user's saved package identity;
cross-user reads are a bug.

## Operator surfaces

### Admin UI

`/admin/codemods` supports fleet **scan**, **dry-run**, **apply**, and
**revert** for a selected codemod. Filters include `userIds`, `packageIds`, and
`limit` so operators can canary a subset before a full fleet apply.

### User-owned packages

Users transforming **their own** packages use the
[`@kentcdodds/codemod-runner`](https://kody.codes/community/b06c0f98-865a-4379-adb0-d0fb2cdda14f)
public package (same `detect`/`transform` contract, dry-run-before-apply, and
revert snapshots). The built-in engine stays reserved for platform-authored
fleet transforms; see
[What codemods are and are not](#what-codemods-are-and-are-not).

### MCP — fleet (`admin` domain)

Admin-gated operator fleet runs:

- `adminPackageCodemodScan`
- `adminPackageCodemodDryRun`
- `adminPackageCodemodApply`
- `adminPackageCodemodRevert`
- `adminPackageCodemodOwnerNotice` (see [Owner notice](#owner-notice))
- `adminPackageAppHostMigrationOwnerNotice` (see
  [Package app host migration notice](#package-app-host-migration-notice))
- `adminPackageAppCapabilityMigrationReport` (counts for a
  [`0018-declare-package-app-capabilities`](./package-codemod-catalog.md#0018-declare-package-app-capabilities)
  run)
- `adminPackageCodemodKodyCommitReport` (counts of packages codemods wrote to
  before the parent fix)
- `adminPackageHistoryRepair` (dry run by default; `apply: true` publishes one
  repair merge per package that reconnects history a pre-fix parentless codemod
  commit cut, recorded as a `history-repair` ledger run; see
  [Community packages](./community-packages.md))

Their `filters` take `userIds`, `packageIds`, `excludePackageIds`, and `scope`.
`excludePackageIds` records each listed package as `needs_manual` with a fixed
"excluded by the operator" finding instead of processing it, for packages a
fleet apply must step around. Setting `scope: 'credential-need-enforcement'`
keeps a run to packages someone other than their author may run (see
[`0013-declare-credential-needs`](./package-codemod-catalog.md#0013-declare-credential-needs)).
Reverts ignore `scope`; they only touch items an earlier run applied.

Admin capabilities require `requiredRole: 'admin'` and follow the RBAC boundary
in [Authorization](./architecture/authorization.md).

## Rollout doctrine

Platform package API changes that break existing user source follow this
sequence (formalizing existing practice):

1. **Land the platform change** with deprecation shims and warnings so old
   patterns still publish.
2. **Fleet scan** — run codemod `detect` across packages; review findings and
   `needs_manual` volume.
3. **Fleet dry-run** — review diffs and dry-run reports; fix codemod gaps before
   apply.
4. **Canary apply** — use admin filters (`userIds` / `packageIds`) for a small
   cohort; monitor checks, projections, and subscriber notifiers.
5. **Fleet apply** — page through the full population.
6. **Owner notice** — before a gateway, credential, or other runtime rule starts
   refusing what affected packages still do, email each affected owner what
   breaks, when, and how to fix it. See [Owner notice](#owner-notice). Required
   whenever a scan finds packages a codemod cannot fix (for example
   `needs_manual` findings).
7. **Land enforcement** — add or tighten publish-time lint/checks so **new**
   publishes cannot use the deprecated pattern, and turn on the runtime rule.

Skipping dry-run or canary apply risks mass check failures; skipping step 6
breaks packages with no warning; skipping step 7 allows new packages to
reintroduce debt. After enforcement lands, drop the deprecation shims when no
remaining packages need them — or open a GitHub issue if that drop must wait.
See [Cleanup after migrations](./cleanup-after-migrations.md).

### Owner notice

`adminPackageCodemodOwnerNotice` emails the owners of every package a scan run
flagged. Run a fresh scan after fleet apply, so owners whose packages the
codemod already fixed are not warned, and pass that scan's `runId`. Dry-run,
apply, and revert runs are refused, and a scan still running can be previewed
but not sent. Also pass a stable `noticeId` (for example
`2026-10-body-placeholders`), a `subject`, `whatBreaks`, `howToFix`,
`effectiveAt` (when the rule takes effect, in words), and optionally
`findingMessages` (exact finding messages to include; omit for every finding in
the run).

- **Dry run by default.** `dryRun` defaults to `true`. It lists each owner with
  their flagged packages and a status, and renders a preview of the first email.
  Review the preview before sending with `dryRun: false`.
- **Recipients.** Every `owner` of the owning org with a verified email. A
  personal org with no membership rows goes to the user whose id is the org id.
  Owners with no verified address report `no_recipients`.
- **Once per notice and recipient.** A KV claim
  (`package-owner-notice:v1:<noticeId>:<ownerId>:<userId>`, 180 days) is written
  after each successful send. A re-run skips delivered recipients
  (`already_sent` once all are reached) and retries the rest (`send_failed`
  until then). `claim_failed` means the email went out but its claim did not
  save, so a re-run may send it again. KV has no atomic claim, so run one notice
  from one place at a time.
- **Content.** The email names up to 25 affected packages with a link to each
  and its findings, then the fix. Never put secret values, internal hostnames,
  or other owners' data in `whatBreaks` or `howToFix`.
- **Paging.** Owners are processed in id order, `limit` (default 20, max 50) per
  call. Pass `nextCursor` back until it is `null`. A scan with more than 10,000
  items is refused; filter the scan first.

### Package app host migration notice

`adminPackageAppHostMigrationOwnerNotice` is the owner email for the move from
`{user}.kody.run/{app}` to `{app}--{user}.kody.run`. It reads a scan run of
`0019-detect-package-app-host-migration` and uses the same recipients, claims,
and paging as the owner notice above. The wording is approved text that lives in
`host-migration-owner-notice.ts` and `host-migration-agent-prompt.ts`; the
caller passes only `noticeId`, `kind` (`announce` or `reminder`, each with its
own `noticeId`), `cutoverDate`, and `reminderDate`.

- **Who is emailed.** Owners with at least one app that stores data in the
  browser (localStorage, IndexedDB, Cache Storage, a service worker) or has code
  tied to the old address (hardcoded mount path, build-time base, cookie Path or
  Domain, origin check, web app manifest). The email lists those apps with old
  and new address.
- **Outside requests.** A recipient's apps with a List-Unsubscribe header, an
  OAuth callback, or a webhook receiver are named in an extra paragraph. A
  webhook receiver is not counted when the package declares `kody.webhooks`.
  Owners whose apps only have outside-request findings are not emailed; the dry
  run reports them as `totals.outsideOnly`.
- **Dry run.** `dryRun` defaults to `true` and returns `totals` (owners and apps
  per category, over the whole run), the owners on this page, and a preview of
  the first email. `totals.recipients.apps` counts every app the emails name,
  including an emailed owner's apps that only have outside-request findings, so
  it equals the sum of the owners' `apps` arrays over the whole run.
- **Reminder.** The [scheduled reminder](#scheduled-host-migration-reminder)
  emails owners whose apps still need attention after a fresh fleet scan.
- **Prompt.** One copy per email. With one listed app `{app}` is filled in; with
  several the owner replaces `{app}` per app.

### Scheduled host migration reminder

The `package_app_host_migration_reminder` lane starts a fresh scan on December
3, 2026 at 00:00 UTC. It starts sending at 15:00 UTC or later, once the scan is
complete. The lane requires `PACKAGE_APP_HOST_MIGRATION_REMINDER_ENABLED=true`
and stops on December 10 at 00:00 UTC.

The
[runner](../../packages/worker/src/package-codemods/host-migration-reminder.ts)
uses notice kind `reminder` and ID `host-migration-reminder`. It stores progress
in KV under `package-app-host-migration-reminder:v1`; set `done: true` there
before the scan starts to cancel the notice. After a send failure, the runner
retries on a later tick. A failed recipient claim write ends the run instead of
retrying, as covered by the
[reminder tests](../../packages/worker/src/package-codemods/host-migration-reminder.node.test.ts).

## Revert

Apply persists the pre-codemod published tree to KV (`revert_snapshot_key`,
90-day TTL) before republishing the transformed tree. **Revert** mode creates a
new run with `revert_of_run_id` pointing at the prior apply run, pages through
source items with status `applied`, loads each KV snapshot, and republishes with
commit message `revert codemod(<id>)` — via `syncArtifactSourceSnapshot` for
`head-and-published`, or `syncPublishedSourceSnapshotOnly` for `published-only`.
On success it marks the **source apply item** `reverted`, refreshes projections,
and dispatches `package.codemod.reverted`.

For `head-and-published`, revert requires default-branch HEAD to still equal the
source item's `afterCommit`. For `published-only`, revert requires
`published_commit` to still equal `afterCommit` (or, for locked non-promoted
applies, still equal `beforeCommit`) and does not move HEAD. Missing or expired
KV snapshots fail the revert item. Revert does not restore Artifacts
working-copy edits made after apply.

Runs are single-pass in every mode: items that fail or are drift-skipped are
recorded on the run but not retried within it. Because failed or skipped source
items keep their `applied` status, retrying is starting a **new** revert run
against the same apply run — it picks up exactly the items that were not
reverted.

Steps do not take a per-package lock. Publishes serialize in the repo session
Durable Object and transforms are deterministic, so overlapping steps of the
**same** codemod are benign, but do not fleet-apply two **different** codemods
concurrently — the second may transform stale published source.

## Subscription events

After each successful **apply** or **revert**, the host dispatches
`package.codemod.applied` or `package.codemod.reverted` to packages saved by the
**owning user** that declare the topic — the same delivery pattern as
`run.error.recorded`. Payload shape and handler guidance live in
[Package subscriptions](../guides/package-subscriptions.md).

## Related

- [Packages and manifests](./packages-and-manifests.md)
- [Adding capabilities](./adding-capabilities.md) — MCP capability registration
- [Package subscriptions](../guides/package-subscriptions.md) — event payloads
- [Data storage](./architecture/data-storage.md) — published source and KV
