# Using Kody

Start with [What is Kody?](../guides/what-is-kody.md) to choose a task. This
page indexes the MCP field reference. For development, see
[Contributing](../contributing/index.md).

## Catalog

Use [kody.codes/docs](https://kody.codes/docs), `/docs/<slug>.md`,
[`/llms.txt`](https://kody.codes/llms.txt), or
`search({ entity: "guide:{id}" })`. They share the
[same guide source](../guides/README.md).

## Links to your own pages

Use `/@me/-/<page>` for your settings, secrets, agents, or profiles. It
redirects to your account after sign-in. A team workspace uses
`/@<slug>/-/<page>`. See
[Organizations](../guides/organizations.md#link-to-your-own-pages-with-me) for
links to grants, integrations, and
[managing an existing subscription](../guides/organizations.md#existing-subscriptions).
For the separate Files allowance, see
[Storage and uploads](../guides/files.md#storage-and-uploads).

## Field reference

- **Connect and run:** [Host setup](./connect-your-agent.md),
  [external MCP servers](./mcp-client-servers.md),
  [first steps](./first-steps.md), [search](./search.md),
  [execute](./execute.md), [workflows](./workflows.md),
  [raw MCP content blocks](./raw-content-blocks.md).
- **Build and publish:** [Packages](./packages.md),
  [community packages](./community-packages.md), [plain repos](./repos.md),
  [repo sessions](./repo-sessions.md), [app fetch](./app-fetch.md).
- **Automate:** [Email](./email-primitives.md),
  [inbound webhooks](./webhooks.md),
  [synthetic event dispatch](./synthetic-event-dispatch.md),
  [activity](./activity.md), [waiting](./waiting.md).
- **Access and accounts:** [Credentials and approval](./secrets-and-values.md),
  [memory](./memory.md), [mutation confirmations](./mutating-actions.md),
  [privacy](./privacy.md), [terms](https://kody.codes/terms),
  [pricing](https://kody.codes/pricing).
- **Run on your own machines:** [Execution contexts](./execution-contexts.md).
- **Experiments:** [profiles](./profiles.md),
  [package skills](./package-skills.md), [MCP Events](./mcp-events.md),
  [Files](./files.md), [MCP Tasks](./mcp-tasks.md). Toggle at
  `/account/experiments` or with `experimentList` / `experimentSet`.
- **Get help:** [Troubleshooting](./troubleshooting.md),
  [Discord](https://kody.codes/discord) (Kody account required),
  [Community Project mark](./community-project-mark.md).

## Contributing to these docs

Authors and maintainers follow
[Documentation principles](../contributing/documentation.md). Usage pages stay
short; the MCP server favors concise tool descriptions and puts detail where it
belongs after each tool runs.
