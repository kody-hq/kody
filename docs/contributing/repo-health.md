# Repo health

Budgets for this repository are enforced in CI and in-repo checkers. Agents run
`npm run validate` (and ship-pr for review-bot sort). There is no separate
package gate.

| Budget                    | Where it fails                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root `AGENTS.md` line cap | `.github/workflows/agents-md-cap.yml` (`CAP: 20` raw lines). It runs from `main` via `pull_request_target` and writes the 🗺️ AGENTS.md cap check on the PR head, so a PR cannot raise the cap for itself; a PR that edits that workflow fails the check. Do not add another AGENTS.md check.                                                            |
| Unit test time            | `tools/ci/run-unit-job.ts` warns at 700s for Node and 620s for Workers. The hard limits are 840s and 780s respectively, blocking PRs and merge groups and advisory elsewhere. A Workers shard gets one fresh runner if it exits with 124 or 137 at or after its deadline. Early exits and assertion failures fail immediately.                          |
| Review-bot comment sort   | [ship-pr](../../.agents/skills/ship-pr/SKILL.md) via `@kentcdodds/ship-pr` (Bugbot / Devin / Seer). Invalid findings get a short kody-bot reply; valid and unsure stay blockers unless a human or kody-bot reply cites the fixing commit or a wontfix, or a 7-day decision states why; unsure is never auto-dismissed from wording alone. Not a CI job. |

Do not delete or skip tests to stay under the unit-time budget. Watch overruns
warn; only a hard-ceiling overrun fails the PR job.

## Agent entry (review-bot sort)

The sort lives in the `@kentcdodds/ship-pr` Kody package (`./tick` embeds it):

```bash
npx @kodycodes/cli execute --local \
  --code 'import run from "kody:@kentcdodds/ship-pr/review-sort"; export default (p) => run(p)' \
  --params '{"prUrl":"https://github.com/kody-hq/kody/pull/123"}'
```

Classification only by default; pass `applyInvalidReplies: true` to post the
invalid replies. Gate Bugbot / Devin / Seer via `mustAddress`; CodeRabbit and
other reviewers are listed under `otherThreads`, unclassified.
