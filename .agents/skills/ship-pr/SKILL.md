---
name: ship-pr
description: >
  Shepherd a PR through CI and review, merge or park it, verify deployment, and
  send the ship summary. Use when a PR needs active follow-through.
---

Find the team factory package from the
[factory runbook](../../../docs/contributing/friction-log.md). Substitute its
org and package address, and repeat the tick until `exit.done`:

```sh
npx @kodycodes/cli execute --local --org '<factory-org>' \
  --invoke 'kody:@<factory-org>/<factory-package>/ship-pr/tick' \
  --params '{"prUrl":"https://github.com/OWNER/REPO/pull/N","risk":"medium","applySafeAutomations":true}'
```

If no org credential is stored,
[bootstrap from that org's MCP connection](../prefer-local-cli-execute/SKILL.md)
or run `kody login --org <factory-org>`. The login sets the active org.

Run the returned follow-ups (`decide`, `reply-review`, `reply-comment`,
`review-sort`, `merge`) from the same package so the tick sees their state. Use
the legacy ship-pr package in
[Repo health](../../../docs/contributing/repo-health.md) for `send-summary`, or
for the whole loop if the factory fails. Do not mix decisions across packages;
file factory failures as friction.

- Low and medium risk may merge after CI and valid review feedback. High risk
  (auth, secrets, billing, migrations, destructive or hard-to-undo changes)
  needs maintainer approval.
- Before merging a new migration, run
  `git fetch origin main && node tools/check-migration-prefix-against-main.ts`.
  If it fails, rename the migration and ledger entry, push, and wait for CI.
