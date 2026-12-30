# Contributing to Kody

Docs for people and agents changing this repository. Served product docs live in
[`docs/guides/`](../guides/README.md) (`guide:{id}`,
[kody.codes/docs](https://kody.codes/docs)); the MCP field reference is
[`docs/use/`](../use/README.md).

## Start here

- Run it and verify: [getting started](./getting-started.md)
  (`pnpm run validate` is the gate), [setup](./setup/index.md),
  [Cloud Agent notes](./cloud-agents.md).
- What and why: [project intent](./project-intent.md),
  [principles](../principles/index.md), [decision records](./decisions/index.md)
  (product-shaped nos and durable constraints, not an ADR per PR).
- How it runs: [architecture](./architecture/index.md),
  [security](./security.md).
- Reuse before adding: [primitives map](./architecture/primitives.yaml).

## Setup and workflow

- [Environment variables](./environment-variables.md),
  [setup manifest](./setup-manifest.md),
  [optional Cloudflare offerings](./cloudflare-offerings.md),
  [Nx remote cache](../../packages/nx-cache/readme.md),
  [prepare checks and verify a release](./fast-deploys.md)
- Previews: [manual PR preview testing](./preview-manual-testing.md),
  [execution context e2e](./execution-context-e2e.md),
  [preview migration rehearsal](./preview-migration-rehearsal.md)
- UI: [control-kody](./control-kody.md), [UI verify](./ui-verify.md)
  (`pnpm run ui:verify`), [UI audit](./ui-audit.md),
  [UI components](./ui-components.md),
  [UI mockups](../../packages/worker/start/mockups/README.md)
- Process: [harness engineering](./harness-engineering.md),
  [cleanup after migrations](./cleanup-after-migrations.md),
  [planned breaking changes](./planned-breaking-changes.md),
  [release notes](./release-notes.md), [friction log](./friction-log.md),
  [repo health](./repo-health.md),
  [inbound contributions](./inbound-contributions.md) (CLA)
- Writing: [documentation](./documentation.md), [blog posts](./blog.md)
- CLI: [guide:local_execute](../guides/local-execute.md),
  [prefer-local-cli-execute](../../.agents/skills/prefer-local-cli-execute/SKILL.md),
  [changing the CLI](./cloud-agents.md#changing-the-cli) (`packages/cli`,
  published by `.github/workflows/publish-cli.yml`)
- PR recaps: [visual-recap skill](../../.agents/skills/visual-recap/SKILL.md)
- [Desktop Electron shell](../../packages/desktop/README.md)
- [Phone apps](../../packages/mobile/README.md)
  ([releases](https://github.com/kody-hq/kody-desktop/releases/latest),
  [kody.codes/download](https://kody.codes/download))

## Code and tooling

- [Code style](./code-style.md), [TypeScript setup](./typescript-setup.md),
  [import boundaries](./import-boundaries.md),
  [oxlint JS plugins](./oxlint-js-plugins.md)
- [Request handlers](./request-handlers.md),
  [explicit state machines](./state-machines.md)
- Web app: [rendering and server state](./tanstack-start.md)
  ([flows](./tanstack-start-flows.md),
  [HTTP contracts](./tanstack-start-http-contracts.md)),
  [no-flash navigation](./no-flash-navigation.md), [Remix utilities](./remix.md)
- [Dependency overrides](./dependency-overrides.md),
  [Cloudflare Agents SDK](./cloudflare-agents-sdk.md)

## Testing and performance

- [Writing tests](./writing-tests.md), [test runners](./test-runners.md),
  [end-to-end testing](./end-to-end-testing.md),
  [mock API servers](./mock-api-servers.md)
- [Web app performance](./app-performance.md),
  [weekly site performance](./weekly-site-perf.md),
  [MCP latency bench](./latency-bench.md),
  [performance snapshots](./performance/)
- [Package discovery evaluation](./package-discovery-evaluation.md),
  [agent tooling evaluation](./agent-tooling-evaluation.md)

## Packages and MCP

- [Packages and manifests](./packages-and-manifests.md),
  [`packageStorage()` grants](./package-storage-static-imports.md),
  [package codemods](./package-codemods.md)
  ([catalog](./package-codemod-catalog.md))
- [Public packages](./community-packages.md),
  [internet-visible packages](./internet-visible-packages.md),
  [package sharing](../guides/package-sharing.md),
  [inbound webhooks](../use/webhooks.md)
- [Adding capabilities](./adding-capabilities.md),
  [search entity plugins](./search-entity-plugins.md),
  [execute pattern: Cloudflare API v4](./execute-patterns/cloudflare-api-v4.md)

## Security and operations

- [Security](./security.md),
  [2026-09-16 codebase audit](../audits/2026-09-16-codebase-audit.md),
  [secret host approval](./secret-host-approval.md),
  [secret providers](./secret-providers.md),
  [secret rotation](./secret-rotation.md), [social login](./social-login.md)
- [Operator accounts](./operator-accounts.md),
  [use-case measurement](./acquisition-measurement.md)
- Runbooks: [rollback](./rollback.md),
  [production deploy operations](./production-deploy-operations.md),
  [backup and disaster recovery](./disaster-recovery.md),
  [dead-letter queues](./dead-letter-queues.md),
  [account write-lease repair](./account-write-lease-repair.md),
  [org resource transfer](./org-resource-transfer.md),
  [package transfer](./package-transfer.md)

## Architecture and contracts

- [Architecture index](./architecture/index.md) (fleet, request lifecycle,
  [authorization](./architecture/authorization.md))
- [Files collaboration spike](./architecture/file-collaboration-spike.md) (not
  wired to production)
- Contracts:
  [CLI streaming gateway-fetch](./contracts/cli-streaming-gateway-fetch.md),
  [CLI local credential runtime](./contracts/cli-local-credential-runtime.md),
  [credential mappings API](./contracts/credential-mappings-api.md),
  [follow CLI](./contracts/follow-cli.md)
