# Main merge queue

Merges to `main` go through the GitHub merge queue with `✅ Validate` as the
required check. `tools/ci/tested-tree.ts` reuses passing same-repo PR
verification when the tree, base tree, and CI inputs match, and stamps each
passing queue tree so `main` Validate verifies the stamp instead of rerunning
the full suite.

Load only the section you need:

- [Tree-stamp reuse and main handoff](#tree-stamp-reuse-and-main-handoff) — what
  the queue reuses, what fails closed on `main`, and how to recover from a
  direct-merge bypass
- [Merge freeze](#merge-freeze) — setting, checking, and clearing
  `refs/heads/deploy-state/merge-freeze`
- [Enable and protect the queue](#enable-and-protect-the-queue) — ruleset JSON
  and cutover steps
- [Cutover test plan](#cutover-test-plan) — verification checklist for queue
  changes

## Tree-stamp reuse and main handoff

- **PR Validate:** always runs UI Verify; Windows x64 and dev runtime are
  path-conditioned on PRs (`tools/ci/validate-paths.ts`). The E2E report and
  affected-test shadow never gate a merge.
- **Merge queue (`merge_group`):** `lookup-pr` in `tools/ci/tested-tree.ts`
  reuses a same-repo PR's `kody/tested-tree` stamp only when the tree, base
  tree, `.github` tree, runner, and Node version match and an unexpired
  `worker-release-<tree>` artifact exists. Otherwise the queue runs the full
  suite (including Windows x64 and dev runtime). At the end of a passing queue
  run, `stamp-queue` posts `kody/queue-tested-tree` and the gate checks the
  merge freeze last.
- **Main handoff:** on `main`, Validate runs `lookup-queue` in
  [`tools/ci/tested-tree.ts`](../../tools/ci/tested-tree.ts), retains the
  matching release archive for Deploy, and runs the dependency audit in report
  mode. There is no full-suite fallback on `main` pushes or direct Validate
  dispatches on `main`; without a passing `kody/queue-tested-tree` stamp from
  `github-actions[bot]` and its unexpired release artifact, `lookup-queue`
  throws and fails closed. Nightly and bench use dedicated reusable-workflow
  inputs.

### Recovering from a direct-merge bypass

An admin-bypass direct merge (for example, a ship-pr `merge` call) skips the
queue. Main Validate fails at **Resolve the passing queue stamp**, and nothing
deploys. To recover, enqueue the next PR with GraphQL `enqueuePullRequest` or
**Merge when ready**. Its `merge_group` run stamps a tree containing the stuck
commits. Never merge directly while the queue is required.

## Merge freeze

The flag is **the existence of** `refs/heads/deploy-state/merge-freeze`. Deploy
may set it during automatic re-promotion and Nightly Validate sets it on
failure. For a manual freeze, an approved operator can push the existing `main`
tip to that ref with
`git push origin origin/main:refs/heads/deploy-state/merge-freeze`. Clear the
ref only after reviewing the failure and verifying production. A green nightly
does not clear it. Re-enqueue affected PRs to get a fresh check.

The queue checks the live ref immediately before reporting success; a read error
also fails the check (`isFrozen()` in
[`tools/ci/production-merge-freeze.ts`](../../tools/ci/production-merge-freeze.ts)).
This is not an atomic hook in GitHub's merge transaction. During an incident,
also pause or dequeue entries with an already-green queue check before relying
on the freeze.

## Enable and protect the queue

Pause other merges and direct writes to `main` during cutover. Use
`kody:@kody/github/request` in org `kody` with the GitHub credential
`github-kody-bot`. The credential must have repository Administration write. Do
not apply these settings from CI.

### Before merging the queue change

GET `/repos/kody-hq/kody/rulesets/25737416` and verify the active
`main: require Validate` ruleset matches the required check below. Preserve any
rules or bypass changes made since this runbook was written. Save the current
writable fields as the rollback payload. PUT the following body to the same
endpoint. Use `dryRun: true` with the Kody export to preview the request, then
`confirm: true` to apply it.

```json
{
	"name": "main: require Validate",
	"target": "branch",
	"enforcement": "active",
	"bypass_actors": [],
	"conditions": {
		"ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] }
	},
	"rules": [
		{
			"type": "required_status_checks",
			"parameters": {
				"do_not_enforce_on_create": true,
				"required_status_checks": [
					{ "context": "✅ Validate", "integration_id": 15368 }
				],
				"strict_required_status_checks_policy": false
			}
		},
		{
			"type": "merge_queue",
			"parameters": {
				"check_response_timeout_minutes": 60,
				"grouping_strategy": "ALLGREEN",
				"max_entries_to_build": 5,
				"max_entries_to_merge": 1,
				"merge_method": "SQUASH",
				"min_entries_to_merge": 1,
				"min_entries_to_merge_wait_minutes": 0
			}
		}
	]
}
```

The Validate workflow listens for `merge_group`. Enqueue only the queue change
first. Inspect the new queue run: it must show **Stamp merge queue tree** and
**Check the repository merge freeze** in the required gate. If the run uses an
older workflow, do not proceed with an unstamped cutover. Pause the queue and
restore the previous ruleset if the queue cannot run the required check.

### After the queued merge and its main handoff succeed

PUT to `/repos/kody-hq/kody/rulesets/25737416` again with the same body and this
additional object at the end of `rules`. This blocks direct pushes without
restricting the queue's own updates. Do not add bypass actors or a blanket
`update` restriction. Verify with GET that all three rules are active, then
resume normal queue use.

```json
{
	"type": "pull_request",
	"parameters": {
		"allowed_merge_methods": ["squash"],
		"dismiss_stale_reviews_on_push": false,
		"require_code_owner_review": false,
		"require_last_push_approval": false,
		"required_approving_review_count": 0,
		"required_review_thread_resolution": false
	}
}
```

If the main handoff fails, stop and read its logs. Do not direct-push or deploy
an unverified tree. Once the queue change is on `main`, turning off the merge
queue without rolling back the code strands new Deploys.

## Cutover test plan

- On PR Validate, compare a docs-only change with CLI, dev-runtime, and
  shared-input changes. Check Windows x64 and dev-runtime selection, confirm UI
  Verify gates every PR, and confirm all four E2E shards upload their blob
  reports. The merged E2E report should not delay the required check.
- Queue an unchanged-base same-repo PR and a moved-base PR. Confirm the first
  reuses only matching verification and the second runs the full suite. Check
  that the moved-base shadow and full verdict are visible separately, and that a
  shared-input change uses the full fallback. Gather two weeks of comparisons
  before considering any change in what gates merges.
- In a test repository or an approved window, set the freeze and show the
  required check rejects an entry. Clear it and re-enqueue. Verify an unreadable
  flag blocks the check as well.
- Verify the queued main push uses the matching archive from the queue and does
  not run the full suite. Exercise the missing-push watchdog and the
  missing-stamp failure in a test repository; neither should rebuild bundles
  after merge. Confirm Deploy still promotes and probes through its usual gate.
- Verify Nightly Validate runs the full suite including UI, macOS, Windows x64
  and Arm, and dev runtime. In a test repository hooked to `@kody/ci-cards` with
  the nightly repository check adapted for that repository, fail the nightly and
  confirm the GitHub completion event creates or updates one factory card per
  workflow and branch, and the freeze is set. Confirm that a green run resolves
  the CI card but leaves the freeze for an operator.
