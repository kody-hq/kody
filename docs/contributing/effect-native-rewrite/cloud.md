# Alchemy and Cloudflare model

**Status: target specification; not implemented.**

The rewrite adopts Alchemy 2 as the infrastructure program. It supplants
resource-specific imperative provisioning and generated Wrangler configuration
only after each resource's ownership and migration semantics are proven. Pin the
exact version and validate its behavior on previews; do not rely on a moving
`latest` dependency or on Alchemy v1 documentation.

## Layer-owned infrastructure

A capability module exports its service contract, application implementation,
cloud Layer, and migrations/fixtures where applicable. Providing the cloud Layer
to a Worker supplies both its runtime dependency and its typed Cloudflare
binding. The consuming Worker does not reconstruct global `Env` records or know
vendor-specific binding selection.

```text
JobRepository service contract
  → D1 repository implementation Layer
      → adopted JOBS_DB resource and existing migration ledger
  → Worker composition
      → Alchemy resource plan, binding and request client
```

Stable logical resource IDs share infrastructure among dependent Workers; stage
boundaries isolate environments. D1 queries use the Effect SQL integration where
appropriate, but map domain entities and failures in repository adapters. Schema
validation of organization ids and opaque object ids occurs before calls.

Every declaration is pure until an explicit Alchemy plan/deploy or invocation.
Typechecking, `npm run validate`, a Node test, a UI build, or importing a shared
contract must not perform cloud operations. A static import test and CI secret
redaction test protect this property.

## Fleet and storage ownership

