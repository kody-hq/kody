# kody Cloud Agent Guide

Start with [Cloud Agent VM setup](../docs/contributing/cloud-agents.md) and
[AGENTS.md](../AGENTS.md).

## Quick Reference

| Task                      | Command                 |
| ------------------------- | ----------------------- |
| Compose Cloud Agent hooks | `pnpm run hooks:ensure` |
| Start or reuse the origin | `pnpm run dev:ensure`   |
| Run the local gate        | `pnpm run validate`     |
| Apply auto-fixes          | `pnpm run validate:fix` |

## Services

`dev:ensure` prints the origin URL after `/health` passes (port 3742 if
available). Use `pnpm run dev` for an attached Vite session.

## Architecture

See [worker architecture](../docs/contributing/architecture/index.md) and
[Remix utilities](../docs/contributing/remix.md).

## Documentation

- [Test runners](../docs/contributing/test-runners.md) and
  [E2E tests](../docs/contributing/end-to-end-testing.md)
- [Prefer-local skill](../.agents/skills/prefer-local-cli-execute/SKILL.md) and
  [local execute](../docs/guides/local-execute.md) (`guide:local_execute`): use
  `kody login` interactively, `KODY_API_TOKEN` in headless CI.
