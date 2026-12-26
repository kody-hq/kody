---
name: ship-pr
description: >
  Babysit a PR to done with the @kody-ops/ship-pr tick: tick the PR, read the
  focused step, fix / reply / decide, and tick again until done (merge or park,
  deploy, leftover friction, factory card report). Use when a pull request needs
  to be shepherded to done.
---

```bash
pnpm dlx @kodycodes/cli execute --org kody-ops \
  --credential github=github-kody-bot \
  --code 'import run from "kody:@kody-ops/ship-pr/tick"; export default (p) => run(p)' \
  --params '{
    "prUrl": "https://github.com/OWNER/REPO/pull/N",
    "risk": "medium",
    "applySafeAutomations": true
  }'
```

If the CLI says `No login stored for org "kody-ops"`, add a kody-ops org login:
on the kody-ops org MCP connection call `cliCredentialBootstrap` and run the
`cli_command` it returns (see
[prefer-local-cli-execute](../prefer-local-cli-execute/SKILL.md)), or run
`pnpm dlx @kodycodes/cli login --org kody-ops`. That login becomes the default
org, so pass `--org <your-org>` for packages in your personal org.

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

For the report step, even when using the fallback, post the summary to the
factory card with `kody:@kody-ops/kody-factory/cards/report` via
`pnpm dlx @kodycodes/cli execute --org kody-ops`. Set `summary` to the report
text and `outcome` to the result (for example, `"shipped"` for a merged PR).
`prUrl` finds the card; pass `cardId` when known. If no card is linked, pass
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
