# kody agent index

Kody is your agents' cloud. Open only the pointers for your task.

- Explore: [intent](./docs/contributing/project-intent.md),
  [architecture](./docs/contributing/architecture/index.md),
  [guides](./docs/guides/README.md), [all docs](./docs/contributing/index.md)
- Change code: [getting started](./docs/contributing/getting-started.md)
  (`npm run validate` gate), [principles](./docs/principles/index.md),
  [Cloud Agent VM](./docs/contributing/cloud-agents.md); reuse what exists in
  the [primitives catalog](./docs/contributing/architecture/primitives.yaml)
- UI: [components](./docs/contributing/ui-components.md),
  [ui:verify](./docs/contributing/ui-verify.md),
  [control-kody](./docs/contributing/control-kody.md)
- Security: [security](./docs/contributing/security.md)
- Workflow side effects: a workflow step that fails after a credentialed write
  is not retried, so packages need no duplicate-write guards; see
  [external writes and step retries](./docs/use/workflows.md#external-writes-and-step-retries)
- Docs: [documentation](./docs/contributing/documentation.md),
  [blog](./docs/contributing/blog.md)
- Ship: [skills](./.agents/skills/),
  [dependency PRs](./docs/contributing/dependency-overrides.md#dependency-bump-prs),
  [CI-only production deploys](./docs/contributing/rollback.md#ci-only-production-deploys)
