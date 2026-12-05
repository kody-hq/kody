# Contributing to Kody

Documentation for people and agents **developing this repository**: setup, code
style, tests, MCP capabilities, and runtime architecture.

## Setup and workflow

- [Engineering principles](../principles/index.md) (including
  [error prompt for agents](../principles/error-prompt-for-agents.md))
- [Getting started](./getting-started.md), [project intent](./project-intent.md)
- [Decision records](./decisions/index.md) (steering veto list: product-shaped
  nos and durable constraints — not an ADR-per-PR log)
- [Inbound contributions](./inbound-contributions.md) (CLA for patches to this
  repository)
- [Setup](./setup/index.md),
  [environment variables](./environment-variables.md),
  [setup manifest](./setup-manifest.md)
- [Manual PR preview testing](./preview-manual-testing.md)
- [Execution context e2e on previews](./execution-context-e2e.md) (Linux, macOS,
  Windows daemon check)
- [Preview migration rehearsal](./preview-migration-rehearsal.md) (seed,
  snapshot, migrate, verify, restore on a branch preview; operator/CI only)
- [Risky migration playbook](./risky-migration-playbook.md) (expand, backfill,
  activate, verify, roll back)
- [control-kody](./control-kody.md) (Feature Map + CLI; daily
  `@kentcdodds/verification-skill-maintain`)
- [UI verify](./ui-verify.md) (`npm run ui:verify`: gallery and key pages, axe,
  keyboard focus, visual baselines; run before calling UI work done)
- [UI audit](./ui-audit.md) (`npm run ui-audit`: scale seed, layout checks at
  1440 and 390 in light and dark, baseline of known findings)
- [UI mockups](../../packages/worker/start/mockups/README.md) (`/dev/mockups`:
  proposed UI from real components, light and dark, local dev only)
- [UI components](./ui-components.md) (shared Button, Field, form controls; lint
  rules that keep raw controls out)
- [Optional Cloudflare offerings](./cloudflare-offerings.md)
- [Cursor Cloud Agent notes](./cloud-agents.md)
- [Nx remote cache](../../packages/nx-cache/readme.md) (self-hosted HTTP cache
  shared by agents and CI)
- [Harness engineering](./harness-engineering.md) (agent-first loop, promoting
  lessons into checkers before should-lists)
- [Cleanup after migrations](./cleanup-after-migrations.md) (drop leftovers in
  the same change, or open a GitHub issue)
- [Planned breaking changes](./planned-breaking-changes.md) (leftovers that
  still work and will be removed later, including `kody_id` / `kody.id`)
- [Release notes](./release-notes.md) (PR bodies / Discord; **May break
  packages** heading)
