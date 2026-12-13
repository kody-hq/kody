# Runtime worker migration runbook

Production owns the package-runtime Durable Object classes and package-app zone
routes on `kody-runtime`. `transferred_classes` is a one-shot cutover; do not
invent a second transfer or add `deleted_classes` for those names.

This page records current ownership and the invariants later deploys must keep.

How the package runtime lane lives on the `kody-runtime` Worker
(`packages/runtime-worker/`), per
[ADR 0016](../decisions/0016-mono-worker-extraction.md). Later deploys follow
`.github/workflows/deploy.yml`. UI/blog-only uploads skip runtime.

## Ownership

| Concern                                                             | Owner                                                                       |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Package-app origin (`PACKAGE_APP_BASE_URL`, `kody.run`) zone routes | `kody-runtime`                                                              |
| Inline package-app serving (`/apps/...` on the app origin)          | `kody-runtime` (forwarded by main via the `RUNTIME_WORKER` service binding) |
| Package invocation API                                              | `kody-runtime` (forwarded by main)                                          |
| `DynamicCallableWorkflow` (Cloudflare Workflow)                     | `kody-runtime` (main binds it cross-script)                                 |
| `StorageRunner`, `RunLog`, `PackageRealtimeSession`                 | `kody-runtime` (main binds them cross-script)                               |
| Remaining platform Durable Objects (`UserMeter`, `MCP`, …)          | `kody-platform` (runtime binds them cross-script)                           |
| `APP_DB` / `AUDIT_DB` / KV / R2 / queues / Vectorize / AI           | Shared resources; each worker binds directly (no RPC proxying)              |

Production serves `kody.run` via **zone routes** on the runtime Worker (apex +
`*.kody.run/*`), never a Workers custom domain in that zone. Leave those routes
on `kody-runtime`. Do not detach them from the main worker "so the first runtime
deploy can publish" — that first publish already happened.

## Invariants

- Do not add another `transferred_classes` row for `StorageRunner`, `RunLog`, or
  `PackageRealtimeSession`. The `v1` transfer already applied on production
  `kody-runtime`. The exact set is protected by
  `tools/ci/durable-object-baseline.json`.
