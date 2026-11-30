# 0106: One Effect-native application, cloud, and UI

- **Status:** proposed; supersedes 0105 when this design is accepted
- **Date:** 2026-11-30
- **Supersedes:** [0105](./0105-promise-helpers-lint-not-effect.md)

## Context

PR [#5702](https://github.com/kody-hq/kody/pull/5702) mechanically changed async
server functions into Effects while retaining `env`, database, and request
parameter threading. It excluded the UI and cloud provisioning and was evaluated
as another conversion experiment. That is not the architecture this decision
selects. Michael Arnaldi approved a complete Effect-native rewrite, including
Effect UI and Alchemy, delivered in one rewrite PR. The separate design
discussion is not permission to rewrite current production resources
experimentally.

## Decision

Kody's target is one typed application with multiple hosts:

- **Effect 4** owns domain services, dependencies, tagged failures, execution,
  application/runtime schemas, shared identity, and resource scopes.
- **Alchemy 2** owns the typed Cloudflare resource/binding graph and Stacks for
  local, preview, production, and CI deployment. Existing resources and their
  D1/Durable Object histories and identities are adopted, never recreated.
- **Effect UI** owns browser components, models/messages, commands/queries,
  streaming, routing, and server rendering. React, TanStack Start/Router/Query,
  and UI XState are removed from the application by the same rewrite.

Application services do not thread Cloudflare `Env`, `ExecutionContext`, or
ambient request objects through their business operations. Per-event identity
and organization access are explicitly scoped. Expected failures retain their
domain discriminant; defects retain `Cause`. Workflow graphs express their
concurrency and partial outcome. Cloud resources belong to their service Layer;
imports never provision infrastructure.

The final PR contains all Kody-owned server, cloud, browser, CLI and desktop
application changes, along with updated documentation and complete verification.
It does not retain a persistent Promise application behind an Effect façade.
User Dynamic Worker code remains an isolated user program, not a host framework
dependency. Public and stored contracts remain compatible unless separately
decided.

Follow the target [application](../effect-native-rewrite/application.md),
[cloud](../effect-native-rewrite/cloud.md),
[UI](../effect-native-rewrite/ui.md), and
[delivery](../effect-native-rewrite/delivery.md) specification. Those pages are
proposals until the implementation exists.

## Consequences

Supersede 0105's Promise-only direction. #5702 is not reused or merged. Its
preventing skipped-run, request-cache, opaque RPC handle, client-graph-leak and
slow-checker findings are required design/test coverage, not proof that a native
Effect service model has failed.

ADR 0105's startup thresholds are not an automatic veto on this target
architecture, but startup artifacts and measured impact remain required
evidence. Budgets are not raised just to make an unexamined graph pass. Preserve
preview deletion protection, DO ownership/data invariants, migration ledgers,
deployment ordering, source maps, and rollback safeguards through Alchemy
adoption. Manual production infrastructure mutation and blanket adoption are
excluded.

Effect UI and Alchemy implementations are pinned to exact reproducible builds;
experimental snapshots are not left floating. Missing framework support is
resolved by a carefully scoped adapter or upstream/workaround in this PR, never
by quietly leaving the old application architecture in place.
