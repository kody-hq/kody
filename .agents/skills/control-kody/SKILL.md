---
name: control-kody
description: >
  Verify Kody routes and UI with a seeded origin, Feature Map, and deploy SHA.
---

# control-kody

Use this CLI for local proof before relying on a PR preview.

```sh
pnpm run control-kody -- doctor
pnpm run control-kody -- dev
pnpm run control-kody -- map waiting
pnpm run control-kody -- verify waiting
pnpm run control-kody -- health --origin https://kody.codes --sha <merge-sha> --wait
```

Use `request` for HTML/JSON, MCP/API or `execute` / `search --org` for fixtures,
and `browse` for signed-in interactions when UI is under test. Run
`pnpm run control-kody -- --help` for command syntax.

## Feature Map

Load one [feature note](./references/features/README.md). `verify <id>` runs its
GET/HEAD checks against the origin you select. After adding a route file, run
`pnpm run routes:generate`; `pnpm run feature-map:check` checks coverage.

## Seed users

Use the [control-kody guide](../../../docs/contributing/control-kody.md) for
seed login. For Cursor computer use, open `/login?redirectTo=<path>` in its
browser; it cannot attach to CLI Chromium. Public preview seeds cannot test
admin gates; use a local admin plus Workers or unit tests.

## Proof

Create data for the behavior you are testing. Use a
[PR preview](../preview-manual-test/SKILL.md) only for
[local limitations](../../../docs/contributing/cloud-agents.md#local-limitations),
such as real remote Artifacts. After merge, check the deployed SHA with
`health`.
