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
- Docs: [documentation](./docs/contributing/documentation.md),
  [blog](./docs/contributing/blog.md)
- Ship: [skills](./.agents/skills/),
  [dependency PRs](./docs/contributing/dependency-overrides.md#dependency-bump-prs),
  [CI-only production deploys](./docs/contributing/rollback.md#ci-only-production-deploys)

When authoring a Kody package, declare every credential it uses in
`package.json#kody.credentials` and give each a description. The publishing
agent certifies that the list is complete, including every name the package can
compute. Kody seals the declarations at publish and checks credential use at
runtime. See [package authoring](./docs/guides/package-authoring.md).
