# Workflows

`workflows` from `kody:runtime` creates durable Cloudflare Workflow runs from
`execute`, package jobs, subscriptions, exports and apps. Use one for batch
sweeps, migrations, polling, retryable steps, or anything past execute's ~90s.
Choosing triggers: [Triggers](../guides/triggers.md).

- **Budget.** Workflow steps get 5 minutes (the job budget, under the 6-minute
  step timeout). On an execution context, `grant.limits.timeoutMs` replaces it
  until cleared with `timeoutMs: null`. Steps skip the package-invocation
  idempotency ledger, so a retry re-executes instead of replaying a timeout.
- **Fetch.** Each outbound `fetch` has a 5-minute total deadline (every
  surface); a body silent for 60s is aborted.
- **Pattern.** One `execute` submits one `workflows.create`; later calls check
  back. Paged admin steps (fleet apply, dry-run, revert) do one page per run; on
  `nextCursor`, create another workflow with that `runId` and cursor.

```ts
import { workflows } from 'kody:runtime'

export default async function main(params) {
	return await workflows.create({
		code: 'export default async function main(p) { return { ok: true, p } }',
		params: { greeting: params.greeting ?? 'hello' },
	})
}
```

### Start a workflow and check back

Keep the returned `id`, end the call, and read the run later:

```ts
import { kody } from 'kody:runtime'

export default async function main(params) {
	const { runs } = await kody.runList({
		workflow_id: params.id,
		error_triage: 'all',
	})
	const run = runs[0]
	if (!run) return { status: 'not started' }
	return {
		status: run.status,
		result: run.metadata.result,
		error: run.error_message,
	}
}
```

- An empty list means still queued or waiting for `runAt`.
- Each step attempt is a run, newest first; retried failures are older `error`
  rows. Status is `running`, `success` or `error`.
- `metadata.result` holds the return value up to 4 KiB (else
  `{ __truncated__: true, preview }`); return a summary and store bulk output.
  Logs: `runGet({ run_id })`.
- `workflowRunList` gives workflow-level status (`queued`, `running`,
  `complete`, …) without the result.

### `workflows.create` fields

