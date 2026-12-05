# Production rollback

Operator runbook for a bad production deploy of the product fleet. This is not
disaster recovery: if D1 or Durable Object **data** is wrong, use
[Disaster recovery](./disaster-recovery.md).

Production is five interdependent scripts (`kody-production`, `kody-platform`,
`kody-runtime`, `kody-jobs`, `kody-highlight`). Origin owns **zero** Durable
Object classes ([ADR 0034](./decisions/0034-origin-owns-no-durable-objects.md))
and binds platform/runtime classes cross-script. D1 migrations are forward-only.
Do not treat “revert the commit and let deploy.yml run” as the fast path.

`.github/workflows/deploy.yml` deploys **jobs** and **highlight** first
(parallel), then the production job applies `APP_DB` / `AUDIT_DB` migrations and
uploads **platform**, then **runtime**, then **origin**, then health-checks and
the origin-only execute smoke. Concurrency group `deploy-production` queues
rather than cancelling (`cancel-in-progress: false`): a mid-sequence cancel
leaves new schema with old code or mismatched Durable Object bindings. Do not
cancel a Deploy run, queued or in progress. Wait for any queued or in-progress
Deploy run to finish, then roll back from the resulting live versions.
[Freeze the deploy queue](#freeze-the-deploy-queue) before Path A. Freeze merges
so nothing new queues. GitHub keeps at most one pending run in that group and
replaces it with a newer pending run.

## 1. Decide fast

Identify the **bad SHA** (GitHub Actions deploy, Sentry release, or `commitSha`
/ `commit` on a health endpoint). Then:

| Symptom                                                                | First action                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Origin `/health` failing; platform and runtime health ok               | Treat as origin. UI-only deploys skip platform, runtime, and jobs — Path A on `kody-production` is the usual fix after the Path A safety checks.                                                                                                                                 |
| One of platform / runtime / jobs / highlight health failing; others ok | Treat as that script. Path A on that `--name` only when the [callee version is a known-compatible tuple](#callee-only-rollback). Origin health/UI do not prove `RUNTIME_WORKER`, `JOBS`, `HIGHLIGHT`, or cross-script Durable Object contracts. Otherwise roll the product trio. |
| All product workers failing or returning mixed SHAs                    | Coordinated Path A in [rollback order](#rollback-order) after the Path A safety checks. If any check fails, Path B.                                                                                                                                                              |
| `POST /__maintenance/execute-smoke` failing; `/health` ok              | Origin `KodyFetchGateway` only. The smoke is **origin-only** (`scope: "origin-only"`). It does not prove MCP `execute` (that gateway lives on `kody-platform`). Path A origin if the smoke started failing on this deploy and Path A is safe; otherwise Path B.                  |
| Elevated Sentry errors after deploy; health green                      | Confirm the Sentry release SHA matches `/health`. If the errors are website/UI, Path A origin. If they are MCP, mailbox, or package-runtime, include platform and/or runtime. If a D1 or Durable Object migration shipped with the SHA, Path B.                                  |
| Bad UI only (layout, copy, client bundle); APIs and MCP fine           | Path A on `kody-production` after confirming the SHA did not include a D1 or Durable Object migration.                                                                                                                                                                           |

Verification (expect JSON `ok` / `status: "ok"` and the SHA you intend to be
live):

```sh
npm run control-kody -- health --origin https://kody.codes --sha <sha>
```

```sh
curl --fail --silent --show-error --header "Accept: application/json" \
  https://kody.run/__runtime/health
```

Platform has no public product hostname. Curl `GET /__platform/health` on the
`kody-platform` workers.dev URL from the last successful deploy log (CI writes
that URL as the healthcheck target).
`npx wrangler deployments status --name kody-platform` shows the live version if
you need to find it.

```sh
# Replace PLATFORM_WORKERS_DEV with that host, no trailing slash.
curl --fail --silent --show-error --header "Accept: application/json" \
  "${PLATFORM_WORKERS_DEV}/__platform/health"
```

Execute smoke (origin-only; bearer is GitHub secret
`CAPABILITY_REINDEX_SECRET`). Do not put the secret on `curl`'s argv.
`npm run control-kody -- request` is session-cookie HTTP and does not send this
bearer. `curl -H @-` reads one header line from stdin (`curl --help`:
`--header <header/@file>`):

```sh
printf 'Authorization: Bearer %s\n' "$CAPABILITY_REINDEX_SECRET" | \
  curl --silent --show-error --location --max-time 30 \
  -X POST \
  -H @- \
  -H "Accept: application/json" \
  https://kody.codes/__maintenance/execute-smoke
```

The endpoint has no request body, so stdin is free for the header.

A passing body is `ok: true`, `result: 42`, `scope: "origin-only"`. That smoke
does **not** prove MCP `execute`. After a platform or runtime rollback, also
pass the [MCP execute check](#mcp-execute-jobs-and-highlight). Jobs and
highlight have no public hostname; CI healthchecks their workers.dev `/health`
from the deploy log (`ok` plus `commit`, not `commitSha`).
[status.kody.codes](https://status.kody.codes) probes origin, `kody.run` runtime
health, MCP OAuth challenge, and jobs over a service binding.

### MCP execute, jobs, and highlight

`npm run test:mcp` is the local MCP HTTP/OAuth smoke; it does not hit
production. There is no production HTTP execute-smoke on `kody-platform`.

After a **platform or runtime** rollback, all of these must pass:

- `GET /__platform/health` on the platform workers.dev host (`status: "ok"`,
  intended `commitSha`).
- `GET https://kody.run/__runtime/health` (`status: "ok"`, intended
  `commitSha`).
- An authenticated MCP `execute` from the operator's own connected host
  ([Connect your agent](../use/connect-your-agent.md); MCP URL
  `https://kody.codes/mcp`). Call `execute` with a module that default-exports a
  function returning a constant, matching the
  [execute module shape](../use/execute.md#shape-of-the-code):

```ts
export default async function main() {
	return 42
}
```

Pass: the tool result has `ok: true` and `result: 42`. That path uses
`kody-platform`'s `MCP` Durable Object and `KodyFetchGateway` plus the runtime
lane. The origin-only `/__maintenance/execute-smoke` is not a substitute.

After a **jobs** rollback: a due job runs end-to-end (`JobManager` alarm →
`HOST.runDueJobsForUser` → a run on `/@<slug>/-/activity`). The
[jobs worker migration runbook](./architecture/jobs-worker-migration-runbook.md)
also checks `/@<slug>/-/jobs` and MCP `jobs_*` listing `JOBS_DB` rows. The
five-minute cron on `kody-jobs` is the scheduler; `jobRunNow` from MCP can
trigger an existing package job immediately. Check `/admin/insights` as well.

After a **highlight** rollback: fetch a code-bearing page (guides, blog,
onboarding — for example `https://kody.codes/docs/how-kody-works`) and require
an HTTP `Server-Timing` `highlight` phase whose `desc` is `hit`, `worker`, or
`miss`
([request lifecycle](./architecture/request-lifecycle.md#page-server-timing)).
`fallback` means the `HIGHLIGHT` binding failed or is missing; that is not a
pass. Origin attributes `worker` vs `miss` from the highlight worker's
`x-kody-highlight-cache` header.

## 2. Path A — Cloudflare version rollback (minutes)

[Cloudflare rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
create a new deployment of a stored Worker version and send 100% of traffic
there. You can only roll back to one of the 100 most recently published
versions. Kody production deploys are single-version deploys (no gradual split):
the Deploy workflow runs `wrangler versions upload` with
`--tag gh-<run_id>-<attempt>` and `--message <sha>`, then
`wrangler versions deploy <version-id>@100%`, then `wrangler triggers deploy`
([split deploy](#ci-only-production-deploys)).

### Freeze the deploy queue

Do this **before** any `wrangler rollback`. A queued `workflow_run` of
`.github/workflows/deploy.yml` still deploys whatever SHA `sha-guard` accepts:
`origin/main` HEAD, or an older validated `main` commit that is ahead of the
live production SHA. After a rollback, live production is behind every later
`main` commit, so any Validate run on `main` that finishes queues a deploy that
promotes code over the rollback. Waiting is the only supported path for a queued
or in-progress Deploy or `main` Validate run.

1. Freeze merges to `main` (no squash-merges, no Path B land, no
   `workflow_dispatch` of Deploy) until Path A is verified or you switch to Path
   B. That freeze is what keeps a new Deploy from queueing. Also run
   `gh workflow disable main-validate-watchdog.yml`: it dispatches Validate on
   `main` HEAD when GitHub dropped that commit's push run, and a dispatched main
   Validate deploys like a push run. Re-enable it after the freeze.
2. Inspect queued and in-progress Deploy runs and `main` Validate runs:

```sh
gh run list --workflow=deploy.yml --limit 5
gh run list --workflow=validate.yml --branch main --limit 5
```

3. If any Deploy or `main` Validate run is **queued** or **in progress**, wait
   until it and the Deploy it queues finish. Then re-check health and Path A
   safety, and roll back from the resulting live versions (or abort Path A if
   the deploy already landed a Durable Object / D1 / secrets change that fails
   those checks).
4. Do **not** cancel a Deploy run. A status check followed by `gh run cancel`
   races the run leaving `queued`: the cancel can land after jobs or highlight
   are live, or after a D1 migration has already applied.
   `cancel-in-progress: false` exists so GitHub itself will not auto-cancel an
   in-flight deploy.
5. Confirm no Deploy or `main` Validate run is queued or in progress before you
   start wrangler rollbacks.

### Commands

From the repo root, with `CLOUDFLARE_API_TOKEN` (or `npx wrangler login`) and
`CLOUDFLARE_ACCOUNT_ID`. Syntax is from
[Wrangler Workers commands](https://developers.cloudflare.com/workers/wrangler/commands/workers/):
`VERSION_ID` is positional. There is no `--version-id` flag on
`wrangler rollback`. `--message` skips the interactive confirmation prompts.

```sh
npx wrangler versions list --name <script>
npx wrangler versions view <VERSION_ID> --name <script>
npx wrangler rollback [<VERSION_ID>] --name <script> --message "rollback: <reason>"
```

Omit `VERSION_ID` only to take Wrangler's default (the version uploaded before
the latest version). Prefer an explicit id from `versions list`.

| Script    | `--name`          |
| --------- | ----------------- |
| Origin    | `kody-production` |
| Platform  | `kody-platform`   |
| Runtime   | `kody-runtime`    |
| Jobs      | `kody-jobs`       |
| Highlight | `kody-highlight`  |

`--name` alone is enough. Rollback reactivates a version already stored on
Cloudflare; it does not upload local Wrangler config. You do **not** need the
CI-generated files (`packages/worker/wrangler-production.generated.json`,
`packages/platform-worker/wrangler-production.generated.json`,
`packages/runtime-worker/wrangler-production.generated.json`,
`packages/jobs-worker/wrangler-production.generated.json`). Those generators
(`tools/ci/production-resources.ts`, `tools/ci/platform-worker-config.ts`,
`tools/ci/runtime-worker-config.ts`, `tools/ci/jobs-worker-resources.ts`) exist
to inject resource ids and to pin `env.production.name` so a deploy with
`--env production` does not suffix `-production` onto platform/runtime/jobs.

Do **not** pass `--env production` without `--name`. Committed configs use named
envs (`env.production` in each `packages/*/wrangler.jsonc`). Wrangler suffixes
`-<env>` onto the top-level `name` unless that env pins `name` or you pass
`--name`. Origin's committed name is `kody`, so `--env production` without
`--name` targets `kody-production` (correct). The same pattern against
`packages/platform-worker/wrangler.jsonc` targets `kody-platform-production`
(wrong). CI avoids that by pinning `env.production.name` in the generated
configs and by passing `--name` on platform, runtime, jobs, and highlight
uploads.

Avoid `node ./wrangler-env.ts rollback …`: `wrangler-env.ts` injects
`--env production` when `--env` is absent.

### What a rollback restores

A Worker version includes that version's **code, bindings, and vars**. Rolling
back therefore reverts any plain Worker var shipped with the bad version
(including `APP_COMMIT_SHA`, which is why `/health` SHA changes). Cloudflare
does **not** roll back connected resource **data** (D1 rows, KV keys, R2
objects, Durable Object storage). Secrets are not vars: if secrets changed since
the target version, Wrangler asks for extra confirmation — see
[When Path A is not safe](#3-when-path-a-is-not-safe).

[Cloudflare rollback limits](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/):
the API refuses the rollback when a Durable Object class lifecycle change (via
`exports` or the legacy `migrations` array) sits between the live version and
the target, or when the target version binds an R2 bucket, KV namespace, or
queue that no longer exists.

### Rollback order

`.github/workflows/deploy.yml` uploads platform, then runtime, then origin
(after jobs/highlight). Roll the product trio in **reverse of those uploads**:

1. `kody-production` (origin — public caller)
2. `kody-runtime`
3. `kody-platform`
4. `kody-jobs` and `kody-highlight` only if they are implicated

Origin binds platform and runtime Durable Objects cross-script (`script_name`)
and binds `RUNTIME_WORKER`, `JOBS`, and `HIGHLIGHT`. A new caller talking to an
old callee is the failure mode (new RPC the old script does not export). The
reverse also fails while a deploy is in flight: callees upload first, so an old
caller can read a new callee's changed RPC arguments or return shape. A
cross-script RPC change keeps the previous shape working for one deploy. Rolling
the caller first leaves new callees accepting the rolled-back caller's
expectations. Rolling a callee first leaves new origin talking to old
platform/runtime.

Re-check health after each script, not only at the end.

### Callee-only rollback

A single-script rollback of `kody-platform`, `kody-runtime`, `kody-jobs`, or
`kody-highlight` is allowed only when the target version is part of a
**known-compatible tuple**: origin, platform, and runtime (plus jobs/highlight
when those scripts moved) were uploaded in the **same**
`.github/workflows/deploy.yml` run.

Origin `/health` and UI do not exercise `RUNTIME_WORKER`, `JOBS`, `HIGHLIGHT`,
or cross-script Durable Object RPC. A green origin does not mean the live origin
can call the callee version you are about to restore.

Timestamps and Git SHAs in `npx wrangler versions list` are not proof of a
shared Deploy run. Uploads retry, each Worker uses a generated config, and the
same SHA can be redeployed later. The evidence that counts is the GitHub Deploy
**run id** plus the version ids that run uploaded.

1. Identify the Deploy run that produced the tuple
   (`gh run list --workflow=deploy.yml`).
2. Read the version ids from that run's deploy-step logs. Each deploy step
   prints `Current Version ID: <uuid>` after the `Uploaded <script>` line (the
   split deploy prints the same line once `versions deploy` and
   `triggers deploy` succeed). The version's tag `gh-<run_id>-<attempt>` in
   `npx wrangler versions list --name <script>` names the run as well:

   ```sh
   gh run view <id> --log | grep -E 'Uploaded |Current Version ID:'
   ```

   `grep -i version` also matches those lines, plus runner, git, and Node
   version noise. Prefer the `Uploaded` / `Current Version ID:` pair. The
   production job uploads platform, then runtime, then origin, in that order.
   Jobs and highlight are earlier parallel jobs. GitHub may redact the `kody`
   prefix as `***` in some log lines (`Uploaded ***-platform`); match on
   `Uploaded` and `Current Version ID:` anyway.

3. Compare the **current** origin (`kody-production`) version id
   (`npx wrangler deployments status --name kody-production`) to the origin
   version id from that run. If they match, a callee-only rollback to that run's
   platform and/or runtime (or jobs/highlight) version ids is in contract. If
   they do not, or you cannot produce that run id and version-id tuple, roll the
   product trio in [rollback order](#rollback-order) instead of one script.

`npx wrangler versions list --name <script>` lists the 10 most recent versions
(`--json` is the same cap; there is no paging flag). For versions older than
those 10, use the Worker's **Deployments** tab in the Cloudflare dashboard.
Inspect a candidate with
`npx wrangler versions view <VERSION_ID> --name <script>` before rolling.

## 3. When Path A is not safe

Skip Path A and use Path B (or disaster recovery) in these cases.

### (a) The bad deploy included a Durable Object migration

Look at the bad SHA:

```sh
git diff <good>..<bad> -- \
  packages/worker/wrangler.jsonc \
  packages/platform-worker/wrangler.jsonc \
  packages/runtime-worker/wrangler.jsonc \
  packages/jobs-worker/wrangler.jsonc \
  tools/ci/durable-object-baseline.json \
  tools/ci/do-deletion-allowlist.json
```

Any new or changed legacy `migrations` field is a class lifecycle change:
`new_classes`, `new_sqlite_classes`, `renamed_classes`, `transferred_classes`,
or `deleted_classes`. Cloudflare **refuses** a rollback that crosses it.
Applying a reverse transfer or a `deleted_classes` tag to “undo” a transfer
strands or destroys objects. `transferred_classes` is one-shot; the
[platform](./architecture/platform-worker-migration-runbook.md),
[runtime](./architecture/runtime-worker-migration-runbook.md), and
[jobs](./architecture/jobs-worker-migration-runbook.md) runbooks forbid a second
transfer or `deleted_classes` for transferred names.

`npm run deploy-guardrails:check` (`tools/check-deploy-guardrails.ts`) protects
the reviewed baseline in `tools/ci/durable-object-baseline.json`: it rejects
removal, rename, or class-list edits of protected `new_sqlite_classes` and
`transferred_classes` tags, and it rejects Durable Object binding identity
changes (`name`, `class_name`, `script_name`, `environment`). Every
`deleted_classes` tag must match `tools/ci/do-deletion-allowlist.json` exactly.
That check is the code-review gate that keeps an accidental class deletion off
`main`. It does **not** make Path A safe after a reviewed migration has already
applied in production. Forward-fix (Path B). If objects were deleted, that is
[disaster recovery](./disaster-recovery.md), not rollback.

Kody uses the Wrangler `migrations` array, not `exports`.

### (b) The bad deploy included a D1 migration

```sh
git diff <good>..<bad> -- \
  packages/worker/migrations \
  packages/jobs-worker/migrations \
  tools/migration-ledger
```

`tools/check-migrations.ts` and `tools/migration-ledger/` are append-only:
applied files cannot be edited, renamed, or deleted, and the ledger hash must
match the SQL. D1 has no down-migrations — Wrangler can create, list, and apply
remaining `.sql` files
([D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)).

Code rollback is compatible with an already-applied migration **only** when the
SQL is additive (new table, new nullable/defaulted column, new index) and the
older Worker ignores the new objects. Read the migration file named in the
ledger diff. `DROP TABLE` / `DROP COLUMN` / rename / tighter CHECK / NOT NULL
without a default is not additive: old code will error or write the wrong shape.

When it is not additive: ship a **forward-fix** migration on `main` (Path B)
that restores compatibility. Do not run D1 Time Travel as a routine rollback.
Time Travel is an in-place restore to a bookmark in the last 30 days
([D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/))
and is the disaster path in [disaster-recovery.md](./disaster-recovery.md),
which also records that D1 has no non-destructive clone.

`APP_DB` / `AUDIT_DB` apply in the production job before origin/platform/runtime
upload. `JOBS_DB` applies in `deploy-jobs-worker` before the jobs upload.

### (c) Secrets rotated in the same window

If `COOKIE_SECRET`, `SECRET_STORE_KEY`, or the OIDC signing pair rotated with or
just before the bad deploy, Path A puts old code against new secret values (or
prompts you to proceed despite changed secrets). That invalidates sessions or
bricks saved-secret ciphertext. Follow [Secret rotation](./secret-rotation.md)
and Path B; do not confirm Wrangler's “secrets have changed” prompt unless you
intend that pairing.

## 4. Path B — forward fix via `main`

Use Path B when Path A is unsafe, when you need a schema or Durable Object
forward-fix, or when you want Git history and CI to match what is live.

1. Open a revert PR or a fix PR against `main`.
2. ✅ Validate must succeed on that `main` push (same gate as
   `npm run validate`: format, lint, typecheck, Node/Workers tests, Playwright
   E2E, MCP E2E, worker builds, startup, primitives, migrations, deploy
   guardrails, docs checkers, production dependency audit). CI Validate jobs
   time out at 10–15 minutes (E2E 15).
3. 🚀 Deploy (production) then runs because Validate completed on `main`. GitHub
   still enqueues a Deploy `workflow_run` when a Validate run completes with a
   non-success conclusion (for example a pending `main` Validate that GitHub
   replaced with a newer push). That run's jobs are all skipped because
   `sha-guard` requires `workflow_run.conclusion == success`. Wait for ✅
   Validate success on the merge SHA, then watch the subsequent Deploy run. Do
   not treat the all-skipped run as a failed deploy or poll production `/health`
   against the previous SHA. `main` Validate runs queue instead of cancelling,
   one in progress at a time. `sha-guard` deploys the current `origin/main`
   HEAD, or an older validated `main` commit when live production `/health`
   reports an ancestor of it (`tools/ci/deploy-sha-guard.ts`). It never deploys
   a commit that is already live, older than live, or compared against an
   unreadable live SHA. Before path filters or uploads, it also requires the
   checkout to satisfy `EXPECTED_DEPLOY_WORKFLOW_CONTRACT` from tip-of-main
   `deploy.yml` (`tools/ci/deploy-workflow-contract.ts`): an older SHA that
   predates a checkout-coupled workflow change fails fast with a plain redeploy
   message instead of dying midway. Compatible commits that already carry the
   required contract version still deploy. Path-filtered push deploys skip
   unchanged workers. Optional workers (backup control plane, status, nx-cache)
   path-filter against a 15-commit lookback from the deploy SHA, so a Validate
   gap longer than that window can leave those workers on an older tree even
   when `main` still contains the change. Manual `workflow_dispatch` on current
   `main` HEAD force-deploys every worker, including those optional ones. The
   production job timeout is 20 minutes, jobs/highlight 8 minutes each. Wall
   time is one Validate cycle plus one Deploy cycle. The deploy job applies
   `APP_DB` / `AUDIT_DB` migrations, uploads platform → runtime → origin,
   health-checks, and runs execute smoke.

`workflow_dispatch` on `.github/workflows/deploy.yml` is allowed only when
`github.ref_name == 'main'`. `sha-guard` compares the dispatched `github.sha` to
`origin/main` HEAD and **skips the deploy** when they differ — you cannot
dispatch an old SHA. Manual dispatch on current `main` HEAD forces origin,
platform, runtime, jobs, highlight, the DR backup control plane, the status
worker, and the nx-cache worker.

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

To put a known-good commit live through Path B, make that commit `main` HEAD
(revert or fix-forward), wait for Validate, then either let the `workflow_run`
deploy proceed or dispatch Deploy on that HEAD.

## 5. After any rollback

1. Re-run the [verification commands](#1-decide-fast) against the SHA you
   restored (or the Path B SHA). Include origin execute smoke when origin moved.
   Include the
   [MCP execute, jobs, and highlight checks](#mcp-execute-jobs-and-highlight)
   when those scripts moved.
2. Check `/admin/insights` for error-rate and delivery charts.
3. Confirm Sentry: production deploys upload source maps under `APP_COMMIT_SHA`.
   Events after Path A should attach to the restored version's `APP_COMMIT_SHA`
   var (same value `/health` reports as `commitSha`).
4. Post a **manual note** in Discord. `kody:@kentcdodds/discord/send-shipped-pr`
   is the merged-PR summary convention; there is no rollback equivalent.
5. If the incident left a leftover (shim, dual-write, a later `deleted_classes`
   tag, an extra column), open a `Cleanup:` issue per
   [Cleanup after migrations](./cleanup-after-migrations.md).
6. If the incident involved data (D1 apply, Time Travel, Durable Object storage,
   Mailbox), add a row to the
   [live evidence log](./disaster-recovery/evidence-log.md) in that document's
   table format (UTC date, lane proven).

## 6. Rehearsal

Run once before a launch and quarterly. Do **not** pass `wrangler rollback`
during rehearsal.

- [ ] `CLOUDFLARE_API_TOKEN` (or an operator token) has `Workers Scripts:Edit`.
      CI's production token is documented in
      [setup-manifest.md](./setup-manifest.md) (Workers deploy + D1 edit);
      [Cloudflare offerings](./cloudflare-offerings.md) lists
      `Workers Scripts:Edit` as the deploy permission. `wrangler rollback` needs
      that Edit scope.
- [ ] `CLOUDFLARE_ACCOUNT_ID` is the production (Kody) account, not the DR
      account.
- [ ] For each script, list versions and record the **current** version id:

```sh
npx wrangler versions list --name kody-production
npx wrangler versions list --name kody-platform
npx wrangler versions list --name kody-runtime
npx wrangler versions list --name kody-jobs
npx wrangler versions list --name kody-highlight
```

- [ ] `npx wrangler deployments status --name kody-production` (and the other
      four names) matches those current ids.
- [ ] Origin health SHA matches `origin/main` HEAD:
      `npm run control-kody -- health --origin https://kody.codes --sha $(git rev-parse origin/main)`
- [ ] Runtime: `curl` `https://kody.run/__runtime/health`.
- [ ] Platform: `curl` `/__platform/health` on the workers.dev host from the
      last deploy.
- [ ] Confirm you can locate `CAPABILITY_REINDEX_SECRET` for execute smoke
      without putting it in chat or tickets.
- [ ] Confirm Path A safety on the last deploy: no Durable Object migration tag,
      no non-additive D1 migration, no secret rotation in the same window.

## Approved production Worker operations

The production candidate gate deploys the verified release archive to
`kody-release-candidate` and its `-platform` and `-runtime` siblings in a fixed
preview stack in the CI Cloudflare account. It uses the existing preview
generators to provision separate data and service bindings and to bind the
candidate API edge to the candidate origin's `KodyApi` entrypoint. Each run
seeds the synthetic org and packages, then mints an MCP OAuth credential and a
short-lived API credential scoped to executing the saved packages.

Candidate and rehearsal Workers use the same repository Cloudflare credential as
PR previews for Artifacts REST unless the repository supplies a narrower
`CLOUDFLARE_PREVIEW_ARTIFACTS_API_TOKEN`. Do not put the preview credential in
the production environment or attach the rehearsal job to it. The
[Artifacts-only token follow-up](https://factory.kody.build/c/wi_d3c9b031750c422a)
tracks removing the deploy-token fallback for both PR previews and release
stacks.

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

The saved package must import a second saved package and return
`kody-deploy-probe-import-ok`. The production synthetic org is
`release-probe-7c25`. Its production environment needs `DEPLOY_PROBE_API_TOKEN`
(a separate org-bound token with `org:execute` and the package read/execute
scopes) and `DEPLOY_PROBE_PACKAGE_IMPORT`. Set the UTC start in
`DEPLOY_PROBE_MEASUREMENT_START` to collect hourly results for one week.

To provision MCP, run `npm ci` on the PR branch and sign into the `kody` org
with the Kody CLI using an account authorized to invoke `github-kody-bot`. Then
run locally:

```sh
node tools/ci/provision-deploy-probe-oauth.ts
```

The helper dynamically registers **Kody production deployment probe** for
`https://kody.codes/mcp`, with a callback at
`http://127.0.0.1:<local-port>/oauth/callback`. Open the one-time
`https://kody.codes/oauth/authorize` URL printed by the helper on the same
machine. Sign in as Kent, confirm **release-probe-7c25** under **Organization**,
and select **Approve connection**. Wait for the terminal to confirm storage. Do
not paste the URL, callback, or any credentials into chat or the PR. The helper
seals the client ID, client secret, and refresh token locally and writes
`DEPLOY_PROBE_MCP_CLIENT_ID`, `DEPLOY_PROBE_MCP_CLIENT_SECRET`, and
`DEPLOY_PROBE_MCP_REFRESH_TOKEN` to the production environment through
`kody:@kody/github/request` as `github-kody-bot` (dry run, then confirmation).

Deploy and scheduled measurements exchange the grant once per run and persist
any rotated refresh token through the same bot, using the existing production
`DEPLOY_KODY_API_TOKEN`. The workflows share the production queue so two jobs
cannot consume and overwrite the grant concurrently. Missing credentials fail
with the secret name; no static MCP bearer is accepted. If rotation storage
fails, restore bot access before retrying; if Kody no longer accepts the stored
grant, run the consent helper again.

On two consecutive live probe failures, Deploy sets
`refs/heads/deploy-state/merge-freeze` and re-promotes the changed workers to
the exact versions read at the start of that run. The PR 1 queue check will read
this ref. Restrict writes to deployment automation and approved operators.
Remove the ref only after verifying production and reviewing the failed
deployment.

After the production release checks pass, the Deploy workflow appends the three
live version IDs, the checked-out commit, and the migration heads to
`refs/heads/deploy-state/production`. Each state commit contains `release.json`;
its first-parent history is the ledger.

Production reconciliation derives a separate, purpose-specific encryption and
fingerprint key from the existing production `COOKIE_SECRET`. Allow the deploy
workflow to write `refs/heads/deploy-state/reconcile-*`. These refs store
authenticated encrypted state, including generated configuration and keyed
fingerprints, never Worker secret values. Rotating the cookie secret requires
retiring the old reconcile refs with an approved operator before the next deploy
can seed new state.

The daily production reconciliation workflow bypasses the resource cache and
checks managed secret bindings against the last sync. It fails on drift so the
existing default-branch `@kody/ci-cards` integration opens a Factory card.
Cloudflare does not expose deployed secret values, so this audit can detect
missing managed bindings, not out-of-band value changes. Use GitHub's production
secrets as the source of truth for rotations.

To roll back, dispatch **Approved production Worker operation** on `main` with
operation and confirmation both set to `rollback`. The workflow checks that the
dispatching actor and any rerun initiator have repository maintain or admin
permission. It restores the newest recorded tuple other than the one already
live, in platform, runtime, origin order. It does not replay old triggers or
roll back data. Check migration compatibility before approving.

For a fresh topology, select `bootstrap`. For an approved Durable Object
migration on a steady topology, select `migrate-platform` or `migrate-runtime`.
Type the operation again to confirm. These operations can start serving before
the usual release verdict. Review bindings, secrets, and migrations before
approval, and run normal Deploy afterward to verify and record the tuple. Do not
use bootstrap to recover an ambiguous partial transfer.

The workflow uses the existing `production` environment and Cloudflare deploy
credential. Allow the Deploy workflow's token to fast-forward
`deploy-state/production` without allowing force pushes.

## CI-only production deploys

Production Workers (`kody-production`, `kody-platform`, `kody-runtime`,
`kody-jobs`, and the other production scripts) change only through
`.github/workflows/deploy.yml`. Agents and local shells never run
`wrangler deploy`, `wrangler versions upload`, `wrangler versions deploy`,
`wrangler secret put`, `wrangler secret bulk`, or
`wrangler versions secret bulk` against them. Read-only commands
(`versions list`, `versions view`, `deployments status`) are fine. The rollback
commands above are an incident-only exception for a human operator.

After the origin healthcheck, the `🌍 Multi-region healthcheck (production)`
step (`tools/ci/regional-health-check.ts`) GETs `/health` from Globalping probes
in Paris, London, Amsterdam, Frankfurt, Madrid, Chicago, and Ashburn for about
150 seconds. It fails the job when two or more probes get a Cloudflare 503 or
`error code: 1105`, or any probe still serves another commit; a Globalping
outage or rate limit only warns. The job does not remediate on its own. Re-run
the failed deploy job: the new run attempt gets a new split deploy tag, so it
uploads and deploys a fresh version of the same build, which is what cleared the
2026-11-20 Western Europe 1105 outage. If the fresh version fails the same way,
decide between Path A and Path B above.

Why: an upload that never gets deployed leaves the Worker's newest version
undeployed. Classic `wrangler secret bulk` then fails with Cloudflare 10215 on
every later deploy until something promotes a newer version.

How the workflow avoids and reports that state
(`tools/ci/split-worker-deploy.ts`, `tools/ci/worker-orphan-check.ts`):

- Each production deploy step sets
  `KODY_SPLIT_DEPLOY_TAG=gh-<run_id>-<attempt>`. The deploy uploads with
  `wrangler versions upload --tag <tag> --message <sha>`, captures the version
  id, and deploys it with `wrangler versions deploy <id>@100%`. Transient
  failures (10013 and the other classes in `tools/ci/retry-classifiers.ts`)
  retry the deployment of that same id. A retry never uploads a second version.
  An outer workflow retry first looks up a version with the same tag and reuses
  it.
- `wrangler triggers deploy` then applies routes, custom domains, crons, queue
  consumers, and workflows, the same work `wrangler deploy` does after its
  deployment call.
- A pending Durable Object migration cannot ride a version upload, and a fresh
  script has no version to extend. Automatic deploy stops in either case. An
  operator must review and approve a separate bootstrap or migration operation
  before retrying the release. Do not retry with the split tag removed: classic
  `wrangler deploy` applies the migration and starts serving in one operation.
- Secrets synced earlier in the job carry over: `versions upload` inherits
  secrets from the latest version exactly like `wrangler deploy` does.
- Before secret sync, and again when the job fails, a read-only check compares
  each Worker's newest version with its active deployment. A mismatch is written
  to the job summary (version id, time, tag, message) with an error annotation.
- On failure, the job uploads `~/.config/.wrangler/logs` as a short-lived
  `wrangler-logs-*` artifact. `tools/ci/collect-wrangler-logs.ts` drops any log
  file that contains a secret value or a credential-shaped string first.

## Related

- [Architecture — production worker fleet](./architecture/index.md#production-worker-fleet)
- [Platform worker migration runbook](./architecture/platform-worker-migration-runbook.md)
- [Runtime worker migration runbook](./architecture/runtime-worker-migration-runbook.md)
- [Jobs worker migration runbook](./architecture/jobs-worker-migration-runbook.md)
- [Disaster recovery](./disaster-recovery.md)
- [Secret rotation](./secret-rotation.md)
- [Authoring D1 migrations](./setup/migrations.md)
- [control-kody](./control-kody.md)
