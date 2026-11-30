# Full rewrite delivery

**Status: target specification; not implemented.**

ADR 0106 proposes this direction. The implementation arrives as **one full
rewrite PR**. It is not a fresh benchmark or a maximum-file-count conversion. PR
#5702 measured its mechanical conversion, not this service/contract model; it is
retained as historical evidence, not the base branch.

This small specification PR precedes that PR for review. No partial cloud or UI
architecture is deployed by these specifications.

## Required competencies before domain conversion

Set up `effect`, `@effect/language-service`, selected Alchemy 2 and Effect UI
builds with exact versions. Add typecheck, lint, reference tests and developer
examples for the target architecture before bulk domain work. CI checks run on
all rewrite diffs, not as a one-off optional report.

1. A service Layer exposes business methods with requirements resolved at
   construction and has request-independent isolate resources separated from
   request-specific services.
2. A single reference job command uses explicit concurrency, typed failure and
   partial outcome, bounded dependency operations, and `RunRecorder` spans.
3. A queue outcome test preserves ack/retry, terminal failure and replay policy;
   a DO opaque handle participates without structural hashing.
4. Overlapping requests with different orgs/identity in one isolate show no
   request I/O derivation or authorization crossover.
5. A public/persisted schema round-trip checks old bytes, exact unknown-field
   policy, output JSON and failures.
6. A Cloudflare Worker program produces its typed bindings through its Layer and
   imports without executing deployment operations. Plan/apply stage selection
   is explicit and the `Scope` lifecycle behaves through a response, stream, and
   background effect.
7. A complete jobs/activity Effect UI route demonstrates SSR, route/query
   models, cancellation, optimistic behavior, streaming, keyboard access and
   host/client Layer substitution.

These competencies may be tiny runnable units inside the one branch. They fail
closed when the chosen framework version cannot express a required production
contract; they are not "completion by example" gates that excuse other domains.

## One-PR implementation sequence

### 1. Foundation and language tooling

- Pin dependencies; provide Effect language service configuration for each
  application TypeScript project, without slowing unrelated artifact builds.
- Encode the architecture in local examples and lint/type rules: no Effect used
  as Promise/boolean, no floating/unexecuted Effect, no domain runners, no stray
  `Effect<Effect>`, forbidden unsafe Promise/I/O boundaries, no UI/server graph
  crossings, no raw cloud environment parameters in application services.
- Retain the existing `kody-custom/no-bare-effect` rule; it concerns React's
  `useEffect` and is removed only when the old UI implementation is removed.
- Author contract/error/scope conventions and test layers. Convert shared
  identity, authorization, telemetry and SQL abstractions into services rather
  than helpers that wrap every call in `Effect.tryPromise`.

### 2. Reference capability graph and schemas

- Jobs and scheduler graph first: identity/access, package/source inspection,
  entitlement, persistence, indexing, audit, alarm/lease, execution/run records,
  serialization lineage and typed command results.
- Effect Schema contracts for MCP/OpenAPI/shared jobs, queue lane names,
  workflow payloads and persistent job records, with exact wire compatibility
  fixtures.
- Alchemy `JOBS_DB`, `JobManager`, queues and `HOST`/`JOBS` bindings compose
  through owning Layers without changing their live location/namespaces.
- Jobs Activity/browser user flows establish the UI architecture; follow with
  webhooks and enablements to exercise an independent asynchronous invocation
  family through the shared execution/identity services.

### 3. All product domains

Split the implementation by coherent service graphs, not arbitrary file-size
batches. Each owner deletes the corresponding Promise application graph and
carries transports/tests with it:

- identity, organizations, authorization, profiles, grants and admin;
- credentials, secrets, profile providers, integrations, OAuth and tokens;
- packages, repositories, artifacts, publishing, communities and capability
  registry/search including generated JSON Schema/type-text artifacts;
- package invocation, execution contexts, run records, package app authority,
  storage/realtime sessions, workflows and webhooks/enablements;
- jobs/scheduling and platform event flows;
- email/inbound email, notifications, waiting/onboarding;
- entitlements, billing, usage, org accounts and audit;
- memories, files/viewers/collaboration, follows, feedback and status surfaces;
- backup/restore, retention/purge, rate limits, observability, scheduled lanes
  and other administration/ops surfaces;
- docs/guides/blog content readers and highlighter/API/status/nx-cache/backup
  operational Workers.

Migrate pure utilities only when their role changes; do not add Effect to pure
functions merely to increase a conversion percentage. Compile every graph as it
lands; do not accept inter-domain unexecuted Effect TODOs as work-in-progress
architecture.

