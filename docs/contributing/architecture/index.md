# Architecture overview

How `kody` runs. Product intent (what it should become):
[project intent](../project-intent.md).

- Four product scripts plus edge and ops workers; origin owns no Durable Objects
  ([fleet](#production-worker-fleet)).
- Every request derives one `RequestContext`
  ([request context](./request-context.md)) and one access check
  ([authorization](./authorization.md)).
- Every data path is `userId` or org scoped ([security](../security.md)).
- Code entry points: [source of truth in code](#source-of-truth-in-code).

## Production worker fleet

Production is four product scripts, the `kody-api` edge, and independent ops
workers. Origin owns **zero** Durable Object classes
([ADR 0034](../decisions/0034-origin-owns-no-durable-objects.md)).

| Script                       | Public surface                         | Owns                                                                                                                                                                                                      | Binds                                                                        |
| ---------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `kody-production` (origin)   | `kody.codes`                           | TanStack Start website, MCP HTTP, OAuth, inbound email, queue consumers, `JobsHost`, `KodyApi`, `DynamicWorkerUsageTail`                                                                                  | Platform DOs, runtime DOs / workflows, `RUNTIME_WORKER`, `JOBS`, `HIGHLIGHT` |
| `kody-platform`              | `/__platform/health` only              | `MCP`, `McpClientHub`, `OAuthPurgeCoordinator`, `UserMeter`, `Mailbox`, `RepoSession`, `RepoSessionIndex`, `ExecutionContextSessionV1`, `StripePlanRefresh`, `KodyFetchGateway`, `DynamicWorkerUsageTail` | Shared D1/KV/R2/AI; runtime DOs for package work                             |
| `kody-runtime`               | `{user}.kody.run`; `/__runtime/health` | `StorageRunner`, `RunLog`, `PackageRealtimeSession`, `DynamicCallableWorkflow`, `KodyFetchGateway`, `DynamicWorkerUsageTail`, `PackageAppRuntimeBridge`                                                   | Platform DOs, `JOBS`                                                         |
| `kody-jobs`                  | no public hostname                     | `JobManager`, `JOBS_DB`, `kody-scheduled-dispatch`                                                                                                                                                        | `HOST` → origin `JobsHost`                                                   |
| `kody-highlight`             | no public hostname                     | TanStack Highlight tokenizer (`POST /highlight`)                                                                                                                                                          | —                                                                            |
| `kody-api`                   | `api.kody.codes`                       | Open API edge: CORS, rate limits, header strip, body cap                                                                                                                                                  | `KODY_API` → origin `KodyApi`                                                |
| `kody-api-docs`              | `api-docs.kody.codes`                  | Scalar OpenAPI docs UI; proxies live `/openapi.json`                                                                                                                                                      | HTTPS fetch → `api.kody.codes`                                               |
| `kody-status`                | `status.kody.build`                    | `StatusStore`                                                                                                                                                                                             | HTTP probes + `JOBS` service                                                 |
| `kody-nx-cache`              | `nx-cache.kody.codes`                  | R2 `kody-nx-cache`                                                                                                                                                                                        | —                                                                            |
| `kody-production-d1-backups` | operator-only                          | D1 backup / DR workflows                                                                                                                                                                                  | R2 `kody-production-backups`                                                 |

Local `pnpm run dev` attaches origin, platform, runtime, jobs, and highlight in
one Miniflare. Playwright `CLOUDFLARE_ENV=test` is the exception: Durable Object
classes run on the single `kody-test` script with no `script_name`.

UI/blog-only deploys upload origin and skip platform, runtime, and jobs.
Official guide markdown (`docs/guides/`, `packages/worker/src/guides/`) uploads
origin and platform because MCP `search({ entity: "guide:{id}" })` and
`codingGuideGet` bundle those files.

MCP `execute` resolves `KodyFetchGateway` from `ctx.exports` on `kody-platform`
(the `MCP` DO owner). Origin `POST /__maintenance/execute-smoke` is origin-only
(`notMcpExecute: true`) and does not prove MCP execute health. MCP execute
health on `status.kody.build` comes from a fleet heartbeat of successful
executes; the status worker runs at most one authenticated
`POST /__maintenance/mcp-execute-health` per hour only when no organic success
landed in the last minute.

### Package-app fleet (target topology)

Package apps are moving off `kody-runtime` onto a dedicated front, compute, and
state fleet. Both serving paths exist until the wildcard and `StorageRunner` cut
over; `tools/ci/package-app-wildcard-route.ts read` reports which script owns
`*.kody.run/*` today.

| Script                   | Entry (`packages/worker/src/`) | Role                                                                                                                                                                      | Reached by                                                              |
| ------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `kody-package-app-front` | `package-app-front.ts`         | Serves `{user}.kody.run`. Loads package apps through `APP_LOADER` and exports only its loopbacks: `PackageAppRuntimeBridge`, `KodyFetchGateway`, `DynamicWorkerUsageTail` | `*.kody.run/*` route (`-canary` copy on `workers.dev` for verification) |
| `kody-app-compute`       | `app-compute-worker.ts`        | Bundling, client builds, typecheck, and other heavy compute. No fetch handler, no user code evaluation, no user credentials                                               | `APP_COMPUTE` service binding from the front only (never from runtime)  |
| `kody-app-state`         | `app-state-worker.ts`          | Target owner of `StorageRunner`; owns `PackageAppRateLimitBucketV2` today when `KODY_USE_APP_STATE_LIMITER=true`. No HTTP route                                           | Durable Object namespace bindings (`script_name`)                       |
| `kody-runtime`           | `runtime-worker.ts`            | Still owns `StorageRunner`, `RunLog`, `PackageRealtimeSession`, and `DynamicCallableWorkflow`; previous `*.kody.run/*` owner and the rollback target                      | Front reaches its DOs and workflows by `script_name`                    |

- The front owns no Durable Objects or queue consumers. Its config is derived
  from the runtime config in `tools/ci/package-app-release.ts`: every DO and
  workflow binding points at `kody-runtime` by `script_name`, and queues are
  producers only.
- `StorageRunner` holds package data and must never be recreated. It stays on
  `kody-runtime` until the separately approved `transferred_classes` move to
  `kody-app-state`
  ([runbook](./runtime-worker-migration-runbook.md#future-storagerunner-transfer-not-part-of-the-limiter-cutover)).
- The sandbox wrapper every package app runs inside is built from
  `packages/worker/src/package-runtime/package-app-worker/` into one module
  string; per-app values reach it as a JSON config, never as generated code. The
  host side of that boundary is `PackageAppRuntimeBridge`, split by capability
  area under `package-runtime/package-app-bridge-*.ts` with
  `package-app-bridge-methods.ts` as the single sandbox allowlist.
- Queue consumers stay on origin. `pnpm run queue-consumers:check` fails when a
  wrangler config declares a consumer queue that `queue-handler.ts` does not
  route.

For an isolated test of the contracts behind a package, see the
[runtime compatibility checks](./runtime-worker-migration-runbook.md#check-a-replacement-runtime-in-isolation).

## Core docs

| Area                | Docs                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Requests            | [request lifecycle](./request-lifecycle.md), [request context](./request-context.md), [startup budget](./startup-budget.md), [invocation overhead guardrails](./invocation-overhead-guardrails.md)                                                                                    |
| Identity and access | [authentication](./authentication.md), [authorization](./authorization.md), [credentials](./credentials.md), [entitlements](./entitlements.md), [onboarding](./onboarding.md) (and [Waiting](../../use/waiting.md))                                                                   |
| Data                | [data storage](./data-storage.md) (placement rubric: [0002](../decisions/0002-data-placement.md)), [run records](./run-records.md), [usage metering](./usage-metering.md), [recap rollups](./recap-rollups.md)                                                                        |
| Surfaces            | [Open API](./open-api.md), [inbound webhooks](./webhooks.md), [MCP client servers](./mcp-client-servers.md), [OAuth integrations](./integrations.md), [execution contexts](./execution-contexts.md), [notifications](./notifications.md), [feature flags](./feature-flags.md)         |
| Deploy and recovery | [runtime worker runbook](./runtime-worker-migration-runbook.md), [platform worker runbook](./platform-worker-migration-runbook.md), [jobs worker runbook](./jobs-worker-migration-runbook.md), [rollback](../rollback.md), [cleanup after migrations](../cleanup-after-migrations.md) |

[Primitives map](./primitives.yaml) is the stable primitive taxonomy for the
visual-recap skill, not a changelog; docs and code stay the truth. Update it
only when a primitive is added, removed or reshaped (keep each `adrs` list in
sync). Classify paths with
`node .agents/skills/visual-recap/scripts/classify-primitives.mjs`; validate
with `pnpm run primitives:check`.

## OAuth integration host allowlist

The `createAuthenticatedFetch` helper (and its sandboxed prelude equivalent)
attaches a materialized OAuth bearer token to outbound requests. At that point,
the outbound token is not a credential reference the gateway fills, so the fetch
gateway's host-allowlist check cannot inspect it. To prevent token exfiltration
to arbitrary hosts:

- Before attaching the `Authorization` header, the helper resolves the
  integration's allowed host set from `requiredHosts` plus the host of
  `apiBaseUrl`.
- If the outbound request URL targets a host **not** in that set, the helper
  throws `IntegrationHostNotAllowedError` without making the network request and
  without including the token value in the error message.
- The reusable enforcement logic lives in
  `packages/worker/src/integrations/integration-host-allowlist.ts`
  (`assertIntegrationHostAllowed`, `getIntegrationAllowedHosts`).

This invariant must hold for any code path that materializes an integration
token and then attaches it to an outbound request. Host-side refresh via
`integrationTokenRefresh` materializes tokens only server-side and returns
metadata. See [OAuth integrations](./integrations.md).

## Source of truth in code

- Origin entrypoint: `packages/worker/src/index.ts` (dev/test and
  fresh/ambiguous production). Steady-state production and every preview origin
  use `packages/worker/src/production-worker.ts` from the generated deploy
  config (`tools/ci/production-resources.ts`, `tools/ci/preview-resources.ts`).
- Platform entrypoint: `packages/worker/src/platform-worker.ts`
- Runtime entrypoint: `packages/worker/src/runtime-worker.ts`
- Jobs entrypoint: `packages/jobs-worker/src/index.ts`
- Highlight entrypoint: `packages/highlight-worker/src/index.ts`
- App request handler: `packages/worker/start/http-entry.ts`
- HTTP protocol services: `packages/worker/start/server/protocol-handlers.ts`
  and `packages/worker/universal/routes.ts`
- Web document routes: `packages/worker/start/routes`
- OAuth handlers: `packages/worker/src/oauth-handlers.ts`
- MCP auth checks: `packages/worker/src/mcp-auth.ts`
- MCP capability catalog: domain modules under
  `packages/worker/src/mcp/capabilities/*/domain.ts`, merged list in
  `packages/worker/src/mcp/capabilities/builtin-domains.ts` (registry data from
  the committed sliced manifest under
  `packages/worker/src/mcp/capabilities/manifest/` loaded via
  `packages/worker/src/capability-manifest-module.ts`, handlers loaded per
  domain on first call), built by
  `packages/worker/src/mcp/capabilities/build-capability-registry.ts`
  (`buildCapabilityRegistryFromIndex()` for index-only registries and
  `buildCapabilityRegistry()` for full-schema registries), memoized for builtins
  via `getStaticCapabilityIndexRegistry()` / `getStaticRegistry()` and resolved
  per request via `getCapabilityRegistryForContext()` in
  `packages/worker/src/mcp/capabilities/registry.ts` (see
  [`../adding-capabilities.md`](../adding-capabilities.md)).
- Workflow runtime hub:
  `packages/worker/src/package-runtime/package-workflows.ts` defines the shared
  `DynamicCallableWorkflow` Cloudflare Workflow used by every runtime context.
  Runtime injection is wired through
  `packages/worker/src/mcp/run-kody-registry.ts` for bundled code and
  `packages/worker/src/package-runtime/package-app.ts` for package apps.
- Workflow step external writes: the fetch gateway records qualifying writes so
  a failed step can stop rather than repeat them. See
  [External writes and step retries](../../use/workflows.md#external-writes-and-step-retries)
  for behavior and
  [RunLog records and aggregates](#runlog-records-and-aggregates) for storage
  details.

### RunLog records and aggregates

The
[RunLog Durable Object](../../../packages/worker/src/run-records/run-log-do.ts)
stores run history, workflow write counts, and run-location aggregates.

- **Workflow writes:** the gateway passes `workflowStepRunId` for the step
  attempt (cloud) or its execution-context run (capability proxy).
  `recordExternalWrite` follows a bounded chain of parents and updates the
  running rows. A run finish preserves recorded writes when replacing metadata.
- **Run locations:** `locationDayCounts` reads counts by start day in UTC and
  finishing location. Finished top-level non-export runs count once. The schema
  migration seeds the aggregate from retained history.