- [Writing blog posts](./blog.md) (category, series, frontmatter schema)
- [Friction log](./friction-log.md) (when/where/how-to-fix policy; friction
  cards and the nightly card run at
  [@kody/kody-factory](https://kody.codes/@kody/kody-factory))
- [Repo health](./repo-health.md) (CI + in-repo budgets: AGENTS.md cap, Validate
  unit-job timing, ship-pr review-bot sort)
- Local CLI execute (when, command, failure):
  [guide:local_execute](../guides/local-execute.md) and
  [prefer-local-cli-execute](../../.agents/skills/prefer-local-cli-execute/SKILL.md).
  Changing `@kodycodes/cli` (it lives in `packages/cli`; merges to `main`
  publish through `.github/workflows/publish-cli.yml`):
  [Changing the CLI](./cloud-agents.md#changing-the-cli)
- PR system recaps (visual plan/recap blocks in PR descriptions):
  [visual-recap skill](../../.agents/skills/visual-recap/SKILL.md)
- [Desktop Electron shell](../../packages/desktop/README.md) — production
  downloads:
  [kody-hq/kody-desktop releases](https://github.com/kody-hq/kody-desktop/releases/latest)
  (canonical) or [https://kody.codes/download](https://kody.codes/download)

## Code and tooling

- [Code style](./code-style.md), [TypeScript setup](./typescript-setup.md)
- [Request handlers](./request-handlers.md) (zod at the edge, deadlines, typed
  failures)
- [Import boundaries](./import-boundaries.md) (enforced app / MCP / worker /
  universal layering)
- [Oxlint JS plugins](./oxlint-js-plugins.md) (custom lint rules, scoped
  overrides, file-size ratchet)
- [Dependency overrides](./dependency-overrides.md) (why each root `overrides`
  entry exists)
- [Explicit state machines](./state-machines.md) (lifecycle graphs and SQL
  guards)
- [Web app rendering and server state](./tanstack-start.md)
  ([flows](./tanstack-start-flows.md),
  [HTTP contracts](./tanstack-start-http-contracts.md))
- [Remix utilities and package apps](./remix.md) (cookies, schemas, optional
  package-app framework; origin HTTP is Start)
- [No-flash navigation](./no-flash-navigation.md) (load-before-commit router;
  `loadPageQuery` / `usePageQuery` keep the previous page until the next one is
  ready)
- [Cloudflare Agents SDK usage](./cloudflare-agents-sdk.md)

## Testing

- [Writing tests](./writing-tests.md) (whether and where to add a test)
- [Test runners](./test-runners.md) (flavor matrix, running one file, harness)
- [End-to-end testing](./end-to-end-testing.md)
- [Web app performance](./app-performance.md) (measure a change: round trips,
  navigation, bundles; links to production timing and replica reads)
- [Weekly site performance](./weekly-site-perf.md),
  [MCP latency bench](./latency-bench.md), dated
  [performance snapshots](./performance/)
- [Mock API servers](./mock-api-servers.md)
- [Package discovery routing evaluation](./package-discovery-evaluation.md)

## Packages and MCP

- [Packages and manifests](./packages-and-manifests.md)
- [Package sharing](../guides/package-sharing.md) (org access grants and
  invites;
  [0067](./decisions/0067-cross-org-grants-replace-shares-and-platform-accounts.md))
- [`packageStorage()` grants and stamp-aligned secrets](./package-storage-static-imports.md)
  (stamp/grant model when imports resolve only in the caller's org)
- [Package codemods](./package-codemods.md) (contract, engine, rollout;
  [catalog](./package-codemod-catalog.md) of each registered codemod)
- [Public packages](./community-packages.md)
- [Internet-visible packages](./internet-visible-packages.md) (forkable vs
  internet-visible; capability approval; ADR 0069)
- [Inbound webhooks](../use/webhooks.md) (external HTTP knock)
- [Adding capabilities](./adding-capabilities.md)
- [Search entity plugins](./search-entity-plugins.md) (plugin module + registry,
  result/detail unions, list markdown, detail routing, public type lists)
- Execute patterns: [Cloudflare API v4](./execute-patterns/cloudflare-api-v4.md)

## Security and operations

- [Security](./security.md),
  [2026-09-16 codebase audit](../audits/2026-09-16-codebase-audit.md),
  [secret host approval](./secret-host-approval.md),
  [secret providers](./secret-providers.md),
  [secret rotation](./secret-rotation.md), [social login](./social-login.md)
- [Use-case measurement](./acquisition-measurement.md) (page analytics, signup
  attribution, and launch checks).
- [Operator accounts](./operator-accounts.md) (third-party services, secret
  names, recovery)
- [Production backup and disaster recovery](./disaster-recovery.md)
- [Dead-letter queues](./dead-letter-queues.md) (admin list, peek, replay, ack,
  and purge; safety rules)
- [Production rollback](./rollback.md)
- Ops runbook: [account write-lease repair](./account-write-lease-repair.md)
- Ops runbook: [org resource transfer](./org-resource-transfer.md)

## Architecture

- [Architecture](./architecture/index.md) — production worker fleet, request
  lifecycle, [authorization](./architecture/authorization.md) (RBAC)
- [Files collaboration spike](./architecture/file-collaboration-spike.md) (local
  spike, not wired to production)
- [CLI streaming gateway-fetch contract](./contracts/cli-streaming-gateway-fetch.md)
  — native Open API hop for local `kody.gatewayFetchStream`
- [CLI local credential runtime](./contracts/cli-local-credential-runtime.md) —
  ad hoc `credential()` / `credentials()` on CLI host `kody:runtime`
- [Credential mappings API contract](./contracts/credential-mappings-api.md) —
  creation links, credentials list, package mappings, approval, runtime links
- [Follow CLI contract](./contracts/follow-cli.md) — `kody follow add` /
  `kody follow list` mapped to `followAdd` / `followList`

Served usage docs are [`docs/guides/`](../guides/README.md) (`guide:{id}`,
[kody.codes/docs](https://kody.codes/docs)). MCP field reference is
[`docs/use/`](../use/README.md). How we write and maintain those pages (and
contributing docs) is covered in [Documentation principles](./documentation.md)
(prefer a checker over a should-list).
