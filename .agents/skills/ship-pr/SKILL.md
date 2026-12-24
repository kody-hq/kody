---
name: ship-pr
description: >
  Babysit a PR to done with the @kody-ops/ship-pr tick: tick the PR, read the
  focused step, fix / reply / decide, and tick again until done (merge or park,
  deploy, leftover friction, factory card report). Use when a pull request needs
  to be shepherded to done.
---

[Prepare checks](../../../docs/contributing/fast-deploys.md) while the change is
under review. Keep local-only work local. On an authorized PR, use one request
ID across restarts. In the examples, set `pr`, `risk` and `id` to the PR number,
its risk and the request ID. Before shipping, inspect with
`applySafeAutomations` set to false. A ready result never grants permission to
merge.

```bash
git fetch origin main
npm run ship:status -- ready --pr "$pr" --risk "$risk" --id "$id"
```

On "ship it", use the original message time including its time zone for
`requested_at`. Continue any checks already in progress.

```bash
npm run ship:status -- start --pr "$pr" --id "$id" --at "$requested_at"
```

Resume on GitHub events. Before an authorized merge or a tick that can merge,
fetch main and run
`npm run ship:status -- reserve --pr "$pr" --risk "$risk" --id "$id"`. If
another agent holds the reservation, wait for that merge and recheck. Resolve
feedback and stale checks first. Merge only the checked head before the
reservation expires. Save the returned `reservedUntil` as `reserved_until`.
Release that reservation even on error with
`npm run ship:status -- release --id "$id" --reserved-until "$reserved_until"`.
If exact reuse is unavailable, keep the usual reviews, checks and full
verification on main. Turn `applySafeAutomations` on only for a tick authorized
to merge.

```bash
npx @kodycodes/cli execute --org kody-ops \
  --credential github=github-kody-bot \
  --code 'import run from "kody:@kody-ops/ship-pr/tick"; export default (p) => run(p)' \
  --params '{
    "prUrl": "https://github.com/OWNER/REPO/pull/N",
    "risk": "medium",
    "applySafeAutomations": false
  }'
```

If the CLI says `No login stored for org "kody-ops"`, add a kody-ops org login:
on the kody-ops org MCP connection call `cliCredentialBootstrap` and run the
`cli_command` it returns (see
[prefer-local-cli-execute](../prefer-local-cli-execute/SKILL.md)), or run
`npx @kodycodes/cli login --org kody-ops`. That login becomes the default org,
so pass `--org <your-org>` for packages in your personal org.

Follow what it returns, re-ticking until `exit.done`. The PR also shows up as a
card on the factory board, so anyone can see where it is.

Run every follow-up tick suggests (`decide`, `reply-review`, `reply-comment`,
`review-sort`, `merge`) from `kody:@kody-ops/ship-pr/*` with `--org kody-ops`
and `--credential github=github-kody-bot` (because `kody-ops` has multiple org
GitHub credentials). Decisions live in the package that recorded them, so a
`kody:@kentcdodds/ship-pr/decide` call is invisible to the kody-ops tick and
leaves it stuck. If the kody-ops tick errors, the old
`kody:@kentcdodds/ship-pr/*` (run with `--org kentcdodds`, same params) still
works: run the loop there, and file friction on `@kody-ops/kody-factory`.

On merge or restart, run `npm run ship:status -- sync --pr "$pr" --id "$id"`. If
`checkMain` is true, investigate the main watchdog and check for an existing run
before any recovery. Verify the release and the changed behavior before calling
it live. For public text, run
`npm run ship:status -- verify --pr "$pr" --id "$id" --page "$page" --expect "$text"`.
Choose exact text specific to the change. For other changes, omit `--expect` to
get the current `commit` (exit 2). If the API Worker ships without the site, use
`--target api` instead of `--page` on both calls to `verify`. If only Jobs,
Highlight or the push queue changed, omit both flags and use the successful
Worker checkpoint. When any of those Workers ship with the site or API, omit
`--expect` and save the returned `workerCheckpoint` too. Test each affected
Worker and record the commits, checkpoint and results on the factory card.
Repeat `verify` with `--verified-commit "$commit" --evidence "$card_url"`. Add
`--verified-api-commit "$apiCommit"` when both the site and API ship, and
`--verified-worker-checkpoint "$workerCheckpoint"` whenever the first call
returned it. If the recheck finds a new commit or checkpoint, get the current
versions and test again. Include the ID, timings, evidence and any block or
failure from `npm run ship:status -- report --id "$id"` in the summary.

For the report step, even when using the fallback, post the summary to the
factory card with `kody:@kody-ops/kody-factory/cards/report` via
`npx @kodycodes/cli execute --org kody-ops`. Set `summary` to the report text
and `outcome` to the result (for example, `"shipped"` for a merged PR). `prUrl`
finds the card; pass `cardId` when known. If no card is linked, pass
`create: {}` to file one quietly and post the report there. Do not post ship
summaries to Discord.

- **Risk:** pick `low`, `medium`, or `high` yourself. High means auth, secrets,
  billing, data migrations, destructive changes, or anything hard to undo.
- **Merge:** auto-merge low and medium once CI is green and valid reviewer
  feedback is handled. High waits for Kent unless he explicitly said to merge.
- **Migrations:** right before merging a PR that adds files under
  `packages/worker/migrations/`, run
  `git fetch origin main && node tools/check-migration-prefix-against-main.ts`.
  PR CI compares against the merge base, so a prefix another PR already took on
  `main` merges green and then fails main Validate. If it fails, rename the
  migration and its ledger entry, push, and wait for CI before merging.
