# kody agent index

Kody is your agents' cloud. Open only the pointers for your task.

Run focused checks locally and leave full validation to CI. Keep hooks enabled.
Give each local test run its own ports, Cloudflare registry and state as
described in [checks](./docs/contributing/setup/checks.md). Keep unrelated
changes separate. For authorized shipping, follow
[ship-pr](.agents/skills/ship-pr/SKILL.md) and merge as soon as the required
checks, review and reservation allow.

- Explore: [intent](./docs/contributing/project-intent.md),
  [architecture](./docs/contributing/architecture/index.md),
  [guides](./docs/guides/README.md), [all docs](./docs/contributing/index.md)
- Change code: [getting started](./docs/contributing/getting-started.md) and
  [focused checks](./docs/contributing/setup/checks.md),
  [principles](./docs/principles/index.md),
  [Cloud Agent VM](./docs/contributing/cloud-agents.md); reuse what exists in
  the [primitives catalog](./docs/contributing/architecture/primitives.yaml)
- UI: [components](./docs/contributing/ui-components.md),
  [ui:verify](./docs/contributing/ui-verify.md),
  [control-kody](./docs/contributing/control-kody.md)
- Security: [security](./docs/contributing/security.md)
- Docs: [documentation](./docs/contributing/documentation.md),
  [blog](./docs/contributing/blog.md), [credentials](docs/guides/credentials.md)
- [Prepare checks](docs/contributing/fast-deploys.md),
  [ship](.agents/skills/ship-pr/SKILL.md),
  [dependency PRs](./docs/contributing/dependency-overrides.md#dependency-bump-prs),
  [CI-only production deploys](./docs/contributing/rollback.md#ci-only-production-deploys)