| Field            | Meaning                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `code`           | Complete ESM module string with a default export; same loader as `execute` (static `kody:@`, data-driven `import(specifier)`)                          |
| `exportName`     | Saved-package export; see `packageId` defaults below                                                                                                   |
| `workflowName`   | Display name; defaults to `inline-code` (shown with the idempotency key as subtitle) or the export path                                                |
| `runAt`          | ISO string or `Date`; default now                                                                                                                      |
| `idempotencyKey` | Same key and identity for the same user returns the existing run (include the job identity, for example `storage-sweep:2026-05-08`); omitted = new run |
| `params`         | JSON object for the body                                                                                                                               |
| `execution`      | `exportName` only: `context`, `fallback`, `chain`, `requires` as in [Execute](./execute.md#execution-contexts). Rejects `whenOffline: "queue"`         |
| `sourceRevision` | `exportName` only: `'latest'` (default) or `'pinned'` ([below](#source-revision-across-queue-waits-and-retries))                                       |
| `safeToRepeat`   | Keep normal retries after external writes ([below](#external-writes-and-step-retries))                                                                 |

For an export run with no `packageId`, the
[package-bound runtime](../../packages/worker/src/package-runtime/package-bound-runtime-exports.ts)
uses the declaring package, even when called from a dependency loaded by another
package. This default applies to hosted and local package graphs. Outside the
package-bound runtime, the current package context supplies the default when
present; otherwise pass `packageId` explicitly.

`exportName` runs follow your [execution contexts](./execution-contexts.md)
chain when that experiment is on (falling back to cloud if all are offline or
busy). An offline context, or a context run outliving the step wait, fails the
step (retries apply). Inline `code` rejects `execution`.

A per-user concurrent workflow cap comes from the plan
([pricing](https://kody.codes/pricing)); over it, `create` returns a quota
error.

**Listing.** `workflowRunList` takes `workflow_id`, or `status`, `package_id`
and `since` (an ISO 8601 timestamp with timezone, for example
`2026-07-01T00:00:00.000Z`); newest first, paginate with `next_cursor` as
`cursor`; unknown fields are rejected. `package_id` matches export runs and
inline runs launched for a package, including durable publishes (which also set
`source_id` and `enqueued_commit`). Treat `idempotency_key` as opaque; a failed
run's key is replaced when released.

## Source revision across queue waits and retries

`create` stores the package's current `published_commit` as `enqueued_commit`
(returned with `source_revision`). Each attempt resolves the published commit
when it starts (after `runAt`, queue delay, and every retry) and records it as
`published_commit` on `runList` / `runGet` (**Published commit** on Activity),
with `metadata.enqueued_commit` and `metadata.source_revision`.

- **`latest`** (default) runs whatever is published at attempt start, so a fix
  published while it waits is picked up. A change sets
  `metadata.source_revision_changed: true` and `metadata.resolved_commit`.
- **`pinned`** must run `enqueued_commit`. After a republish the attempt refuses
  before package code runs and fails once with `source_revision_changed`
  (`published_commit: null`, found commit in `metadata.resolved_commit`). Old
  bundles are not kept, so create a new workflow (new key) to run the new
  revision. Requires a published commit at enqueue.

```ts
import { workflows } from 'kody:runtime'

export default async function main() {
	return await workflows.create({
		exportName: './nightly-sync',
		sourceRevision: 'pinned',
		idempotencyKey: 'nightly-sync:2026-10-24',
	})
}
```

Inline `code` stores its source, leaves `published_commit` null, and rejects
`sourceRevision`; its static `kody:@` imports load the current revision per
attempt. Workflows from before enqueue recording have no `enqueued_commit` and
act as `latest`.

Steps retry transient failures up to the engine limit, except
`source_revision_changed`, `account_suspended`, and `failed_after_side_effect`;
those fail once and show errored.

## External writes and step retries

A failed step normally retries from the start. After a recorded external write
it fails once instead, unless `safeToRepeat: true`
([tests](../../packages/worker/src/package-runtime/package-workflows.node.test.ts)).
This is not exactly-once; use the service's idempotency key when it has one.

- **Covered:** every outbound request through Kody: cloud `fetch`, credential
  clients, legacy credentialed fetch, including on execution contexts. Not a
  context runner's direct `fetch`, and not Kody storage or database calls (keep
  those idempotent).
- **A write** is any method except `GET`, `HEAD`, `OPTIONS` answered with a
  status other than 429 or 5xx (token requests count). Unanswered, 429 and 5xx
  requests do not count, though the service may have committed them. A failed
  [run-log read](../../packages/worker/src/run-records/service.ts) keeps normal
  retries.
- **Failure record:** error prefixed `failed_after_side_effect:`, metadata
  `failed_after_side_effect: true`, `side_effect_count`, `side_effect_writes`
  (method, origin, status, time; no path or query). Run error notifications go
  out and Kody tries to file an ops alert.

```ts
import { workflows } from 'kody:runtime'

export default async function main() {
	return await workflows.create({
		exportName: './sync-contacts',
		idempotencyKey: 'contact-sync:2026-12-02',
		// Every write upserts by id, so a rerun of the step is harmless.
		safeToRepeat: true,
	})
}
```

## Cancelling workflow runs

`workflowRunCancel({ id })` (ids `dynwf-…` inline, `pkgwf-…` package) terminates
the instance and marks it `cancelled`; a step still running closes in `runList`
as an ignored `workflow_attempt_stopped` error. Own runs only; others are "not
found".

- Already finished: no-op with `cancelled: false`, `already_terminal: true` and
  the terminal status. Idempotent; a race reports the real status, and a
  cancelled run may show `terminated` (treat both as stopped).
- A cancelled run still holds its idempotency key; re-run with a new key.
- Cancelling does not cancel runs it already created. List the chain, cancel
  each, then list again for stragglers.

```ts
import { kody } from 'kody:runtime'

export default async function main() {
	return await kody.workflowRunCancel({ id: 'dynwf-abc123' })
}
```

## Package export example

No `kody.workflows` declaration is needed; any export resolves by name:

```ts
import { workflows } from 'kody:runtime'

export default async function main() {
	return await workflows.create({
		packageId: 'pkg_123',
		exportName: './workflow-run-event',
		runAt: new Date(Date.now() + 60_000).toISOString(),
		idempotencyKey: 'sync-account-123',
		params: { accountId: 'account-123' },
	})
}
```
