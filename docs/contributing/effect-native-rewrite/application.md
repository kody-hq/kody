# Application model

**Status: target specification; not implemented.**

This page defines code boundaries and behavioral contracts. Exact Effect,
Alchemy, and Effect UI versions are pinned by the rewrite PR, not here. Read
official Effect 4 reference material alongside the implementation; do not
recover API shapes from the mechanical conversion in #5702.

## Module boundaries

`@kody-internal/shared` contains portable domain contracts, Effect schemas,
service interfaces, pure domain logic, and transport-independent errors. Product
packages add application workflows. Platform packages contain concrete adapters
and Layer composition.

| Layer         | Owns                                                                    | Does not own                                                    |
| ------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------- |
| `contract`    | Schemas, identifiers, failure shapes, command/query inputs and outputs  | `Env`, browser APIs, resource construction, vendor clients      |
| `application` | Workflows and service interfaces; authorization/entitlement policies    | Concrete D1/R2/KV/DO implementations; wire formatting           |
| `platform`    | Cloudflare, SQL, RPC, HTTP, queue, workflow, browser, and Node adapters | Alternative copies of domain rules                              |
| `composition` | Production/test Layers, Worker and CLI programs, Alchemy stage binding  | Request mutation or provisioning as a module-import side effect |
| `transport`   | MCP, OpenAPI, HTTP, CLI, Cloudflare RPC, queue and UI protocol adapters | Business authorization or orchestration                         |

Pure domain functions stay synchronous and free of Effect ceremony. A service
interface contains the smallest operations that represent a real dependency,
rather than a method per SQL statement or a single bucket for every binding.

## Services and request scope

Use Effect 4 `Context.Service` for dependency tags. A request program can yield
`RequestIdentity`, `OrganizationAccess`, `JobRepository`, `PackageExecutor`, or
`RunRecorder` directly. A Layer constructs the concrete implementation and
resolves its private dependencies; those dependencies do not spill into the
service method signatures.

For example, a conceptual job command has this shape, not a particular API to
copy before checking the pinned version:

```text
saveJob(command: SaveJob)
  Effect<JobSaved, JobSaveFailure,
    RequestIdentity | JobAccess | JobRepository | JobScheduler | RunRecorder>
```

`JobAccess` depends on the current request's org/actor and is request-scoped.
`JobRepository` hides D1 and SQL representation. `JobScheduler` hides the
`kody-jobs` object namespace. `RequestIdentity` carries the existing
`RequestContext`, not a second service named `Env`.

**Isolate Layer != request Layer.** Alchemy constructs binding implementations
once per isolate and creates a fresh Effect `Scope` per event. Composition must
obtain authenticated identity only inside that event. If an isolate service's
constructor needs an actor, org, permission map, `Request`, request callback, or
AsyncLocalStorage value, it is incorrectly scoped.

- Use `Layer.fresh`, a scoped derived service, or explicit Effect context supply
  for request-derived access services.
- Memoize only request-independent Graphs, compiled contracts, and resource
  clients. Request authorization and results are never cross-request memoized.
- Keep `Effect.cached`, `Deferred`, `Ref`, `PubSub`, `Queue`, `Stream` handles
  and mutable memo tables out of isolate scope unless they contain only
  request-independent lifecycle state. Request-bound programs may use them
  inside the event scope.
- Do not put raw Workers RPC or Durable Object handles in structures that use
  structural equality or hashing. Namespace keys and adapter functions hold the
  opaque references outside schema/data cache values.
- Acquire GC-sensitive resources, including connection pools, inside the event
  scope. Cloudflare provides no isolate-shutdown hook or ordinary constructor
  finalizer.

### Identity and authority

`RequestIdentity` retains all existing semantics from
[request context](../architecture/request-context.md):

| Input                                            | Resolution boundary                                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Browser, MCP OAuth, OpenAPI token, CLI           | Authenticate the credential, resolve org binding and membership, install request identity |
| Schedule, webhook, inbound email, platform event | Validate source and enablement; execute as its enabler with Automation attribution        |
| Package app                                      | Derive the hidden publisher profile and its current publisher access; fail closed         |
| Nested invoke, run-now, workflow, queue          | Decode and validate serialized lineage; resolve the destination org at the new boundary   |
| Public request                                   | No authenticated identity or private org access; use only public capabilities             |

`OrganizationAccess` is the one authorization port. A capability declares its
surface permission and any resource-specific requirements. The policy loads and
applies credentials, profiles, grants, roles, expiry, and org binding once per
request domain. Every resource adapter enforces org ownership in DB/object key
selection as well; an access check cannot rescue an unscoped query.

