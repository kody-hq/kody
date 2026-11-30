# Effect-native rewrite: architecture specification

**Status: proposed target architecture; not implemented.**

This is the design contract for the single full-rewrite PR. It does not describe
Kody's current Promise, React, TanStack, or Wrangler implementation. Follow the
current [architecture](../architecture/index.md) when changing `main` before the
rewrite lands.

## Destination

Kody is one typed application with multiple hosts. Effect 4 is the application
model, Alchemy 2 describes and deploys its Cloudflare infrastructure, and Effect
UI is the browser application. The three choices form one design; keeping a
Promise application core or a separately imperative cloud would leave the
important seams unchanged.

- [Application](./application.md): schemas, services, identity, failures,
  composed execution, and host boundaries.
- [Cloud](./cloud.md): resource-owning Layers, Alchemy Stacks, adoption of
  existing infrastructure, and deployments.
- [UI](./ui.md): Effect UI components, routes, queries, subscriptions, and
  replacement of the React shell.
- [Delivery](./delivery.md): one-PR sequencing, contract preservation,
  verification, and completion criteria.

```text
               shared schemas and domain contracts
                              │
               Effect services and application programs
                              │
       ┌──────────────────────┼──────────────────────┐
       │                      │                      │
 Cloudflare adapters     Effect UI host         CLI host
 Alchemy Layers          browser runtime        Node runtime
       │                      │                      │
 Workers / DOs / D1      Query / Route / UI      terminal and IPC
```

## Goals

1. **Dependencies are explicit.** Application programs name their required
   services in their Effect types. Cloudflare environment bindings, ambient
   request state, vendor SDKs, and resource acquisition belong to Layers.
2. **Identity is required and scoped.** Every program derives its organization,
   actor, attribution, and credential through the request or inherited-run
   identity. Permissions are checked at one application boundary, with no second
   authorization implementation.
3. **Failures remain meaningful.** Tagged domain failures distinguish
   validation, authorization, absence, conflict, retryable infrastructure
   failure, and partial follow-up failure. Defects remain defects through
   `Cause`.
4. **Execution is described, not improvised.** Workflows declare bounded
   concurrency, deadlines, interruption, transaction scope, durable retries, and
   background lifetimes. Scheduling and queue consumers use the same programs.
5. **Contracts have one source of truth.** Effect Schema defines domain data,
   external payloads, persistent records, endpoints, capabilities, and UI
   queries. Compatibility projections live at edges, not throughout the core.
6. **Capabilities own their cloud requirements.** A service Layer selects its
   implementation and its required resources. Alchemy assembles that graph into
   Worker bindings and stage-specific infrastructure.
7. **Every host shares application programs.** Web, MCP, OpenAPI, CLI, service
   bindings, automation, and Effect UI invoke the same domain programs; each
   transport owns only protocol concerns.
8. **The UI is part of the rewrite.** Effect UI owns component state, updates,
   asynchronous commands, routing, queries, and server rendering. The final tree
   does not preserve a React/TanStack application under an Effect façade.

## Architectural constraints

- Application services do not take `Env`, `ExecutionContext`, Durable Object
  classes, Workers RPC handles, `waitUntil`, or Cloudflare `Context` as domain
  arguments. Their production Layers consume those values.
- Pure calculations remain ordinary TypeScript functions. Acquire a service or
  construct an Effect when the operation actually needs one. `Effect.gen` is not
  a new requirement for every function.
- Application failures are typed and deliberate. Do not flatten every dependency
  failure into a shared `OutboundCallError`, discard causes, or turn a defect
  into an ordinary caller error.
- Request identity, request-derived permissions, open streams, and request I/O
  never enter an isolate-wide runtime or cache. Isolate reuse is restricted to
  request-independent implementations and data.
- The existing `RequestContext`, `OwnerId`/`PersonId`, authorization rules,
  enablement lineage, org naming, and ownership rules remain authoritative.
  Effect makes their use more explicit; it does not grant new authority.
- Cloud resources are declared by their owning Layer, not globally en masse and
  not in request handlers. Importing a declaration never runs an infrastructure
  operation.
- Public MCP/OpenAPI contracts, persisted records, queue/workflow messages,
  existing object namespaces, URLs, and CLI behavior stay compatible. A change
  requires its own decision and a migration plan.
- The full-rewrite branch replaces both application implementations. Adapters
  are permitted only at real framework/platform/SDK boundaries, not as another
  Promise service layer awaiting removal after the PR.
- `legacy()` bridges, Zod duplicate domain schemas, React/TanStack application
  code, and Wrangler-owned copies of adopted resources are absent at completion.

## Canonical reference slice

Jobs is the service-graph reference, not a separate proof-of-concept:

1. An event enters through MCP, OpenAPI, UI, CLI, cron, queue, or service RPC.
2. The transport decodes its payload and establishes `RequestIdentity`.
3. A job command resolves the owning org, checks permission, entitlement, source
   access, and schedule policy through services.
4. A repository command persists the job and serialized lineage in `JOBS_DB`.
5. The program runs independent reindex, audit, and scheduling operations with
   explicit concurrency. It returns the meaningful partial outcome rather than
   hiding failed follow-up work in a generic warning.
6. A scheduled run inherits validated lineage, chooses the enablement, executes
   through `PackageExecutor`, and records its run in `RunRecorder`.
7. A queue consumer translates the typed outcome into Cloudflare ack/retry
   behavior. It preserves the distinction between atomic D1 contention and a
   terminal failure that may have produced external side effects.

The current implementation to preserve behavior from is
`packages/worker/src/jobs/service.ts`, `process-due-jobs.ts`,
`execution-safety.ts`, `packages/jobs-worker/src/scheduled.ts`, and
`packages/shared/src/jobs/scheduled-lanes.ts`. The new graph must not retain the
old functions' `{ env, request, baseUrl, userId }` threading as its service API.

## Definition of done

The rewrite PR is the change that makes this target true, not a PR about adding
any Effect utilities. Effect's language service is required for the code that
uses Effect; normal TypeScript must also reject its structural misuse where
possible. `npm run validate`, cloud dry-runs/plans, all preview workflows, UI
verification, and the new contract and isolation suites pass on the complete
tree. See [Delivery](./delivery.md#required-evidence) for the gates.
