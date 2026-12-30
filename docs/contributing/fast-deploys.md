# Prepare checks and verify a release

The ten minutes start when someone asks to ship and end when the agent verifies
the change in production. Record the actual request time, even when the work
started cold. Keep the approval rules in
[ship-pr](../../.agents/skills/ship-pr/SKILL.md) and the
[production runbook](./production-deploy-operations.md).

## Temporary build-only mode

Set the repository Actions variable `KODY_CI_MODE` to `build-only` to pause
routine GitHub tests on same-repo PRs to main and pushes to main. Keep running
focused checks on the development machine before committing. This setting trusts
the author to do that work even without a signing key. A regression missed
locally can reach production.

GitHub still builds the release, checks compatibility, runs migration and deploy
safeguards, and rehearses changes to the release path. The required Validate job
reports the selected policy. A `kody/built-tree` receipt can supply the exact
archive under this policy only. It makes no claim about local tests. The
unsigned desktop test matrix also pauses. Desktop publishing, fork checks,
manual Validate runs and the merge queue keep their existing rules.
`VALIDATE_NO_CACHE=true` takes precedence and restores normal checks.

Remove `KODY_CI_MODE` to resume targeted checks. Runs already queued keep their
original policy. Refresh open PRs with build-only receipts before merging under
the normal policy. Main cannot reuse those receipts after the switch is off.

Nightly Validate has a separate switch in GitHub Actions. While disabled, it
cannot run on a schedule or by hand, so a nightly failure cannot trigger a new
deploy freeze. Deploy still respects existing freezes. To resume the full suite,
run `gh workflow enable nightly-validate.yml` in the GitHub checkout.

## Check a change before commit

Local checks work without a signing key. Reusing the result on GitHub requires a
maintainer to enroll the builder. This path covers ordinary Markdown under
`docs/guides` and `docs/contributing`, client UI, Start components and browser
specs. Use standard validation for high risk, sensitive paths, other files,
mixed changes, deletions, moves or mode changes. Treat the path check as a limit
on eligibility. Always judge the behavior too.

Fetch main before staging. If the ancestry check below fails, incorporate the
fetched main into your feature branch and resolve conflicts first. Keep any
uncommitted work safe. Stage only the intended files and review the entire
range, including earlier commits. Then run the plan.

```sh
git fetch origin main
base=$(git rev-parse origin/main)
git merge-base --is-ancestor "$base" HEAD
# Stage the intended files after the ancestry check passes.
pnpm --silent run ship:check --base "$base" --plan
```

If the plan says `standard`, follow the regular checks below. Otherwise give the
plan's `guide` object and your `intent` to `@kody-ops/ship`. Run the package
locally with the Kody CLI. For example, for an avatar crop change, save the
input in an ignored file and keep it for the next call.

```sh
mkdir -p .tmp
pnpm --silent run ship:check --base "$base" --test packages/worker/client/avatar-crop.node.test.ts --plan |
  jq '.guide + {intent:"Keep the avatar crop inside the selected bounds"}' > .tmp/ship-input.json
kody execute --org kody-ops --invoke kody:@kody-ops/ship/tick --params-file .tmp/ship-input.json
pnpm run ship:check --base "$base" --test packages/worker/client/avatar-crop.node.test.ts
```

Choose the smallest set covering the change, its callers and likely failures.
Repeat `--test` for each Vitest or Playwright file. Changed tests are selected
automatically. Code requires at least one test. Check the plan for the format,
lint, docs and type checks that will run. The command stops on failed checks,
missing results, skipped tests or edits to the staged tree.

Keep the same input on each call and add the returned `localCi`, your preview
result and any independent review. Exercise the change and a failure case. Code
requires a passing preview and clean or resolved review. Low-risk docs can omit
both. If the change or base moves, replan and check the affected work. Use
Ship's evidence block and add the exact `Ship-Inputs` line printed after success
in the same final paragraph. Keep private details out of commit messages. For
GitHub reuse, sign the tip with your enrolled Git SSH signing key. Verify the
committed tree with `git rev-parse 'HEAD^{tree}'` against the checked tree after
hooks. Stop at Ship's push step. Use only the approved PR branch and the normal
PR review process here. Never push directly to main.

### Enable or stop local validation reuse