Site-admin RBAC, public community metadata, account administration, operator
system email, and approved feedback retain the existing explicitly isolated
exceptions. No generalized `SystemAccess` bypass is introduced.

## Schemas and contracts

Effect Schema is the single source of truth for application models,
serialization, HTTP/API payloads, event messages, and UI query results. A schema
may specify:

- the runtime representation and the persisted/wire representation;
- decoding and encoding, including defaults and migrations;
- input versus returned-domain aspects;
- JSON Schema/OpenAPI/capability type text generation at metadata edges;
- public safe error descriptions separate from internal diagnostics.

Opaque `OwnerId`, `PersonId`, IDs, date/time values, and enum values are
declared once in domain contracts. Zod-only translation adapters are
transitional during the one branch; the final tree removes them. Stored bytes
retain compatibility: existing values round-trip through their new schemas,
while newly introduced runtime representations encode to existing persisted
JSON/column shapes.

## Error and cause policy

Each operation exposes its expected failure union, using tagged Effect error
classes. Schema-defined external errors use tagged discriminated schemas whose
identity does not depend on the transport reconstructing a local class instance.
Unanticipated exceptions remain defects until their intended semantics justify
promoting them to an expected failure.

| Domain outcome                            | Required interpretation                                                                                                    |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Invalid input, unauthorized, not found    | Decode validation first; map safe caller error at the transport; do not expose private records                             |
| Unique/idempotency/stale claim conflict   | Preserve the claim winner and idempotent replay semantics; never blindly retry a committed command                         |
| Retryable D1 contention                   | Distinguish an uncommitted atomic operation from uncertain completion; bounded retry only where valid                      |
| Upstream timeout/defect                   | Preserve operation and cause internally; return the existing public stable code/shape; never include secrets               |
| Optional indexing/audit/scheduler failure | Encode completed/partial in the command result and its observability record; no generic swallowed error                    |
| Execution business failure                | Record the failed run and return the declared failure without repeatedly scheduling it as transient infrastructure trouble |

Transport mappers are total: they handle tagged expected failures, preserve
`Cause.interrupt`, and log/report defects. They never use string matching to
turn arbitrary defect messages into client failures.

## Composed workflows

The jobs reference workflow separates decision, durable command, and follow-ups:

```text
decode input and establish identity
  ── authorize org / source / entitlement ──► validation and durable job save
                                                 │
                    ┌────────────────────────────┼────────────────────────────┐
                    │                            │                            │
               reindex job                  write audit                re-arm scheduler
                    └────────────────────────────┴────────────────────────────┘
                                                 │
                                      typed completion/partial outcome
```

Use `Effect.all`/`Effect.forEach` with bounded concurrency, `fiber`
interruption, timeout at individual dependency boundaries, and resource-safe
scopes. Pure in-memory jobs, external calls, and durable claims need different
concurrency and deadline policies. Do not replace every `Promise.all` with
unbounded parallel execution by convention.

A workflow may return a structured partial outcome only when all primary
invariants are durable and the observable result describes the remaining work.
Otherwise it fails. Audit failure, user notification failure, and package
invocation failure are not interchangeable.

Use `Stream` for paginated/backpressured data and live updates, `Schedule` and
`Clock` for ordinary retry/time behavior, and Cloudflare/Alchemy durable
workflows for execution that must resume after the current event terminates.
Keeping the worker alive with `waitUntil` is not durable execution.

## Host adapter invariants

Only adapters turn Effects into host signatures, and only once per invocation.
Before starting the application Effect they create a scope, resource Layers, and
per-request identity. They handle error serialization, interruption, telemetry,
and acknowledgment/lifetime at return.

- **Worker `fetch`, queues, cron, email, DO methods and `WorkerEntrypoint`:**
  use the host's Effect-aware program integration; preserve `ctx.waitUntil` for
  event finalizers and declared background work.
- **MCP/OpenAPI/HTTP:** schemas and typed errors retain the public wire format;
  one central adapter replaces capability-specific manual policy code.
- **Cloudflare service binding/DO:** treat opaque IDs/handles specially; remote
  domain data is encoded and decoded across the boundary. Schema-defined Effect
  RPC is the choice where failures and input/output must be shared explicitly.
- **Node CLI/desktop:** use the same application contracts, with Node/browser
  adapters and typed failure rendering rather than a new Promise business core.
- **Dynamic Worker user code:** packages still execute in their isolated runtime
  with documented budgets. Effect is not injected into arbitrary user bundles as
  a framework dependency; only Kody's own trusted host bridge uses these Layers.

No `Effect.runPromise` or `runEdge` inside domain helpers. Running a completed
program is a composition-root operation. There is no internal API that accepts
an Effect and immediately hides it behind a Promise.
