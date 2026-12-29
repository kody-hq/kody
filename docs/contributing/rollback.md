# Production rollback

Runbook for a bad production deploy. Wrong D1 or Durable Object **data** is
[disaster recovery](./disaster-recovery.md) instead.

## DR dashboard rollback

Freeze releases and check the application-specific compatibility requirements
below. Open [DR](https://kody-dr.kentcdodds.com) through Access and select
**Review Worker rollback**. Check all eight live version IDs, the proposed older
verified release and the ordered changes. **Confirm Worker rollback** rechecks
Cloudflare and the signed DR ledger. The review expires in ten minutes. Each
deployment promotes one version to 100% and verifies it. This works without the
production origin or GitHub.

The order is kody-production, kody-runtime, kody-platform, kody-jobs,
kody-highlight, kody-push-queue, kody-package-app-front and kody-app-state. Skip
unchanged versions. Only when the front serves the wildcard does it move
immediately after origin. Its target must be recorded with the target runtime.
The current runtime must also have served with that target front or passed its
service-binding probe before the newer front deployed. A failure after switching
the front leaves this verified pairing. Reopen the review, check the remaining
changes and confirm again. An unknown mix, partial traffic split, missing proof,
unfinished release, lifecycle change, secret rotation or unverified D1 change
stops the operation. Use Path B if blocked.

Check health and the affected surfaces after promotion. Worker versions restore
code, bindings and variables. The button leaves routes, kody-status, preview and
utility Workers, D1, KV, R2 and Durable Object data alone. Use the separate
[confirmed data restore](./disaster-recovery/restore.md) only for data loss.

### Enable recording after review

Provision a production Workers Scripts edit and package zone Workers Routes read
token as DR secret `DR_WORKER_TOKEN`. Set `PACKAGE_APP_ZONE_ID` on DR. Use a
fresh high-entropy `DR_LEDGER_KEY` in both DR and the production CI environment,
and set `DR_BACKUP_ACCOUNT_ID` in CI. Mint an R2 S3 credential with Object Read
& Write restricted to the single bucket `kody-production-backups`. Save its
access key ID and secret access key in production CI as
`DR_LEDGER_ACCESS_KEY_ID` and `DR_LEDGER_SECRET_ACCESS_KEY`. Deploy uses signed
S3 PutObject requests. DR reads through its existing R2 binding. Revoke the old
account-wide ledger token after switching credentials. Enable the production
variable `DR_WORKER_LEDGER=true` only once the eight scripts and secret sync
state exist.

Deploy writes signed records under `dr-worker-releases/v1/` before production
changes and after the verified release including the front. A failed write fails
Deploy. A failed optional front probe withholds compatibility proof. The
dashboard needs two distinct successful releases within the latest 32 entries.
Each completed record must match the start of the same deploy attempt. Jobs,
highlight and push-only releases verify the three product versions against the
latest production tuple. The dashboard checks browser visit support on the exact
target origin before switching. It compares Cloudflare migration tags, secret
sync revisions and front secret fingerprints, and hashes all migration SQL
except simple additive tables and indexes. Keep all changes in CI. Out-of-band
schema or secret edits invalidate this evidence. The approved GitHub rollback
operation continues using its own three-Worker ledger.

## Incident triage

1. [Identify the bad SHA and affected Workers](#1-decide-fast). If Deploy
   attempted [automatic recovery](#ci-only-production-deploys), check whether it
   restored service before rolling back manually. If it restored an origin
   without device notification recovery, check
   [OAuth delivery](#oauth-delivery-and-scope-reports) immediately, even if
   health is green. Check [saved MCP permissions](#saved-mcp-permissions) for a
   platform rollback or automatic recovery.
2. Use
   [Path A: version rollback](#2-path-a--cloudflare-version-rollback-minutes) if
   the live schema, bindings, and secrets are compatible with the rollback
   versions. [Freeze the deploy queue](#freeze-the-deploy-queue) and wait for
   queued or running Deploy runs to finish. Do not cancel them. If the origin
   would change, [check its exact target version](#check-the-target-origin)
   before restoring any Worker. If you can't verify it, use Path B.
3. If [Path A is unsafe](#3-when-path-a-is-not-safe), use
   [Path B: forward fix](#4-path-b--forward-fix-via-main).

## 1. Decide fast

Find the **bad SHA** (Actions deploy, Sentry release, or `commitSha` / `commit`
on health). Path A is version rollback; Path B is a forward fix.

| Symptom                                                         | First action                                                                                                                                                                                  |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Origin `/health` failing; platform and runtime health ok        | Origin. UI-only deploys skip platform, runtime and jobs, so Path A on `kody-production` after the safety checks.                                                                              |
| One of platform / runtime / jobs / highlight failing; others ok | Restore that Worker alone only for a [known-compatible tuple](#callee-only-rollback). Otherwise [check the target origin](#check-the-target-origin) for a coordinated rollback or use Path B. |
| All product workers failing or mixed SHAs                       | Coordinated Path A in [rollback order](#rollback-order) after the safety checks; any failed check means Path B.                                                                               |
| `POST /__maintenance/execute-smoke` failing; `/health` ok       | Origin `KodyFetchGateway` only (`scope: "origin-only"`; not MCP `execute`, which is on `kody-platform`). Path A origin if it started with this deploy and is safe; else Path B.               |
| Sentry errors after deploy; health green                        | Confirm Sentry SHA equals `/health`. UI errors: Path A origin. MCP, mailbox or package-runtime: include platform and/or runtime. A D1 or DO migration in the SHA: Path B.                     |
| Bad UI only; APIs and MCP fine                                  | Check migrations and the [target origin](#check-the-target-origin). Use [Path B](#g-the-target-predates-account-visits) to revert the viewer if the target predates account visits.           |

Verify (expect `ok` / `status: "ok"` and the intended SHA):

```sh
pnpm run control-kody health --origin https://kody.codes --sha <sha>
```

```sh
curl --fail --silent --show-error --header "Accept: application/json" \
  https://kody.run/__runtime/health
```

Platform has no public hostname: use the `kody-platform` workers.dev URL from
the last successful deploy log (or
`pnpm exec wrangler deployments status --name kody-platform`).

```sh
# Replace PLATFORM_WORKERS_DEV with that host, no trailing slash.
curl --fail --silent --show-error --header "Accept: application/json" \
  "${PLATFORM_WORKERS_DEV}/__platform/health"
```

Execute smoke (origin-only; bearer is GitHub secret `CAPABILITY_REINDEX_SECRET`,
never on argv; `control-kody -- request` cannot send it; `-H @-` reads the
header from stdin since the endpoint has no body):

```sh
printf 'Authorization: Bearer %s\n' "$CAPABILITY_REINDEX_SECRET" | \
  curl --silent --show-error --location --max-time 30 \
  -X POST \
  -H @- \
  -H "Accept: application/json" \
  https://kody.codes/__maintenance/execute-smoke
```

Pass is `ok: true`, `result: 42`, `scope: "origin-only"`. Jobs and highlight
health come from workers.dev `/health` in the deploy log (`ok` plus `commit`).
[status.kody.build](https://status.kody.build) probes origin, runtime health,
MCP OAuth challenge and jobs.

### MCP execute, jobs, and highlight

`pnpm run test:mcp` is local only; production has no platform execute smoke.

**After a platform or runtime rollback**, all must pass:

- `GET /__platform/health` on workers.dev and
  `GET https://kody.run/__runtime/health` (`status: "ok"`, intended
  `commitSha`).
- An authenticated MCP `execute` from your own connected host
  ([connect](../use/connect-your-agent.md), `https://kody.codes/mcp`,
  [module shape](../use/execute.md#shape-of-the-code)) returning `ok: true`,
  `result: 42`. This exercises platform's `MCP` DO, `KodyFetchGateway` and
  runtime; the origin smoke is no substitute.

```ts
export default async function main() {
	return 42
}
```

**After a jobs rollback:** a due job runs end-to-end (`JobManager` alarm →
`HOST.runDueJobsForUser` → run on `/@<slug>/-/activity`; five-minute cron, or
`jobRunNow`), plus `/@<slug>/-/jobs`, MCP `jobs_*` on `JOBS_DB`
([runbook](./architecture/jobs-worker-migration-runbook.md)) and the
[dashboard check](#5-after-any-rollback) below.

**After a highlight rollback:** a code page (for example
`https://kody.codes/docs/how-kody-works`) must return a `Server-Timing`
`highlight` phase with `desc` `hit`, `worker` or `miss`
([page timing](./architecture/request-lifecycle.md#page-server-timing));
`fallback` (binding failed or missing) fails. `worker` vs `miss` comes from
`x-kody-highlight-cache`.

## 2. Path A — Cloudflare version rollback (minutes)

[Rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
deploys a stored version (one of the last 100) at 100%. Production deploys are
single-version:
`wrangler versions upload --tag gh-<run_id>-<attempt> --message <sha>`,
`wrangler versions deploy <version-id>@100%`, then `wrangler triggers deploy`
([split deploy](#ci-only-production-deploys)).

### Freeze the deploy queue

Do this **before** any `wrangler rollback`. A queued Deploy still ships what
`sha-guard` accepts (`origin/main` HEAD or an older validated commit ahead of
live), and after a rollback every later `main` commit is ahead, so any finishing
`main` Validate would promote over the rollback. Waiting is the only supported
handling for queued or running Deploy and `main` Validate runs.

1. [Set the repository production freeze](#production-freeze). Do not land Path
   B or manually dispatch Deploy until Path A is verified or you switch to Path
   B. Run `gh workflow disable main-validate-watchdog.yml` (it re-dispatches
   Validate, which deploys); re-enable after.
2. Inspect:

```sh
gh run list --workflow=deploy.yml --limit 5
gh run list --workflow=validate.yml --branch main --limit 5
```

3. If anything is queued or in progress, wait for it and the Deploy it queues,
   then re-check health and safety and roll back from the new live versions (or
   abort Path A if it landed a DO, D1 or secrets change).
4. **Do not cancel**: `gh run cancel` races the run leaving `queued` and can
   land after jobs or highlight go live or a D1 migration applies.
5. Confirm nothing is queued or running before rolling back. Check
   [OAuth delivery and scope reports](#oauth-delivery-and-scope-reports) before
   switching to Workers without those capabilities. Verify the
   [MCP permission checks](#saved-mcp-permissions) before rolling platform.

### Commands

From the repo root with `CLOUDFLARE_API_TOKEN` (or `pnpm exec wrangler login`)
and `CLOUDFLARE_ACCOUNT_ID`
([syntax](https://developers.cloudflare.com/workers/wrangler/commands/workers/)).
`VERSION_ID` is positional (no `--version-id`); `--message` skips prompts.

```sh
pnpm exec wrangler versions list --name <script>
pnpm exec wrangler versions view <VERSION_ID> --name <script>
```

### Check the target origin

If the plan changes `kody-production`, verify the exact target version **before
restoring any Worker**. This applies to an origin-only rollback and to a
coordinated rollback. Direct Wrangler commands leave this check to you.

From the repo root, run this read-only check in Bash with `jq` installed.
Replace the placeholder with the target origin version ID. The check verifies
the returned ID and the same `APP_BROWSER_VISITS=1` binding as the
[approved rollback](../../tools/ci/production-worker-ledger.ts).

```bash
set -o pipefail
ORIGIN_VERSION_ID='replace-with-target-origin-version-id'
pnpm exec wrangler versions view "$ORIGIN_VERSION_ID" --name kody-production --json |
  jq -e --arg id "$ORIGIN_VERSION_ID" '
    .id == $id and any(.resources.bindings[];
      .name == "APP_BROWSER_VISITS" and .type == "plain_text" and .text == "1")
  '
```

Continue only if the command succeeds and prints `true`. If the binding is
missing, the IDs differ, or you can't verify the target, **stop Path A**. Keep
the queue frozen and follow the
[account visit recovery steps](#g-the-target-predates-account-visits) for a
[forward fix through main](#4-path-b--forward-fix-via-main).

### Restore a verified version

Use the explicit version ID you checked for each Worker. If you change the
target origin, repeat the check before starting the
[rollback order](#rollback-order).

```sh
pnpm exec wrangler rollback <VERSION_ID> --name <script> --message "rollback: <reason>"
```

| Script    | `--name`          |
| --------- | ----------------- |
| Origin    | `kody-production` |
| Platform  | `kody-platform`   |
| Runtime   | `kody-runtime`    |
| Jobs      | `kody-jobs`       |
| Highlight | `kody-highlight`  |

- `--name` alone is enough: rollback reactivates a stored version and needs no
  CI-generated `wrangler-production.generated.json` files (their generators in
  `tools/ci/` only inject resource ids and pin `env.production.name`).
- **Never `--env production` without `--name`**: Wrangler suffixes `-<env>`
  unless the env pins `name`, so origin (`kody`) hits `kody-production` but
  platform would hit `kody-platform-production`.
- Avoid `node ./wrangler-env.ts rollback …`, which injects `--env production`.

### What a rollback restores

A version is **code, bindings and vars** (including `APP_COMMIT_SHA`, so
`/health` changes). Resource **data** (D1, KV, R2, DO storage) is not rolled
back. Changed secrets trigger extra confirmation
([when Path A is not safe](#3-when-path-a-is-not-safe)). Cloudflare refuses when
a DO class lifecycle change (`exports` or legacy `migrations`) sits between live
and target, or the target binds a deleted R2 bucket, KV namespace or queue
([limits](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)).

### Rollback order

For a coordinated rollback, [verify the target origin](#check-the-target-origin)
first. If you cannot verify `APP_BROWSER_VISITS=1` on that exact version, use
Path B without restoring any Worker. Otherwise restore the checked versions in
this order.

1. `kody-production` (origin — public caller)
2. `kody-runtime`
3. `kody-platform`
4. `kody-jobs` and `kody-highlight` only if they are implicated

Origin binds platform and runtime DOs (`script_name`) plus `RUNTIME_WORKER`,
`JOBS` and `HIGHLIGHT`. The failure mode is a new caller calling an old callee.
Cross-script RPC changes keep the previous shape for one deploy, so rolling the
caller first leaves new callees serving the old caller. Re-check health after
each script.

### Saved MCP permissions

Deploy the enforcing `McpClientHub` on `kody-platform` **before** enabling a
setup path for limited servers. Record the successful production release and
platform version ID from the deploy ledger. Verify the deployed source handles
`addScopedServer` and `addToolLimitedServer`, including restoration, token
renewal, tool calls and transfer. Check that the version automatic recovery
would restore has these protections before enabling either caller.

Once a caller can create a limited connection, keep that enforcing platform
version or a verified compatible successor. An earlier hub ignores saved limits
during use and can omit them from transfers. Removing setup options or hiding a
directory entry leaves existing connections, pending approvals and staged
transfers intact. A count of directory rows cannot establish safety. If the
target lacks enforcement or compatibility is uncertain, choose
[Path B](#4-path-b--forward-fix-via-main). Keep the compatible hub in service
even when rolling back a caller.

Pause directory edits during rollback. After migration 0535, keep both directory
tables and all three transition triggers. Workers reading the original table can
still offer unchanged listings. They cannot save edits or see new choices.
Saving a replacement hides the old listing from those readers. Before resuming
edits, verify the published list and individual setup links on every serving
version. Follow
[the cleanup checks](https://github.com/kody-hq/kody/issues/7035) before
retiring the original table.

Pause transfers during mixed versions. A current destination refuses an older
export without an explicit declaration of both limits. Retry with compatible
hubs after checking the [transfer journal](#staged-org-transfers). A legacy
stage may finish only with both limits absent.

After unexpected recovery to an incompatible platform, stop new limited setup
and transfers, restore an enforcing version immediately and account for calls,
grants and ownership changes during the interval. Reconcile every affected
connection against its original limits, including any in transit. Revoke
uncertain grants at the provider and reconnect with the intended permissions
before resuming use. Check an allowed and a denied tool with a test connection.

### Staged org transfers

Stop requesting org-transfer applies through `adminCredentialTransfer`,
`adminOrgResourceTransfer`, and `adminPackageTransfer`. There is no
apply-specific kill switch; this is an operator pause, not an enforcement
boundary. If it is insufficient, use a forward fix that refuses new applies at
admission. Keep the Workflow binding, publication readers, status checks, and
the `repo_session_cleanup` scheduled lane running. Account for every in-flight
instance and its staging journal before rolling any transfer Worker. For
terminated instances, wait for the hold to expire, then check that the journal
is aborted and cleaned. Do not probe target storage before collecting janitor
evidence; a read can finish an expired hold itself.

Record the version IDs from the last successful Deploy for origin, platform,
runtime, and jobs. Check that this tuple handles the live StorageRunner RPCs,
job-transfer fencing, and committed artifact publication pointers. An additive
migration alone does not make a pre-transfer tuple safe: an older reader can
miss the transfer namespace even though its SQL still works. If an apply
committed, use a forward fix to recover it. A Worker rollback does not revert
ownership, storage, or the publication pointer.

The janitor removes staging resources in batches. The Workflow can clean aborted
artifacts immediately once all artifact staging checkpoints succeed on their
first attempt. Otherwise the janitor allows a three-minute writer grace after
hold expiry and cleans on a subsequent tick. Do not delete the remaining
receipts or fences by age alone:

- Keep a terminal `org_transfer_staging` row until cleanup has completed, no
  publication pointer references it, and a delayed or restored Workflow or
  StorageRunner hold cannot still use it. Preserve committed receipts needed to
  distinguish a completed cutover from an abort.
- Keep a publication pointer until that source and commit cannot be selected by
  serving, pinned listings, export, retention, or restore. Retire the pointer
  with the artifact retention lifecycle, not the staging janitor; deleting a
  live pointer can make readers resolve old canonical artifacts.
- Keep a `job_owner_transfer_aborts` fence until a delayed forward job-owner
  write for that transfer is impossible, including across database restore.
  APP_DB cleanup alone does not establish this in JOBS_DB.

Terminal-row pruning is deferred until those conditions are enforced. Workflow
status retention is not proof that cross-Worker requests or restored state
cannot replay.

### Callee-only rollback

Rolling back only `kody-platform`, `kody-runtime`, `kody-jobs` or
`kody-highlight` is allowed only for a **known-compatible tuple**: origin,
platform and runtime (plus jobs and highlight if they moved) uploaded in the
**same** Deploy run. Green origin health does not exercise `RUNTIME_WORKER`,
`JOBS`, `HIGHLIGHT` or cross-script DO RPC. Timestamps and SHAs in
`versions list` are not proof (retries, generated configs, redeploys); the proof
is the Deploy **run id** plus the version ids it uploaded.

1. Find the run: `gh run list --workflow=deploy.yml`.
2. Read its version ids (each deploy step prints `Current Version ID: <uuid>`
   after `Uploaded <script>`; the version tag `gh-<run_id>-<attempt>` also names
   the run). Logs may redact `kody` as `***` (`Uploaded ***-platform`); prefer
   this pair over `grep -i version` noise:

   ```sh
   gh run view <id> --log | grep -E 'Uploaded |Current Version ID:'
   ```

3. If `pnpm exec wrangler deployments status --name kody-production` equals that
   run's origin version, rolling callees to that run's ids is in contract.
   Otherwise, identify a compatible release for all three Workers and
   [check its target origin](#check-the-target-origin) before following the
   [rollback order](#rollback-order). If you cannot verify the release or its
   origin, use [Path B](#4-path-b--forward-fix-via-main).

`versions list` shows only the 10 newest (`--json` too, no paging); older ones
are in the dashboard **Deployments** tab. Check a candidate with
`pnpm exec wrangler versions view <VERSION_ID> --name <script>`.

### Exact OAuth permissions

Before rolling back any Worker to a version without exact scope checks, inspect
all registrations with `adminPlatformOauthAppList`, including disabled apps and
drafts. If any registration uses `tokenOptions.requireExactScopes`, keep a
version that enforces it and preserves `refresh_rotation_uncertain` on renewal
and disconnect. Reconnects must also preserve the previous grant's warning in
the replacement audit. Use [Path B](#4-path-b--forward-fix-via-main). Older code
can ignore the setting and use a saved grant without checking it. Disabling
sign-in alone leaves existing credentials in place.

To retire the feature, disable the affected registrations, stop in-flight
sign-ins and renewals, and coordinate revocation and removal of every affected
connection with its owner. If a renewal may have rotated the token, confirm
removal in the provider's connected apps settings even after a successful
revocation request. Check previous approvals when a `credential.value_replaced`
event shows `previousGrantRevocation` as `unconfirmed`. Check with owners even
if audit delivery is pending or history has expired. Confirm there are no
remaining grants or pending callbacks before removing the setting. Check again
before rollback. Leave the additive column from
`0552-oauth-refresh-uncertainty.sql` in place.

### OAuth delivery and scope reports

An approved device poll confirms the save. Package delivery can still be
pending. Before switching origin to a version without device notification
recovery, check `APP_DB` for unacknowledged events, including leased ones. If
Deploy automatically restored such a version, run this check immediately.

```sql
SELECT count(*) AS outstanding, min(expires_at) AS first_expiry
FROM oauth_authorization_code_claims
WHERE code_hash GLOB 'device:*' AND state = 'consumed'
  AND claim_id NOT IN ('device-access', 'device-refresh');
```

**Zero alone never proves delivery, even on the first check.** Records expire
one hour after the save. An unrelated OAuth exchange can delete expired records
before the query runs. Accept zero as drained only with evidence that no pending
event expired. For example, verify that less than an hour has elapsed since a
confirmed drain and that no earlier saves were still in flight.

If expiry cannot be ruled out, record possible missed events and the affected
UTC interval. Start at the last verified drain or, if none exists, the first
deployment that could save these events. Compare subscriber state and package
run outcomes with saved connections for that interval. Reconcile gaps before a
manual rollback or immediately after automatic recovery. Restoring code cannot
replay expired events. Avoid repeating side effects that already ran.

- **Manual rollback.** Keep a compatible origin serving `JobsHost` while events
  drain. Use [Path B](#4-path-b--forward-fix-via-main) if events remain, the
  count or reconciliation is uncertain, or new saves can race the switch.
  Freezing deploys leaves sign-ins live.
- **Automatic recovery.** Record when the candidate began accepting sign-ins and
  when Deploy restored the starting versions. Include in-flight saves. If events
  remain, restore compatible recovery through CI in time to finish delivery
  before `first_expiry`. If that deadline has passed, reconcile possible misses
  while restoring delivery for unexpired events. Verify subscriber state even if
  the count later falls to zero.

Allow time for queue delays and the 15-minute wait to reclaim an interrupted
package invocation. The jobs cron schedules `oauth_purge_expired` every five
minutes. Each run attempts up to ten due records.

Preserve the D1 records and sealed sessions. A Worker without the
`integration-device-session-v2:` KV prefix cannot resume those sign-ins. Check
the saved connection before restarting. See
[device authorization](./architecture/integrations.md#connectoauth-and-authenticated-fetch).

Record the UTC window in which older Workers could refresh tokens without
recording reported scopes. Include in-flight requests. After cutover, check live
`user_integrations` rows with `token_refreshed_at` **or** `updated_at` in that
window. An interrupted refresh can save a token before it stamps
`token_refreshed_at`. A later refresh can move both timestamps but preserve the
old report if the provider omits `scope`.

If checking late, also include rows with either timestamp after cutover and no
`granted_scopes_checked_at` after the window. This can include unrelated edits.
Keep only opaque connection IDs in the incident record. Verify affected grants
with the provider or ask the owner to reconnect before relying on **Granted
scopes**.

## 3. When Path A is not safe

Before returning to a version that predates platform OAuth token options
(migration 0506), check `adminPlatformOauthAppList` for configured
`tokenOptions`, including draft and disabled registrations. If any are set or
you cannot verify the list, use Path B. Keep connection saves, renames,
refreshes and disconnects on Workers that support the policy. An older Worker
can drop the policy during a rename or delete a token without sending the
provider's revocation request. Disabling new sign-ins leaves existing
connections in use. Hand the affected slugs and their non-secret settings to the
incident owner, verify them after the forward fix and test a disposable
connection through refresh and disconnect before resuming changes.

Once a Chat room has stored an `edit` event, use Path B for any release that
predates Chat editing. Older readers ignore `message_edits` and can stall when
replay reaches the first edit. Keep the edit-aware room and website readers
together, even if you disable new edits. Verify that a fresh transcript shows
the correction and that a client catching up from before the edit receives the
next message. Preserve the ledger.

Use Path B (or disaster recovery) in these cases.

### (a) The bad deploy included a Durable Object migration

```sh
git diff <good>..<bad> -- \
  packages/worker/wrangler.jsonc \
  packages/platform-worker/wrangler.jsonc \
  packages/runtime-worker/wrangler.jsonc \
  packages/jobs-worker/wrangler.jsonc \
  tools/ci/durable-object-baseline.json \
  tools/ci/do-deletion-allowlist.json
```

Kody uses the legacy `migrations` array (not `exports`). Any new or changed
`new_classes`, `new_sqlite_classes`, `renamed_classes`, `transferred_classes` or
`deleted_classes` is a lifecycle change Cloudflare **refuses** to roll back
across. A reverse transfer or `deleted_classes` "undo" strands or destroys
objects; `transferred_classes` is one-shot
([platform](./architecture/platform-worker-migration-runbook.md),
[runtime](./architecture/runtime-worker-migration-runbook.md),
[jobs](./architecture/jobs-worker-migration-runbook.md) runbooks).
`pnpm run deploy-guardrails:check` (baseline
`tools/ci/durable-object-baseline.json`, deletions must match
`tools/ci/do-deletion-allowlist.json`, binding identity frozen) is a review
gate, not a rollback safety proof. Forward-fix; deleted objects are
[disaster recovery](./disaster-recovery.md).

### (b) The bad deploy included a D1 migration

```sh
git diff <good>..<bad> -- \
  packages/worker/migrations \
  packages/jobs-worker/migrations \
  tools/migration-ledger
```

Migrations and the ledger are append-only (`tools/check-migrations.ts`), and D1
has no down-migrations
([D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)).
Old code is compatible **only** with additive SQL (new table, nullable or
defaulted column, index) it ignores. `DROP TABLE`, `DROP COLUMN`, renames,
tighter CHECK or NOT NULL without default are not: ship a forward-fix migration
(Path B). Time Travel (30-day in-place restore,
[docs](https://developers.cloudflare.com/d1/reference/time-travel/)) is the
[disaster path](./disaster-recovery.md), never a routine rollback. `APP_DB` /
`AUDIT_DB` apply before origin, platform and runtime upload; `JOBS_DB` in
`deploy-jobs-worker` before jobs.

### (c) Secrets rotated in the same window

If `COOKIE_SECRET`, `SECRET_STORE_KEY` or the OIDC signing pair rotated with or
just before the bad deploy, Path A pairs old code with new secrets, invalidating
sessions or bricking saved-secret ciphertext. Follow
[secret rotation](./secret-rotation.md) and Path B; do not confirm Wrangler's
"secrets have changed" prompt unless you intend that pairing.

### (d) The target predates customer-code CPU billing

Once the first [CPU-aware release](./decisions/0109-bill-customer-code-cpu.md)
has written classified traces, **keep its tail, aggregation and admission
contract in every recovery release**. Use Path B for an older target, even with
identical D1 schemas. The old hourly writer treats `customer_code_cpu_ms` as
stale and can delete it. Old admission ignores this meter. Neither operation
reverses ledger entries or debit progress.

If automatic recovery already crossed this boundary, record the affected release
interval and forward-fix through CI. Verify the scheduled `usage_aggregation`
run on the restored version before relying on the stop. Compare current and
previous UTC months of classified, sample-weighted CPU with
`usage_rollups.total_cpu_ms` by billing org. Check the live month's package
attribution, wallet cursor and `credit_debit_progress` against
`credit_ledger_entries`. Confirm previously settled units were not charged
again, including after the cursor wraps. Keep ledger and progress intact.
UserMeter schema v18 adds `budget_spend_by_meter`. Older versions ignore it.
Confirm that a complete replay rebuilds the live month's member and automation
counters after recovery.

The normal recompute covers those two months only. Escalate older gaps for
reconciliation. Never estimate missing charges from elapsed time, legacy traces,
platform CPU or requests made while classification was unavailable.

### (e) The target predates multi-endpoint Key request profiles

Do not roll production back past the release containing the
[fail-closed read guard in #6534](https://github.com/kody-hq/kody/pull/6534). A
release with that guard but without multi-endpoint support refuses to use Keys
with saved `endpoints` profiles. Those Keys remain unavailable until a
compatible release is restored. Automatic post-promotion recovery can briefly
put production in this state by restoring the starting Worker versions.

The [inject write guards in #6532](https://github.com/kody-hq/kody/pull/6532)
protect unreadable profiles from unrelated writes; they do not make those
profiles usable on older releases. Once multi-endpoint support has shipped,
prefer Path B and retain the `endpoints` reader, even if no such profiles exist
when recovery starts.

### (f) The target predates exact Chat bot mentions

Once rooms can address individual bots, keep the
[ChatRoom publisher and origin dispatcher from #6700](https://github.com/kody-hq/kody/pull/6700)
or compatible versions on both Workers. Use Path B if either target predates
`recipientActors` or `has_callout`.

An empty package events queue does not prove the rooms have finished sending.
Each room keeps pending bot mentions, mixed recipient batches and marked
transcript notices in `routed_outbox`. An older publisher can drain the ordinary
outbox without touching these rows. If it consumed the alarm, the compatible
publisher schedules a retry when the room next wakes. After restoring both
Workers, open affected rooms or use an authorized `chatRead` to wake them.

Once a notice reaches the queue, an older consumer can acknowledge it without
waking the bot, deliver only the account portion of a mixed mention, or drop the
marker on a transcript. Packages filtering on `has_callout: true` then skip that
part and eligible MCP callbacks lose the callout marker. Never substitute an
account recipient for a named bot.

An older ChatRoom can also accept new captions on an open stream without
checking its selected bots. Those parts have no recorded callouts or queued
mentions. A cursor catch-up recovers the words alone. Ask the speaker to repeat
a missed request in writing before acting on it.

If automatic recovery crossed this boundary, record the affected interval.
Restore compatible Workers through CI and verify one exact mention and one
filtered transcript delivery in a test room. Eligible bots can catch up from
their last room cursor with `chatRead` and `chatStreamRead`. Restoring the
Workers does not replay acknowledged notices. Reconcile missed requests against
existing replies before taking action.

### (g) The target predates account visits

Keep the current sign-in checks when rolling back the embedded app viewer. Older
Workers check only the sign-in ID in `revoked_auth_sessions`. When a visit ends,
Kody also writes a record under that ID. An older Worker refuses the whole
sign-in, including any later visit restored from the same saved account. The
person may need to sign in again. Current Workers check the ended visit
separately and still honor a full sign-out.

The [release bundle](../../tools/ci/worker-release-bundles.ts) marks origins
that understand visits with the plain text binding `APP_BROWSER_VISITS=1`. After
an origin promotion starts,
[automatic recovery](../../tools/ci/worker-promotion.ts) can restore the
starting versions only if the previous origin has that marker. An error from the
promotion command can come after the origin began serving traffic. If the marker
is missing, Deploy attempts to freeze the queue and stops before restoring any
Worker. Verify the freeze and the live versions, then use Path B. A failure
before the origin step still allows recovery of the other Workers. The
[approved rollback](../../tools/ci/production-worker-ledger.ts) also checks the
exact target origin version before changing any Worker.

Deploy also checks the freeze before it can ship a forward fix. Once the fix is
ready, have an approved operator review the failure, verify the live versions
and confirm the queue is clear before
[lifting the freeze](./production-deploy-operations.md#production-freeze-and-release-ledger)
for Path B.

Use Path B to revert the viewer while preserving the active visit check in
`request-auth-cache.ts` and the sign-out writes in `auth-session-revocation.ts`.
Keep the columns and records from migrations 0563 through 0568, including
`requires_visit_check = 1`, the desktop grant's `source_activation_id` and the
device request's `account_browser_id`. Preserve
`revoked_account_device_browsers`, `account_device_session_links`,
`account_device_sign_out_links`, the signed browser cookies and the
[device sign-out checks](../../packages/worker/src/oauth-device/store.ts). An
older Worker can miss a code requested in another tab or a sign-in whose
response arrived after the code expired. Keep the renewal and recovery readers
in `auth-session.ts`, the saved account and revision readers in
`account-switch-cookies.ts`, and the visit check in
`desktop-package-app-session.ts`. Preserve the visit ID in
[`chat/browser-session.ts`](../../packages/worker/src/chat/browser-session.ts)
and the [Chat delivery check](../../packages/worker/src/chat/access.ts). Older
sockets without a visit ID reconnect after an account change. The shared saved
account list is still an array that older Workers can read and edit.

If an older Worker served requests during recovery, a sign-in or account switch
may have left the previous visit active. An older Worker also misses recovered
visits when someone chooses **Sign out of all accounts**. Restoring the current
Worker cannot create the missing revocations.

1. Record the affected Worker versions and the UTC interval from the first
   request served by an older version through the last. Use Path B to restore
   the compatible versions through CI.
2. Review sign-outs and account changes during that interval, including the
   accounts people switched away from. Revoke the affected sign-ins, including
   saved, recovered and device sign-ins the older Worker missed. If you cannot
   identify all affected sessions, escalate to the incident lead. Use an audited
   platform suspension for affected accounts that still need containment. A
   suspension alone doesn't revoke sessions. Before lifting it, verify
   revocation or invalidate all earlier sessions through the password reset
   process. See the
   [session and password change rules](./security.md#accepted-residual-risks-and-out-of-scope-items).
3. Verify that the old sessions are refused. With test accounts, check a switch
   before recovery and a change made during recovery. An ended visit and its
   unused desktop grant must both fail. Confirm that switching back starts a new
   visit, a delayed reply preserves saved accounts, and a full sign-out still
   holds.

## 4. Path B — forward fix via `main`

For unsafe Path A, schema or DO forward-fixes, or keeping Git and live aligned.

1. Open a revert or fix PR against `main`. Once multi-endpoint support has
   shipped, do not ship a plain revert that removes the `endpoints` reader, even
   if there are no saved profiles using it. Owners can save new profiles while
   the fix is being validated or deployed. Retain the reader so those Keys
   remain usable.
2. ✅ Validate must pass on the `main` push (the `pnpm run validate` gate; jobs
   time out at 10 to 15 minutes).
3. 🚀 Deploy runs from that Validate. Wait for Validate success on the merge SHA
   and watch the following Deploy. A Deploy enqueued by a non-success Validate
   (for example a replaced pending run) skips every job via `sha-guard`; it is
   not a failed deploy.

**`sha-guard` rules** (`tools/ci/deploy-sha-guard.ts`):

- Deploys `origin/main` HEAD, or an older validated commit whose ancestor is
  live; never a commit already live, older than live, or against an unreadable
  live SHA. `main` Validate queues one at a time.
- Requires `EXPECTED_DEPLOY_WORKFLOW_CONTRACT` from tip-of-main `deploy.yml`
  (`tools/ci/deploy-workflow-contract.ts`), so older SHAs predating a
  checkout-coupled workflow change fail fast with a redeploy message.
- Push deploys path-filter unchanged workers; optional workers (backup control
  plane, status, nx-cache) use a 15-commit lookback, so longer Validate gaps can
  leave them stale.
- `workflow_dispatch` runs only on `main` and skips when `github.sha` is not
  `origin/main` HEAD (you cannot dispatch an old SHA). On HEAD it force-deploys
  origin, platform, runtime, jobs, highlight, DR backup control plane, status
  and nx-cache.

Both event paths use the exact Worker bundles from Validate. To recover without
live Kody Execute, set `validate_run_id` to a successful main Validate run for
the dispatched commit. Deploy checks the run with its read-only Actions
permission and still verifies the exact tree and bundle digests before mutation.
Without an explicit run ID, Manual Deploy uses the production environment secret
`DEPLOY_KODY_API_TOKEN` to resolve a successful Validate run for the dispatched
main commit through `kody:@kody/github/request` and `github-kody-bot`. That
token must be allowed to execute the GitHub request package with that credential
in the kody org. If the run or tree-keyed artifact is missing or expired, deploy
stops rather than rebuilding. Re-run Validate first.

The origin uses the tested tree as its browser build ID. Keep the
`APP_COMMIT_SHA` fallback for launch paths that do not use the tested release
bundle, including direct bootstrap and local development. Remove it only after
all origin launch paths supply `APP_BUILD_SHA`.

Timeouts: production job 20 minutes, jobs and highlight 8 each; wall time is one
Validate plus one Deploy. To put a known-good commit live, make it `main` HEAD
(revert or fix), wait for Validate, then let Deploy run or dispatch it.

## 5. After any rollback

1. Re-run the [verification commands](#1-decide-fast) for the restored SHA, with
   execute smoke if origin moved and the
   [MCP execute, jobs, and highlight checks](#mcp-execute-jobs-and-highlight) if
   those moved.
2. If the platform still serves `adminInsightsGet`, check the error and delivery
   charts in [Admin insights](https://admin-insights--kody-ops.kody.run/).
   Otherwise, use Sentry for errors and the email provider's delivery logs. A
   platform-only rollback leaves the app without data. The old `/admin/insights`
   page returns only if the origin also rolls back to a version that includes
   it.
3. Sentry events should attach to the restored `APP_COMMIT_SHA` (source maps
   upload under it; equals `/health` `commitSha`).
4. Post a **manual** Discord note about the rollback. For a merged rollback PR,
   post its ship summary to the factory card as described in the
   [ship-pr skill](../../.agents/skills/ship-pr/SKILL.md).
5. Leftovers (shim, dual-write, later `deleted_classes`, extra column) get a
   `Cleanup:` issue ([cleanup](./cleanup-after-migrations.md)).
6. Data incidents (D1 apply, Time Travel, DO storage, Mailbox) get a row in the
   [evidence log](./disaster-recovery/evidence-log.md) (UTC date, lane proven).

## 6. Rehearsal

Before launch and quarterly. **Never run `wrangler rollback`** in rehearsal.

- [ ] The token has `Workers Scripts:Edit` (CI token:
      [setup manifest](./setup-manifest.md);
      [offerings](./cloudflare-offerings.md)).
- [ ] `CLOUDFLARE_ACCOUNT_ID` is the production account, not DR.
- [ ] Record each current version id:

```sh
pnpm exec wrangler versions list --name kody-production
pnpm exec wrangler versions list --name kody-platform
pnpm exec wrangler versions list --name kody-runtime
pnpm exec wrangler versions list --name kody-jobs
pnpm exec wrangler versions list --name kody-highlight
```

- [ ] `pnpm exec wrangler deployments status --name <each>` matches.
- [ ] Origin:
      `pnpm run control-kody health --origin https://kody.codes --sha $(git rev-parse origin/main)`
- [ ] Runtime `https://kody.run/__runtime/health` and platform
      `/__platform/health` on workers.dev.
- [ ] You can locate `CAPABILITY_REINDEX_SECRET` without pasting it anywhere.
- [ ] Check for DO migrations, non-additive D1 migrations and secret rotations.
      Run the [read-only origin check](#check-the-target-origin) for the
      proposed rollback version. Confirm that an unverified target sends you to
      Path B.

## Production deploy operations

The [production deploy operations runbook](./production-deploy-operations.md)
covers the candidate gate, release rehearsal, production freeze and ledger,
reconciliation, and approved Worker operations.

### Production freeze

See
[Production freeze and release ledger](./production-deploy-operations.md#production-freeze-and-release-ledger)
for the freeze ref, recovery criteria, and operator commands.

## CI-only production deploys

Production Workers change only through `.github/workflows/deploy.yml`. Agents
and local shells never run `wrangler deploy`, `wrangler versions upload`,
`wrangler versions deploy`, `wrangler secret put`, `wrangler secret bulk` or
`wrangler versions secret bulk` against them. Read-only `versions list`,
`versions view` and `deployments status` are fine; the rollback commands above
are an incident-only exception for a human operator.

The [production Worker fleet](./architecture/index.md#production-worker-fleet)
shares cross-script bindings. [Deploy](../../.github/workflows/deploy.yml)
orders jobs and highlight (parallel), then `APP_DB` / `AUDIT_DB` migrations,
platform, runtime, origin, health checks, and the origin-only execute smoke. The
production deploy concurrency group uses `cancel-in-progress: false` and
`queue: max` to queue pending runs without replacing them with newer ones. D1
migrations are forward-only.

**Multi-region check:** after origin health, `tools/ci/regional-health-check.ts`
GETs `/health` from Globalping probes in Paris, London, Amsterdam, Frankfurt,
Madrid, Chicago and Ashburn for ~150 s, failing when two or more probes get a
Cloudflare 503 or `error code: 1105`, or any serves another commit. An
inconclusive Globalping result only warns if no regional failure was detected.
After a failure, every affected probe location must report the expected commit.
If a retry cannot confirm recovery, Deploy attempts to freeze production merges
and restore compatible starting versions. Verify the freeze, live versions and
health. If promotion reached the origin and the previous origin
[predates account visits](#g-the-target-predates-account-visits), use Path B. If
the restored Workers lack device notification recovery or scope reporting, check
[OAuth delivery and scope reports](#oauth-delivery-and-scope-reports)
immediately. Verify that the restored platform enforces
[saved MCP permissions](#saved-mcp-permissions). Roll back manually only if the
target is compatible and automatic recovery did not restore service or a further
rollback is needed.

**Split deploy** (`tools/ci/split-worker-deploy.ts`,
`tools/ci/worker-orphan-check.ts`) exists because an uploaded but undeployed
newest version makes classic `wrangler secret bulk` fail with 10215 on every
later deploy.

- `KODY_SPLIT_DEPLOY_TAG=gh-<run_id>-<attempt>`; upload with
  `wrangler versions upload --tag <tag> --message <message>`, deploy that id
  `@100%`. The release trio uses `release-sha256:<digest>`; the jobs Worker uses
  the deploy SHA. Transient failures (`tools/ci/retry-classifiers.ts`, such
  as 10013) retry the same id, never a second upload; outer retries reuse the
  tagged version.
- `wrangler triggers deploy` applies routes, custom domains, crons, queue
  consumers and workflows.
- Automatic deploy stops for a pending Durable Object migration or fresh script.
  An operator must approve a separate bootstrap or migration operation. Do not
  retry without the split tag; classic `wrangler deploy` can apply a migration
  and start serving in one operation. Earlier-synced secrets carry over.
- Before secret sync and on failure, a read-only check reports newest-vs-active
  mismatches in the job summary with an error annotation.
- Failures upload `~/.config/.wrangler/logs` as `wrangler-logs-*` after
  `tools/ci/collect-wrangler-logs.ts` drops files with secrets or
  credential-shaped strings.

## Related

- [Architecture — production worker fleet](./architecture/index.md#production-worker-fleet)
- [Platform worker migration runbook](./architecture/platform-worker-migration-runbook.md)
- [Runtime worker migration runbook](./architecture/runtime-worker-migration-runbook.md)
- [Jobs worker migration runbook](./architecture/jobs-worker-migration-runbook.md)
- [Disaster recovery](./disaster-recovery.md)
- [Secret rotation](./secret-rotation.md)
- [Authoring D1 migrations](./setup/migrations.md)
- [control-kody](./control-kody.md)
