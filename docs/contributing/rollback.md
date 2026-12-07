# Production rollback

Runbook for a bad production deploy. Wrong D1 or Durable Object **data** is
[disaster recovery](./disaster-recovery.md) instead.

- Five interdependent scripts: `kody-production`, `kody-platform`,
  `kody-runtime`, `kody-jobs`, `kody-highlight`. Origin owns **zero** Durable
  Object classes
  ([ADR 0034](./decisions/0034-origin-owns-no-durable-objects.md)) and binds
  platform and runtime classes cross-script. D1 migrations are forward-only.
  "Revert the commit and let deploy.yml run" is not the fast path.
- `deploy.yml` runs jobs, highlight, `APP_DB` / `AUDIT_DB` migrations, the
  candidate gate, then promotes platform, runtime, and origin, followed by
  health checks and origin-only execute smoke inside one 60-minute `deploy` job.
  Group `deploy-production` queues with `cancel-in-progress: false` and
  `queue: max`, serializing pending runs without replacing them.
- **Never cancel a Deploy run**, queued or running: a mid-sequence cancel leaves
  new schema with old code or mismatched DO bindings. Wait, then roll back from
  the resulting live versions, after you
  [freeze the deploy queue](#freeze-the-deploy-queue).

## 1. Decide fast

Find the **bad SHA** (Actions deploy, Sentry release, or `commitSha` / `commit`
on health). Path A is version rollback; Path B is a forward fix.

| Symptom                                                         | First action                                                                                                                                                                                                      |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Origin `/health` failing; platform and runtime health ok        | Origin. UI-only deploys skip platform, runtime and jobs, so Path A on `kody-production` after the safety checks.                                                                                                  |
| One of platform / runtime / jobs / highlight failing; others ok | Path A on that `--name` only for a [known-compatible tuple](#callee-only-rollback) (origin health does not prove `RUNTIME_WORKER`, `JOBS`, `HIGHLIGHT` or cross-script DO contracts); else roll the product trio. |
| All product workers failing or mixed SHAs                       | Coordinated Path A in [rollback order](#rollback-order) after the safety checks; any failed check means Path B.                                                                                                   |
| `POST /__maintenance/execute-smoke` failing; `/health` ok       | Origin `KodyFetchGateway` only (`scope: "origin-only"`; not MCP `execute`, which is on `kody-platform`). Path A origin if it started with this deploy and is safe; else Path B.                                   |
| Sentry errors after deploy; health green                        | Confirm Sentry SHA equals `/health`. UI errors: Path A origin. MCP, mailbox or package-runtime: include platform and/or runtime. A D1 or DO migration in the SHA: Path B.                                         |
| Bad UI only; APIs and MCP fine                                  | Path A on `kody-production` once the SHA has no D1 or DO migration.                                                                                                                                               |

Verify (expect `ok` / `status: "ok"` and the intended SHA):

```sh
npm run control-kody -- health --origin https://kody.codes --sha <sha>
```

```sh
curl --fail --silent --show-error --header "Accept: application/json" \
  https://kody.run/__runtime/health
```

Platform has no public hostname: use the `kody-platform` workers.dev URL from
the last successful deploy log (or
`npx wrangler deployments status --name kody-platform`).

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

`npm run test:mcp` is local only; production has no platform execute smoke.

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
([runbook](./architecture/jobs-worker-migration-runbook.md)) and
`/admin/insights`.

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
`wrangler versions upload --tag gh-<run_id>-<attempt> --message <message>`,
`wrangler versions deploy <version-id>@100%`, then `wrangler triggers deploy`
([split deploy](#ci-only-production-deploys)). For `kody-platform`,
`kody-runtime`, and `kody-production`, `--message` is `release-sha256:<digest>`
(`tools/ci/worker-release-bundles.ts`); for `kody-jobs`, `--message` is `<sha>`.

### Freeze the deploy queue

Do this **before** any `wrangler rollback`. A queued Deploy still ships what
`sha-guard` accepts (`origin/main` HEAD or an older validated commit ahead of
live), and after a rollback every later `main` commit is ahead, so any finishing
`main` Validate would promote over the rollback. Waiting is the only supported
handling for queued or running Deploy and `main` Validate runs.

1. [Set the repository merge freeze](./merge-queue.md#merge-freeze). Do not land
   Path B or manually dispatch Deploy until Path A is verified or you switch to
   Path B. Run `gh workflow disable main-validate-watchdog.yml` (it
   re-dispatches Validate, which deploys); re-enable after.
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
5. Confirm nothing is queued or running before rolling back.

### Commands

From the repo root with `CLOUDFLARE_API_TOKEN` (or `npx wrangler login`) and
`CLOUDFLARE_ACCOUNT_ID`
([syntax](https://developers.cloudflare.com/workers/wrangler/commands/workers/)).
`VERSION_ID` is positional (no `--version-id`); `--message` skips prompts.

```sh
npx wrangler versions list --name <script>
npx wrangler versions view <VERSION_ID> --name <script>
npx wrangler rollback [<VERSION_ID>] --name <script> --message "rollback: <reason>"
```

Prefer an explicit id; omitting it takes the version before the latest.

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

Reverse of the deploy uploads:

1. `kody-production` (origin — public caller)
2. `kody-runtime`
3. `kody-platform`
4. `kody-jobs` and `kody-highlight` only if they are implicated

Origin binds platform and runtime DOs (`script_name`) plus `RUNTIME_WORKER`,
`JOBS` and `HIGHLIGHT`. The failure mode is a new caller calling an old callee.
Cross-script RPC changes keep the previous shape for one deploy, so rolling the
caller first leaves new callees serving the old caller. Re-check health after
each script.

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

3. If `npx wrangler deployments status --name kody-production` equals that run's
   origin version, rolling callees to that run's ids is in contract. Otherwise,
   or with no run id and tuple, roll the trio in
   [rollback order](#rollback-order).

`versions list` shows only the 10 newest (`--json` too, no paging); older ones
are in the dashboard **Deployments** tab. Check a candidate with
`npx wrangler versions view <VERSION_ID> --name <script>`.

## 3. When Path A is not safe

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
`npm run deploy-guardrails:check` (baseline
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
`AUDIT_DB` apply before origin, platform and runtime upload; `JOBS_DB` applies
earlier in the `deploy` job before `kody-jobs`.

### (c) Secrets rotated in the same window

If `COOKIE_SECRET`, `SECRET_STORE_KEY` or the OIDC signing pair rotated with or
just before the bad deploy, Path A pairs old code with new secrets, invalidating
sessions or bricking saved-secret ciphertext. Follow
[secret rotation](./secret-rotation.md) and Path B; do not confirm Wrangler's
"secrets have changed" prompt unless you intend that pairing.

## 4. Path B — forward fix via `main`

For unsafe Path A, schema or DO forward-fixes, or keeping Git and live aligned.

1. Open a revert or fix PR against `main`.
2. ✅ Validate must pass on the `main` push (the `npm run validate` gate; jobs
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

Timeouts: `deploy` job 60 minutes (covering jobs, highlight, migrations,
candidate gate, and the product trio); optional worker jobs (status, API, API
docs, backup control plane) 8 minutes each. Wall time is one Validate plus one
Deploy. To put a known-good commit live, make it `main` HEAD (revert or fix),
wait for Validate, then let Deploy run or dispatch it.

## 5. After any rollback

1. Re-run the [verification commands](#1-decide-fast) for the restored SHA, with
   execute smoke if origin moved and the
   [MCP execute, jobs, and highlight checks](#mcp-execute-jobs-and-highlight) if
   those moved.
2. Check `/admin/insights` error and delivery charts.
3. Sentry events should attach to the restored `APP_COMMIT_SHA` (source maps
   upload under it; equals `/health` `commitSha`).
4. Post a **manual** Discord note (`kody:@kentcdodds/discord/send-shipped-pr` is
   for merged PRs; no rollback equivalent).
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
npx wrangler versions list --name kody-production
npx wrangler versions list --name kody-platform
npx wrangler versions list --name kody-runtime
npx wrangler versions list --name kody-jobs
npx wrangler versions list --name kody-highlight
```

- [ ] `npx wrangler deployments status --name <each>` matches.
- [ ] Origin:
      `npm run control-kody -- health --origin https://kody.codes --sha $(git rev-parse origin/main)`
- [ ] Runtime `https://kody.run/__runtime/health` and platform
      `/__platform/health` on workers.dev.
- [ ] You can locate `CAPABILITY_REINDEX_SECRET` without pasting it anywhere.
- [ ] The last deploy is Path A safe: no DO migration, non-additive D1 migration
      or secret rotation.

## Approved production Worker operations

Deploy gates promotion of `kody-platform`, `kody-runtime`, and `kody-production`
on verified Validate bundles (`tools/ci/worker-release-bundles.ts`) and live
package probes. On two consecutive live probe failures, Deploy sets
`refs/heads/deploy-state/merge-freeze` and re-promotes changed workers to the
versions read at the start of the run. For an operator-triggered tuple rollback
from `refs/heads/deploy-state/production`, dispatch **Approved production Worker
operation** (`.github/workflows/production-worker-operations.yml`) on `main`
with both `operation` and `confirmation` set to `rollback`.

Detailed procedures live in
[Production deploy operations](./production-deploy-operations.md):

- [Candidate gate and release rehearsal](./production-deploy-operations.md#candidate-gate-and-release-rehearsal)
- [Provisioning deploy probe credentials](./production-deploy-operations.md#provisioning-deploy-probe-credentials)
  (`tools/ci/provision-deploy-probe-oauth.ts`)
- [Production reconciliation and drift audit](./production-deploy-operations.md#production-reconciliation-and-drift-audit)
  (`tools/ci/reconcile-inputs.ts`)
- [Approved Worker operations and release ledger](./production-deploy-operations.md#approved-worker-operations-and-release-ledger)
  (`rollback`, `bootstrap`, `migrate-platform`, `migrate-runtime`)

## CI-only production deploys

Production Workers change only through `.github/workflows/deploy.yml`. Agents
and local shells never run `wrangler deploy`, `wrangler versions upload`,
`wrangler versions deploy`, `wrangler secret put`, `wrangler secret bulk` or
`wrangler versions secret bulk` against them. Read-only `versions list`,
`versions view` and `deployments status` are fine; the rollback commands above
are an incident-only exception for a human operator.

**Multi-region check:** after origin health, `tools/ci/regional-health-check.ts`
GETs `/health` from Globalping probes in Paris, London, Amsterdam, Frankfurt,
Madrid, Chicago and Ashburn for ~150 s, failing when two or more probes get a
Cloudflare 503 or `error code: 1105`, or any serves another commit (Globalping
outages only warn). It does not remediate: **re-run the failed deploy job**; the
new attempt's tag uploads a fresh version of the same build (this cleared the
2026-11-20 Western Europe 1105 outage). If that fails too, choose Path A or B.

**Split deploy** (`tools/ci/split-worker-deploy.ts`,
`tools/ci/worker-orphan-check.ts`) exists because an uploaded but undeployed
newest version makes classic `wrangler secret bulk` fail with 10215 on every
later deploy.

- `KODY_SPLIT_DEPLOY_TAG=gh-<run_id>-<attempt>`; upload with
  `wrangler versions upload --tag <tag> --message <message>`, then deploy that
  id `@100%` (`release-sha256:<digest>` for the release trio via
  `tools/ci/worker-release-bundles.ts`; `<sha>` for `kody-jobs` via
  `KODY_SPLIT_DEPLOY_MESSAGE`). Transient failures
  (`tools/ci/retry-classifiers.ts`, such as 10013) retry the same id, never a
  second upload; outer retries reuse the tagged version.
- `wrangler triggers deploy` applies routes, custom domains, crons, queue
  consumers and workflows (`promoteWorkerVersion` skips it when restoring an
  already-live version on rollback).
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

- [Production deploy operations](./production-deploy-operations.md)
- [Architecture — production worker fleet](./architecture/index.md#production-worker-fleet)
- [Platform worker migration runbook](./architecture/platform-worker-migration-runbook.md)
- [Runtime worker migration runbook](./architecture/runtime-worker-migration-runbook.md)
- [Jobs worker migration runbook](./architecture/jobs-worker-migration-runbook.md)
- [Disaster recovery](./disaster-recovery.md)
- [Secret rotation](./secret-rotation.md)
- [Authoring D1 migrations](./setup/migrations.md)
- [control-kody](./control-kody.md)