Set the repository Actions variable `SHIP_BUILDER_KEYS` to one approved public
`ssh-ed25519` key per line, without comments. Use dedicated signing keys.
Private keys stay on the builder. The signature identifies who vouched for the
checks. GitHub relies on that person to choose and run adequate coverage. It
still builds the exact Worker archive, checks release compatibility against the
base and enforces Validate. The push hook reuses matching unit files and checks
any other affected tests.

Only same-repository PRs targeting main can use this path. Missing or invalid
evidence, a different merge tree or base, and forks get targeted GitHub checks.
Remove a key to revoke it for new runs. Clear the variable to disable reuse of
local evidence. Either change invalidates existing tree stamps. Set
`VALIDATE_NO_CACHE=true` for a fresh run without any cache reuse.

## While the change is under review

For other changes, run focused tests for the behavior and its callers before
commit. Include affected typechecks, browser specs and any migration, native or
release checks the change needs. Keep local-only work local. On push, the
[hook](./setup/checks.md) selects related tests. The full suite runs daily only
when [Nightly Validate is enabled](#temporary-build-only-mode).

Once a push is authorized, start review and GitHub checks together as soon as
the change settles. Keep related edits in one reviewable PR when practical.
Never hold a requested ship to fill a batch.

For speculative work, check `pnpm run ship:status capacity --at "$queued_at"`.
Use the original queue time. When 16 jobs are active, defer background starts
for up to ten minutes. Continue requested ships, recovery and main. Investigate
a Mac job waiting over a minute. A failing test needs a fix.

### Prepare a full shard when needed

Use this only for an explicit full diagnostic or a scheduled suite. Ordinary
pushes do not need prebuilt shards.

Use a trusted checkout with the Node version in [the pin](../../.nvmrc). Commit
the change, fetch main, and inspect the proposed merge without changing the
worktree.

```bash
git fetch origin main
pnpm --silent run ci:prepare --plan
pnpm run ci:prepare
```

The second command prints the head, base, merged tree, lockfile, workflow and
shard plan. The third runs all typechecks in a clean disposable checkout with
local staging. Use a matching Ubuntu 24.04 x64 environment for Linux test hits.
Typechecks can come from a Mac. Keep browser shards on separate machines or
network namespaces so each owns its port, database and reports. A single
checkout runs its shards in order.

For an
[approved writer](./decisions/0040-same-repo-writers-may-put-nx-cache.md), sign
in to the Kody CLI with Use access to the Kody org's
`NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN` credential. Leave **Local reads**
off. The credential must allow `nx-cache.kody.codes`. The default is typecheck.
Select one planned shard per slot. The full plan has two Node, two Workers and
four browser shards. Pin delayed assignments to the plan with
`--head "$head" --base "$base" --tree "$tree"`.

```bash
pnpm run ci:prepare:kody
pnpm run ci:prepare:kody --suite node --shard 1/2
pnpm run ci:prepare:kody --suite workers --shard 1/2
pnpm run ci:prepare:kody --suite e2e --shard 1/4
```

Only run the writer on reviewed code under the same trust policy as CI. The
[cache Worker](../../packages/nx-cache/grants.node.test.ts) grants access for 90
seconds per operation and task hash. The
[coordinator](../../tools/ci/prepare.ts) gives test processes a local staging
token and rechecks the checkout before publishing. It
[keeps failed and retried checks local](../../tools/ci/prepare.node.test.ts).

Cancel obsolete tasks on edits and refresh the plan if main moves. Leave the
writer off for forks and unfamiliar code. Let GitHub start immediately. Missing
credentials, a late result or an outage cost a cache hit. GitHub keeps the
release gates. Under the normal policy, it selects MCP, native and UI checks for
relevant changes. When enabled, Nightly Validate includes the full suites and
live npm tests.

## From the request to the page

Choose a unique ID before the first readiness check. Reuse it when resuming this
request. Use the original UTC timestamp for `requested_at`. Start can run before
a PR exists by omitting `--pr`. The journal lives under the common Git directory
so a second local worktree can resume.

```bash
pnpm run ship:status ready --pr "$pr" --risk "$risk" --id "$id"
pnpm run ship:status start --id "$id" --pr "$pr" --at "$requested_at"
pnpm run ship:status sync --pr "$pr" --id "$id"
```

Use `mark` for events GitHub cannot supply, for example
`pnpm run ship:status mark local-passed --id "$id"`. Other milestones include
`local-started`, `pushed`, `review-requested`, `approved`, `repair-started`,
`repair-finished`, `blocked`, `failed` and `notified`. Use `--at` to recover the
event time after a restart. Record failures too.

On each GitHub update, sync and continue the existing run. Let the PR run finish
even if main advances. Fetch main and repeat readiness without pushing an update
just to catch up. A new PR head needs its own checks. Current reviews, migration
prefixes and the merge freeze still apply. For high risk, Ship requires Kent's
approval of the exact head.

Ship first looks for a trusted Validate run and archive for the projected merge.
If main moved, Ship can also accept the same green head on the base GitHub
actually tested. It verifies that run's stamp, gate and archive and compares the
PR's paths, file contents and modes on both bases. It checks imports in both
directions in the projected merge. If the patch changes, the edits depend on
each other or both sides change migrations, update the PR against main and
revalidate. When main's files change, also revalidate if either side changed a
shared build or test input. For example, a new rule in the PR's `package.json`
can reject data that passed the previous rule on main.

For an independent change, `testedBase` and `testedTree` identify the original
run. `base` and `tree` identify the proposed merge. When they differ,
`mainValidation` is `fresh`. Follow the build and selected checks on main. An
unexpected interaction can break main. Production waits for a successful
Validate run and a verified archive for the combined tree.

If GitHub never assigns a Mac runner, it marks the host commands job cancelled.
The Mac fallback and Validate must both pass on the same run that stamped the
tree. Other cancelled or pending checks still block the merge.

Right before an authorized merge, fetch main and use `reserve` with the same
arguments as `ready`. The reservation covers the final check and merge for up to
45 seconds on this machine. GitHub remains authoritative. Save the returned
`reservedUntil` as `reserved_until`. Release that reservation in a finally block
with
`pnpm run ship:status release --id "$id" --reserved-until "$reserved_until"`. If
a different agent merged, fetch main and repeat the reservation.

Use the same reservation when `VALIDATE_NO_CACHE=true`. A fresh PR run still
publishes a tested-tree stamp and release archive. If either is missing, rerun
PR validation before merging. Require `Ready to ship` and an unexpired
`reservedUntil`. When `mainValidation` is `fresh`, follow the fresh Validate run
on main. With `reuse-if-matched`, a miss runs the current policy. Investigate
`checkMain` after 60 seconds using the
[main watchdog](../../tools/ci/main-validate-watchdog.ts). Avoid duplicate
dispatches.

```bash
pnpm run ship:status verify --pr "$pr" --id "$id" --page "$page" --expect "$text"
pnpm run ship:status report --id "$id"
```

Pick exact public text unique to the change. The check compares the ledger,
health commit, merge ancestry and page build, then rechecks for a rollback or
freeze. Never substitute generic page text. For an API, flag or signed-in flow,
run `verify` without `--expect` to get the serving `commit` (exit 2). Exercise
the changed behavior on that commit. Record the result and commit on the factory
card, then pass its URL and the full commit you tested.

```bash
pnpm run ship:status verify --pr "$pr" --id "$id" --page "$page" --verified-commit "$commit" --evidence "$card_url"
```

Use a link like `https://factory.kody.build/c/123`. This records your direct
check and repeats the version checks. If the release changed, test the new
version first. `observedAt` falls between matching sets of checks. `verifiedAt`
is when the verifier finished confirming them. Deploys can continue after either
time. Run the final `verify` command immediately before telling the requester.
Repeat it if you waited, restarted or saw another deploy start. Use
`mark notified` only to record when you told them.

For any API change, the verifier reads `apiDeployment` from API health. It
identifies the Deploy run and attempt, for example `602.2` for run 602,
attempt 2. That attempt must have deployed this commit and passed its API health
and OpenAPI checks. A previous success for the same commit won't count. If
health doesn't identify the attempt, wait for a successful API deploy that
reports it. For a direct check, save `apiDeployment` on the card and pass it
back unchanged. Test again if the attempt changes.

When the API Worker ships without the site, use `--target api` on both calls.
The check reads `https://api.kody.codes/health`, confirms the serving commit
includes the merge and checks that a successful Worker deployment covers it. For
API-only changes, other Workers can deploy without invalidating the API check.

```bash
pnpm run ship:status verify --pr "$pr" --id "$id" --target api
pnpm run ship:status verify --pr "$pr" --id "$id" --target api --verified-commit "$commit" --verified-api-deployment "$apiDeployment" --evidence "$card_url"
```

For Jobs, Highlight or the push queue, omit `--expect`. The first call returns
`workerVersions`, the serving commits reported by the affected Workers. Each
commit must include the merge and be covered by the successful deployment
checkpoint. An unrelated deployment can advance that checkpoint without changing
a Worker's version. Test each affected Worker and record the checkpoint, serving
commits and results on the factory card. Pass the original `workerVersions`
string unchanged on the second call.

When these Workers ship with the API or site, the first call also returns
`workerCheckpoint`. Add `--verified-worker-checkpoint "$workerCheckpoint"`. For
example, when Jobs and the API ship together without the site, use

```bash
pnpm run ship:status verify --pr "$pr" --id "$id" --target api
pnpm run ship:status verify --pr "$pr" --id "$id" --target api --verified-commit "$commit" --verified-api-deployment "$apiDeployment" --verified-worker-checkpoint "$workerCheckpoint" --verified-worker-versions "$workerVersions" --evidence "$card_url"
```

The verifier checks the affected Workers again after reading the release records
and any site or API health responses. It also compares the last 100 GitHub
production deployments before and after the checks. This catches a promotion
that fails before the checkpoint advances. Even an unrelated production job can
interrupt verification. Wait for it to finish and repeat `verify`. If the
checkpoint or a serving version changed, test again.

If only Jobs, Highlight or the push queue changed, omit `--target`, `--page` and
`--expect`. The returned `commit` is the last successful Worker checkpoint.

```bash
pnpm run ship:status verify --pr "$pr" --id "$id"
pnpm run ship:status verify --pr "$pr" --id "$id" --verified-commit "$commit" --verified-worker-versions "$workerVersions" --evidence "$card_url"
```

If a PR deploys both the site and the API, use the site command. It checks both
serving versions against the merge and requires a successful API deployment. If
the API job is pending or failed, verification stops even when the page looks
right. For a direct check, run without `--expect` first. Test the returned
`commit` and `apiCommit` and record both on the factory card. If either changed,
test again.

```bash
pnpm run ship:status verify --pr "$pr" --id "$id" --page "$page" --verified-commit "$commit" --verified-api-commit "$apiCommit" --verified-api-deployment "$apiDeployment" --evidence "$card_url"
```

## Check the rollout

Run an independent control with
`pnpm run ci:prepare --fresh --suite e2e --shard 1/4` or the equivalent command
for the selected task. Keep the matching `.tmp/ci-preparation` reports in the
checkout running `pnpm run ship:metrics "$validate_log" "$deploy_log"`. Supply
text logs from GitHub Actions. The report separates matching keys, uploads, late
writes and actual hits. Check `investigate` even when the command exits zero.
Missing controls, release failures and failed preparations without a matching CI
receipt can set it to `true`. A failed CI receipt or a mismatch with a fresh
control sets `pilot.unsafe` and exits nonzero. Check coverage, skips, retries
and failures against fresh runs across 30 eligible PRs before expanding. The
pilot counts each PR once. A result counts when an upload finished before the CI
task started, CI restored that key and an independent fresh run agreed. A second
attempt cannot erase a mismatch. `readyForReview` only reports the evidence. It
never changes routing or cache access.

- Compare the first 20 production runs by phase. Keep the fresh candidate
  account, dependency-first saves, both execution probes, ordered promotions,
  smoke tests and checkpoint. Test normal, broken-package and rollback paths
  before changing release order. Aim for 60 seconds saved, then 90.
- Refresh browser timings from five complete, fresh runs in time order. Each
  array entry has `shards`, one object per shard with the `groups` seconds from
  `KODY_BROWSER_TIMINGS`. Run `node tools/ci/browser-weights.ts "$input"` and
  review the output for [the weights](../../tools/e2e-shard-weights.json).
  Compare the complete Playwright test list before and after.
- Reconcile 30 requests with the actual released change. Require zero false live
  reports. Target 95% ready on request and 90 of 100 requests verified in ten
  minutes including cold starts and busy periods. Run `pnpm run ship:metrics`
  for the local journal. Track missed requests and runner minutes alongside that
  count. Runner minutes add up parallel jobs and retries. Main idle time counts
  gaps between active jobs, including scheduling overhead. If the 90th
  percentile for main still exceeds one minute, test a single hosted job for
  verified archives before considering a change to the required check.

Set the repository variable `VALIDATE_NO_CACHE=true` to force fresh checks and
skip tested-tree and previous bundle reuse. Set `BASE_BUNDLE_REUSE=off` or
`PRODUCTION_INSTALL_CACHE=off` to disable either optimization separately. Deploy
uses a separate pnpm store cache and always installs from the frozen lockfile.
Clear `VALIDATE_RUNNER` to return to the existing runner setting. Keep
[GitHub recovery](./rollback.md) available if Kody is down.

## Compare Kody compute

Use a dedicated disposable Ubuntu 24.04 x64
[execution context](../guides/execution-contexts.md) for a shadow check
alongside GitHub. Build Providers accept sealed package builds. For tests,
install the [named command](../../tools/ci/kody-ci-shadow.json) only on an
approved machine with a clean trusted checkout at `/srv/kody`, the planned head
and origin/main, plus the pinned Node and pnpm versions on PATH. Give it no
writer, package upload ticket or deploy credential.

Use a non-personal context with bubblewrap. The Linux command has a private
loopback and no external network. Provision Chromium and its headless shell from
the lockfile in `/srv/kody-browsers`. Give each disposable slot a copy of the
pnpm store from a trusted install of that lockfile. Install with
`--store-dir /srv/kody-ci/pnpm-store` when preparing the image. The source and
browser files stay read-only. Linux requires `writeGit` for the writable scratch
folder `/srv/kody-ci`. Keep that folder separate from the source checkout.
Discard the slot after collecting its report. A missing dependency fails the
shadow check offline.

Write the plan as a JSON object in a file and set `input` to its path. Run
`pnpm --silent run ci:provider plan "$input"`. Set `request` to the plan's head,
base, tree, workflow, lock and node fields plus `suite` (node or e2e), `shard`
(`1/2` or `2/2` for node, `1/4` through `4/4` for e2e), `expectedIds` (the
matching test ID digest) and `deadline` (Unix milliseconds, at most 30 minutes
away). Include `githubMs`, `maxCents` and an array of `offers`. Each offer
supplies `context`, `slots`, `image` (`ubuntu-24.04-x64`), `approved`,
`disposable`, `queueMs`, `setupMs`, `runMs`, `returnMs` and `cents`.

Only dispatch a shadow choice on its approved context. Pass its `command` to
`kody.command.start` once per key. Keep the GitHub verdict on timeout, loss,
stale input or a Kody outage. Investigate every disagreement. Include a burst,
cold starts and a deliberately failing test in the pilot. Require 30 matched
changes with no false passes, a two-minute improvement at the 90th percentile or
a 25% reduction in peak GitHub demand with no slowdown, and an agreed cost limit
before expanding capacity.

Write a second JSON file with `maxCents` for the entire experiment and a
`samples` array. Set `pairs` to its path and run
`pnpm run ci:provider compare "$pairs"`. Use one assignment per distinct tree
and include the original `request`, the fresh `KODY_CI_CACHE` row as `github`,
and the named command result as `shadow`. Omit `shadow` on host loss. Include
these measurements for each change.

- Measure `githubMs` through the required verdict, `otherMs` until the last
  other prerequisite finishes, and `returnedMs` until the provider result
  arrives or the request times out. Start all three clocks at dispatch. Use
  `verdictMs` for the final gate's queue and execution.
- Include total GitHub `runnerMs`, the net `replaceableMs` for that assignment,
  actual `cents`, and booleans `peak` for the busy period and `cold` for cold
  starts. The projected gate waits for both the provider and remaining jobs.

The comparison never enables routing. A failed or late result needs
investigation. The disposable machine keeps its own diagnostic log in
`.tmp/check-provider`. Return only the structured result.