The architecture retains
[the existing fleet](../architecture/index.md#production-worker-fleet) unless a
separate ADR changes product runtime placement:

| Script                       | Preserved responsibility                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| origin                       | Website, MCP HTTP, OAuth, email/queue handlers, `JobsHost`, `KodyApi`; no DO ownership |
| platform                     | MCP and platform objects, shared databases/storage/integrations                        |
| runtime                      | Package invocation and realtime/storage/workflow DOs                                   |
| jobs                         | `JobManager`, `JOBS_DB`, cron and scheduled dispatch                                   |
| highlight                    | Highlight tokenizer                                                                    |
| API/docs/status/cache/backup | Their existing independently bounded ops surfaces                                      |

D1 remains APP, AUDIT and JOBS storage with existing migration history.
Alchemy's migration bookkeeping must continue committed Wrangler ledgers rather
than applying old migrations again. Durable SQL migrations apply on object
activation before RPC is exposed.

Durable Object stability is a data-protection invariant:

- `JobManager` remains on `kody-jobs`; do not repeat its `transferred_classes`
  operation and do not declare a deletion for it. The completed migration in
  [the jobs runbook](../architecture/jobs-worker-migration-runbook.md) is
  authoritative.
- Platform/runtime objects retain deployed worker owner, class-name identity,
  namespace IDs, bindings, jurisdictional constraints, and historical rename
  semantics. Existing org-namespaced keys continue resolving the same objects.
- Renaming a TypeScript class requires an explicit `renamedFrom` or equivalent
  adoption-safe declaration. A declarative missing export must block deployment,
  not cause a namespace/data drop.
- Origin's prior historical class metadata is preserved where Cloudflare needs
  it, but this does not restore DO ownership to origin.
- Once an adopted Worker uses Cloudflare's declarative `exports` deployment
  model, do not revert it to the old migrations flow. Rollback selection must
  use artifact versions with the same deployment model.

Service restructuring is not an argument for moving data: durable state, object
identity, and query schemas stay compatible even when internal application
representation changes.

## Environments

| Stage           | Naming and ownership                                                                   | Disposal and safety                                                                       |
| --------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| local/test      | Explicit emulator or test Layers; can create isolated local state                      | No production credential or mutation path; parity gaps recorded                           |
| `pr-<n>`        | One Alchemy Stack containing the governed Worker fleet and PR-specific cloud resources | Cleanup deletes only proven `kody-pr-<n>*` scope, preserving the current safety invariant |
| `branch-<slug>` | Same explicit branching convention for manual/pre-merge preview                        | Same name and permission restrictions as PR stages                                        |
| `production`    | Adopt existing Workers, D1, KV, R2, Vectorize, DNS, queues, DO namespaces and settings | Never destroyed as part of application/state reconciliation                               |

CI always pins `--stage` and `--config`; no command infers a developer/live
stage by username. `alchemy deploy --stage <stage> --dry-run --detailed` is the
plan path. Redact secrets and binding values that should not appear in detailed
plans. Apply only after the matching reviewed plan and SHA validation, using the
non-interactive flag in the explicitly authorized CI job. Adoption is explicit,
reviewable, and resource-specific in checked-in configuration; no blanket
production `--adopt` is used to repair unknown missing state.

The production Stack state store itself is backed up and access-controlled. It
is not recreated during ordinary infra drift. Declared adopted-resource IDs and
an independent resource audit provide recovery inputs if state must be restored.

## Queues, workflows, and request lifetimes

A queue/consumer declaration owns its schema, dead-letter behavior, and adapter.
The handler returns a typed application outcome; only the adapter chooses
ack/retry. Scheduler cadence and inline-lane rules stay shared and testable;
lane ownership remains with the corresponding service Layer.

Durable workflows use a Schema versioned payload and inherited lineage. Their
step boundary is explicit; `fetch` or Effects alive through `waitUntil` are not
assumed to survive termination. A workflow/queue event gets a fresh Effect scope
and finalizers execute within the host's `waitUntil`. Live streams retain scope
until drained. Cancellation and retry are observable and idempotent.

Alchemy callback/durable workflow behavior is evaluated on preview before
replacing any existing Cloudflare Workflow or alarm implementation. In
particular, prove at-least-once delivery, legacy alarm handling, binding owner,
retries, and namespaces. Where an Alchemy abstraction cannot preserve a product
contract, use the supported native Cloudflare binding through a narrow adapter
inside the same Stack rather than second infrastructure ownership.

## Replacement inventory

The rewrite replaces implementation, not operational safety:

- `packages/worker/wrangler.jsonc`, per-Worker configs and their generated
  production/preview/test derivatives become typed Stack declarations.
- `tools/ci/production-resources.ts` becomes production Stack/adoption config;
  DNS/email/domain operations become explicit Alchemy resources or reviewed
  platform adapters.
- `tools/ci/preview-resources.ts` becomes preview Stack naming, lifecycle and
  protected deletion policies. Its production-name guard remains executable
  code.
- `tools/ci/jobs-worker-resources.ts` and `resource-utils.ts` lose resource-plan
  responsibilities to the owning Layers; generic preflight, artifact
  verification, health checks, and secret retrieval stay where still useful.
- `.github/workflows/deploy.yml` runs Alchemy plans and explicitly ordered
  Worker applies. Jobs host/binding ordering and origin DO restrictions remain
  gates.
- Startup checks inspect the final Alchemy artifacts (rolldown/Vite and uploaded
  multipart bundle), not an unrelated Wrangler fallback build. Source maps and
  existing Sentry symbolication are produced/uploaded before the deployment can
  be considered complete.

Remove each former path in this same final PR after coverage is represented by
the new Stack and verification. No permanent Wrangler generator lives beside
Alchemy.

## Adoption and deployment rehearsal

1. Baseline every Worker/resource ID, DO namespace+owner+binding+class name,
   migration state, secrets source, queue/DLQ, routes, copies and existing
   drift-test result. Do not put secrets in plans or committed state.
2. Build a complete nonproduction preview Stack with representative database and
   DO migration ledgers copied as ordinary test fixtures, not production data.
3. Build an adoption rehearsal against safe test cloud resources that already
   have history. Prove lookup/adoption, no-op replan, subsequent migration,
   cross-Worker binding, deletion safety, and plan idempotence.
4. Compare the production adoption plan to the baseline and require no
   destruction, re-transfer, unexpected replacement, migration replay, or route
   changes. Any resource unable to be declared exactly remains a gap, not a
   commitment to converge blindly.
5. Apply through the reviewed CI path in binding-safe order, verify all domain
   workflows and health surfaces, and save artifact/version identifiers.
6. Retain a rollback mechanism that selects compatible Worker artifacts without
   reversing durable schema/object migrations. Record which changes require
   forward fix instead of rollback in [the rollback guide](../rollback.md).

Alchemy has no documented universal rollback command. Kody's existing explicit
version/artifact selection and D1/DO safety policy remains a requirement of the
deployment program, not a feature presumed to come with the framework.