- Never add `deleted_classes` for a class that still has live objects unless you
  are following [Deleting a transferred class](#deleting-a-transferred-class).
  Do not add `deleted_classes` for `StorageRunner`, `RunLog`, or
  `PackageRealtimeSession`.
- The committed `from_script: "kody"` in
  `packages/runtime-worker/wrangler.jsonc` is rewritten by
  `tools/ci/runtime-worker-config.ts` to the deployed main script name
  (`kody-production`) at deploy time.
- Preview worker sets are created fresh with `new_sqlite_classes`. Preview
  cannot rehearse a `transferred_classes` migration, and the preview origin
  never bootstraps: it uploads the slim entry after runtime and platform exist
  (see the
  [platform runbook](./platform-worker-migration-runbook.md#invariants)).
- `DynamicCallableWorkflow` is a **new** Cloudflare Workflow on `kody-runtime`
  (`kody-runtime-dynamic-callable-workflows`). Workflows cannot be transferred
  between scripts. Do not try to move that workflow back onto origin.
- Cloudflare transfer rules that made the original move valid still apply to any
  future class move: the source script must still exist and still contain the
  migration history that created the class; the destination must export the `to`
  names; existing ids, storage, and alarms move with the class.

## Later deploys

The merged main-branch deploy workflow encodes deploy order. Merge and watch; do
not run wrangler by hand to "finish" a transfer or to free the package-app zone.

Origin uploads use the same fail-closed classifier as the
[platform runbook](./platform-worker-migration-runbook.md#later-deploys): a
fresh origin script (or an origin that still owns the classes while this worker
owns none) bootstraps with the full entry before this worker's
`transferred_classes` tag runs; the bootstrap workflow uses a distinct name so
it does not collide with `kody-runtime-dynamic-callable-workflows`. Steady-state
origin uploads the slim entry and skip that bootstrap. Ambiguous Cloudflare
state keeps the full entry and does not force a transfer.

When runtime sources change on a steady-state script, the workflow deploys
`kody-runtime` before origin so cross-script bindings stay valid. That order is
binding and healthcheck hygiene. It does not re-apply the `v1` transfer and it
does not republish package-app zone routes as a first-time attach.

UI/blog-only uploads skip runtime. Official guide markdown still skips runtime.

Healthchecks: origin `/health`, runtime `/__runtime/health`. Package apps load
on `https://{username}.kody.run/{leaf}/...` (the apex only redirects; it does
not serve package code).

## Private package-app limiter

`kody-app-state` is a private Worker with no HTTP route or public preview.
Normal Worker release uploads cannot apply its first SQLite migration.

1. From current `main`, dispatch **Approved production Worker operation** with
   `bootstrap-app-state` as both the operation and confirmation. This deploys
   only the state Worker and applies its `limiter-v1` migration. Verify the
   `PackageAppRateLimitBucketV2` namespace is owned by `kody-app-state`.
2. Set the production environment variable `KODY_USE_APP_STATE_LIMITER=true` and
   manually run **Deploy (production)** on validated `main`. The generated
   origin, runtime, and platform configs now bind
   `PACKAGE_APP_RATE_LIMIT_BUCKET` to the same new class, including MCP app
   fetches executed on platform. Local dev and previews still bind the original
   class. Existing Worker migrations and package routes do not change.
3. Verify anonymous requests are limited, and compare cold and warm
   `appLimiterRpc` timings (the description is `hit` or `miss`). Counters start
   fresh and old in-flight invocations can still use the original namespace.
   Keep that namespace available for rollback.

Single-worker migration operations refuse to deploy if any live limiter binding
disagrees with the flag. Change the target only through a coordinated Deploy.

To revert, clear the variable before the next Deploy. Dispatch the approved
`rollback` operation if the previous recorded tuple used the platform namespace.
Otherwise run a manual Deploy with the variable cleared. No data or class
transfer is required. To update the private limiter Worker, dispatch
`bootstrap-app-state` again from reviewed `main`; the existing migration tag
will not be reapplied.

## StorageRunner maintenance admission

Normal production deployments leave StorageRunner admission unarmed. In this
mode the object does not allocate a permit or contact the authority, even on its
first call. When armed, package traffic, user-owned surfaces, queued work, PITR,
backup and restore, and org transfer all enter the same gate. The gate starts
open. A new or expired permit requires registration on the primary APP_DB; a
valid permit is cached for 30 seconds. A missing permit or unavailable authority
rejects the call.

The authenticated maintenance endpoint is
`POST /__maintenance/storage-runner-admission` on the production origin, with
the existing DR restore bearer secret. Include the expected live StorageRunner
owner's Worker version ID as `version` in every request. The endpoint checks the
armed version reported by an object through the live StorageRunner binding. This
probe is not a substitute for verifying the deployment's traffic split.

| JSON operation             | Behavior                                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `status`                   | Inspect the current generation, phase, pending count, drained count, and readiness.                                                                                                                    |
| `close` with `generation`  | Stop granting permits and record the armed version for this generation. Existing permits can run until fenced or expired.                                                                              |
| `drain` with `generation`  | On the version that closed the gate, fence a batch of registered objects and wait for admitted RPCs. Acknowledge only after storage is synchronized. Repeat until `phase: "closed"` and `ready: true`. |
| `reopen` with `generation` | Reopen only after a complete drain. Pass the currently live armed version, which may be the destination after a transfer. This increments the generation and invalidates its proof.                    |

Expiry alone is not proof of drain. A missing acknowledgement leaves the gate in
`closing`, including when an object is waiting for a scheduled PITR reset. The
endpoint does not transfer ownership, switch bindings, verify Cloudflare's
namespace ID, or grant an export/write bypass.

1. Set the GitHub Actions variable `STORAGE_RUNNER_ADMISSION_ARMED=true` and
   deploy. Verify in Cloudflare deployment metadata that a single armed owner
   version is live at 100%, with no gradual deployment or version overrides. The
   armed config uses Cloudflare's
   [immediate Durable Object code update strategy](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/).
   Immediate updates reset active instances; the default deferred strategy can
   leave the previous code serving for up to five minutes. Each object that
   handles work on the armed deployment registers before starting it, including
   objects that were already active before the deploy.
2. Keep the armed deployment pinned: do not deploy, roll back, or alter traffic
   splits. Read `status`, then `close` and `drain` that generation on that
   version. Verify `ready: true` and `pending: 0`. A version change invalidates
   this proof; do not proceed on stale status.
3. Follow the separately approved transfer procedure below. Keep callers paused
   and the destination armed through transfer and binding verification. After
   verifying the destination's namespace ID, prepared bindings, and single live
   armed version, `reopen` the drained generation with that version before
   attempting canary reads or writes. These RPCs require admission. All other
   callers stay paused until verification passes. If verification fails and
   further transfer mutations are needed, close and drain the new generation
   before making them. On abort without transfer, reopen on the original armed
   version.
4. Only after reopening, unset `STORAGE_RUNNER_ADMISSION_ARMED` (or set it to
   `false`) and deploy to disarm the owner. Never deploy or roll back to an
   unarmed version while closed.

## Future StorageRunner transfer (not part of the limiter cutover)

Do not create a fresh StorageRunner: it would lose package data. Implement and
rehearse the following separately. The current topology classifier and
migration-prefix guard both assume runtime still owns StorageRunner. Until they
support the new topology, normal Deploy and the existing `migrate-runtime`
operation cannot perform this transfer.

1. Inventory every local and cross-script `STORAGE_RUNNER` binding, including
   runtime, origin, platform, and any future package-app front. Record the
   production namespace ID and representative canary object IDs, persisted rows
   and alarm state. Rehearse with a seeded source namespace on isolated scripts,
   including a reverse transfer. A fresh preview alone cannot test data
   continuity.
2. Prepare both config sets before approval. Add a destination migration on
   `kody-app-state` with a new tag and
   `transferred_classes: [{ "from": "StorageRunner", "from_script": "kody-runtime", "to": "StorageRunner" }]`.
   Export the same StorageRunner implementation on the destination, keep the
   source migration prefix, and prepare generated configs changing every
   `STORAGE_RUNNER` binding to `script_name: "kody-app-state"`. Do not add
   `new_sqlite_classes` or `deleted_classes` for StorageRunner.
3. Add a dedicated maintainer-approved transfer operation to the serialized
   production workflow before proceeding. Under an agreed maintenance window,
   stop new storage RPCs and writes from all callers, including queued work, and
   drain in-flight requests. Use `wrangler deploy` on the destination to apply
   the transfer, not `versions upload`. Keep traffic paused while verifying the
   namespace ID and deploying and checking the prepared bindings. Verify the
   destination's single live armed version, then reopen admission on that
   version before canary reads and writes. Keep all other callers paused while
   verifying canary reads, writes, and alarms. If verification fails and further
   transfer mutations are needed, close and drain the new generation first.
   Resume traffic only after verification passes, then record the new tuple with
   normal Deploy. If the result of the transfer itself is unclear, keep traffic
   paused and inspect namespace ownership before trying any mutation.
4. Before transfer, abort by retaining the original bindings. After transfer,
   roll back application code with the **new** bindings while storage stays on
   the destination. Do not promote the old tuple with its runtime-local binding.
   If ownership must also revert, quiesce and drain again and use an approved
   `migrate-runtime` operation adapted for the new topology. Append the
   rehearsed reverse `transferred_classes` tag on `kody-runtime` with
   `from_script: "kody-app-state"`; then verify the same namespace, data and
   alarms before restoring old binding targets. Restoring code alone cannot undo
   a Durable Object transfer.

## Deleting a transferred class

A class that arrived on `kody-runtime` through `transferred_classes` keeps a
remote binding until a deploy publishes config without that binding. Cloudflare
rejects a same-deploy `deleted_classes` migration while that binding still
exists (error 10061). Existing objects also require the script to keep exporting
the class until `deleted_classes` runs (error 10064). Export a stub, drop the
binding, then add the `deleted_classes` migration and its
`tools/ci/do-deletion-allowlist.json` entry on a later deploy. Preview
`deleted_classes` requires a previous script version that exported the class
(error 10074). A first preview deploy can apply the create and delete tags
together so they elide.

`PackageServiceInstance` is gone from production `kody-runtime` (tag `v2`; no
stub export). Preview applies `v1` `new_sqlite_classes` then `v2`
`deleted_classes` on first deploy so create and delete elide.

Wrangler 4.131+ runs `getDurableObjectClassNameToUseSQLiteMap` on real
`wrangler deploy`, not only dry-run, and that map ignores `transferred_classes`.
The production `v1` tag therefore also lists
`new_sqlite_classes: ["PackageServiceInstance"]` so the local map can apply
`v2`. Do not treat that annotation as a new create: remote `kody-runtime` is
already at tag `v2`, so wrangler does not re-upload `v1`.