### 4. Every host and external adapter

Rewrite Cloudflare entries, routes, MCP, OpenAPI, email/queues, scheduled lanes,
Durable Objects, WorkerEntrypoint/RPC service contracts, CLI and desktop
composition. Third-party callbacks keep their required host signatures inside a
thin adapter. User Dynamic Worker bundles remain isolated user programs rather
than Effects automatically shipped into every user's dependency graph.

### 5. Effect UI and API contracts

Complete the UI component/route inventory in [UI](./ui.md), replacing the legacy
frontend server/client stack. Generate MCP/OpenAPI/CLI contracts from the shared
Effect schemas. Compare public shapes and stored records against frozen
pre-rewrite fixtures, including error bodies and capability metadata.

### 6. Alchemy production readiness and closure

Complete preview Stack adoption and migration rehearsal, production no-change
plan, deployment artifact/source map/startup checks, deployment ordering and
rollback rehearsal. Delete former imperative provisioning/config-generation
paths only once their checks and roles have replacements; no stale runbook
continues naming Wrangler configuration as the new source of truth.

Update current architecture docs, references under `docs/contributing`,
specialist UI/deploy guides and affected ADR cross-references to describe what
the code actually does. Preserve this folder as pointed historical design or
replace it with only links still needed; avoid long-term stale implementation
details.

## Required evidence

### Static and automated application checks

- Existing authoritative `npm run validate` on final code: formatting, lint,
  TypeScript, Node tests, Workers tests, UI/MCP E2E, generated contracts, docs,
  structure, dependency and migration checks.
- Effect language service plus syntactic checks demonstrate rejection of
  skipped-run/thenable/truthiness/nested-Effect cases and stale React/Wrangler
  paths after closure.
- Compatibility corpus checks input/output round trips, OpenAPI, MCP schemas,
  CLI-openapi generated artifacts, queues/workflows, stored JSON/columns,
  inherited lineages and URL forms. Security-sensitive contracts such as
  org-scoped requests, enablements, grant narrowing and profile denials keep
  their negative tests, not only happy-path decoded output.
- New typed service tests exercise actual workflows, with deterministic Clock,
  fault substitution, dependency spies, parallel work interleavings and
  failure-cause/deadline/cancellation/resource cleanup assertions. Tests are not
  weakened to adapt output to the rewrite.

### Cloudflare and operational checks

- Complete preview fleet exercises MCP execute, web actions/API tokens, CLI
  login/execute, package invocation, job creation/due execution/run-now, webhook
  delivery, email, files/realtime, billing/entitlements safeguards,
  backup/status operations, cron/queue behavior and relevant admin paths.
- Workers with multiple isolated orgs run overlapping Effects and binding/RPC
  calls. Assert log and run-record attribution, access decisions, scoped data,
  finalization and absence of cached service/permission carryover.
- Exercise deployments with same-process Errors crossing RPC, timeouts,
  overlapping queue retries and replay/idempotency cases. Test cloud production
  jurisdiction restrictions and named-object ownership in the deployment
  plan/test.
- A complete no-op production plan after adoption proves no resource
  replacement, D1 ledger replay, DO re-transfer/deletion, secret mutation or
  unsafe naming. Test secret redaction, stage separation and preview cleanup
  protection directly.
- Artifact manifest, source maps, worker-startup/byte budgets and all actual
  production Worker entrypoints remain covered. Record measured deltas; do not
  automatically raise the budget. Large regressions are debugged and addressed
  architecturally (lazy declarations, graph separation, startup evaluation)
  rather than declared a necessary consequence of the toolkit.

### Browser checks

- Server-side render, hydrate and navigate to every route family; test races,
  failures, invalid credentials, org switches, back/forward, forms and streams.
- Full accessibility/keyboard/mobile/desktop UI verification against the actual
  app; approved visual baselines and significant behavior comparisons are
  attached to the PR.
- No browser bundle imports of Worker-only/secret modules. Production artifact
  browser payload and representative interaction timings are recorded.

### Review and completion

- A clean-reading review checks that code calls services rather than carrying
  environment context; an independent security review examines every org/source
  scope boundary and adoption destructive plan.
- No untracked migration leftovers or open "we can remove this after" lanes.
  Safe old code is deleted in this PR. An unavoidable deferred platform cleanup
  must have its own ADR-accepted reason and tracked issue; it must not be a
  second core architecture intentionally left running.
- The final PR contains its schema/infra contract report, complete checks,
  preview evidence and rollback plan. It merges as the complete architecture,
  not because most files compile.
